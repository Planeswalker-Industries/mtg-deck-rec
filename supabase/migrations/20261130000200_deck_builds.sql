-- Deck Assemble (T110), part 2: copies of other players' decks, the builders count and the copy family.
--
-- 1. copy_deck: another player's deck into the caller's decks, linked to it (copied_from, copied_from_player), with
--    the source's cards as its original. With p_built the copy is already built: Assemble's BUILT! on someone else's
--    deck. The deck page's Edit makes a plain copy.
-- 2. deck_builders and decks.built_count: "Built N times", the other players who ever copied the deck, counted once
--    each. Rows are never removed by the app, so the count never goes down and copying again can't raise it. Writing it
--    never touches updated_at: the deck's content didn't change, so the corpus has nothing to re-read.
-- 3. The Public lock: while another player's copy of a deck exists, its owner can't make it private. Deleting that copy,
--    or the deck itself, ends it.
-- 4. my_card_availability: a built deck in the copy family of the deck being improved holds nothing against it. A copy
--    is a draft of the same cardboard.
-- 5. deck_build_info: the deck page's count, the lock and where a copy came from.

-- === The builders count ===

create table public.deck_builders (
  deck_id uuid not null references public.decks (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  first_at timestamptz not null default now(),
  primary key (deck_id, user_id)
);
-- An account delete cascades here.
create index deck_builders_user on public.deck_builders (user_id);

comment on table public.deck_builders is
  'Every other player who ever copied the deck (copy_deck), once each. Never read through the API.';

alter table public.decks add column built_count integer not null default 0;
comment on column public.decks.built_count is
  'Other players who ever copied the deck (deck_builders). Never goes down; never moves updated_at.';

alter table public.deck_builders enable row level security;
revoke all on public.deck_builders from anon, authenticated;
grant all on public.deck_builders to service_role;

-- === The Public lock (no API role) ===

-- Whether another player has a copy of the deck. The owner's own Duplicates don't count.
create function public.deck_public_locked(p_deck_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.decks c join public.decks d on d.id = c.copied_from
    where c.copied_from = p_deck_id and c.user_id <> d.user_id
  )
$$;

revoke all on function public.deck_public_locked(uuid) from public, anon, authenticated;

-- === copy_deck ===

-- For a public deck the caller doesn't own (owners use duplicate_deck). The copy is public, as every new deck is, and
-- keeps the source's cards as its original so its Changelog compares against the deck as copied. The owner's budget
-- and Deck stats choices stay with the owner. The caller counts once among the source's builders.
create function public.copy_deck(p_deck_id uuid, p_built boolean default false)
returns table (id uuid, code text)
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := auth.uid();
  config jsonb := coalesce((select value from public.app_config where key = 'decks'), '{}'::jsonb);
  max_decks integer := coalesce((config ->> 'maxDecks')::integer, 100);
  max_name integer := coalesce((config ->> 'maxNameChars')::integer, 80);
  source public.decks;
  new_id uuid;
  new_code text;
begin
  if uid is null then
    raise exception 'NOT_SIGNED_IN';
  end if;
  -- No key update conflicts with set_deck_visibility's for update, so the owner going private waits for this copy
  -- (and then finds it locked), or this waits and sees the deck private. It also conflicts with save_deck's update of
  -- the row, so an owner's save can't land between the reads below (the copy gets one version of the deck). Two
  -- players copying at once take turns rather than deadlock on the built_count update below.
  select * into source from public.decks d where d.id = p_deck_id for no key update;
  if source.id is null or source.user_id = uid or not source.is_public then
    raise exception 'DECK_NOT_FOUND';
  end if;
  if (select count(*) from public.decks d where d.user_id = uid) >= max_decks then
    raise exception 'TOO_MANY_DECKS';
  end if;

  insert into public.decks as d (
    user_id, name, commander_1, commander_2, color_identity, card_count, bracket, include_in_corpus,
    is_built, copied_from, copied_from_player
  )
  values (
    uid,
    public.clean_deck_name(left(source.name, max_name - 7) || ' (copy)', max_name),
    source.commander_1, source.commander_2, source.color_identity, source.card_count, source.bracket,
    source.include_in_corpus, coalesce(p_built, false), source.id, true
  )
  returning d.id, d.code into new_id, new_code;

  insert into public.deck_cards (deck_id, card_id, section, quantity)
  select new_id, dc.card_id, dc.section, dc.quantity from public.deck_cards dc where dc.deck_id = p_deck_id;

  insert into public.deck_snapshots (deck_id, kind, cards)
  select new_id, 'original', coalesce(
    jsonb_agg(jsonb_build_object('cardId', dc.card_id, 'quantity', dc.quantity, 'section', dc.section) order by dc.section, dc.card_id),
    '[]'::jsonb)
  from public.deck_cards dc where dc.deck_id = p_deck_id;

  insert into public.deck_builders (deck_id, user_id) values (p_deck_id, uid)
  on conflict (deck_id, user_id) do nothing;
  if found then
    update public.decks d set built_count = d.built_count + 1 where d.id = p_deck_id;
  end if;

  return query select new_id, new_code;
end;
$$;

revoke all on function public.copy_deck(uuid, boolean) from public, anon;
grant execute on function public.copy_deck(uuid, boolean) to authenticated;

-- === set_deck_visibility: Public locks while another player has a copy ===

-- 20260916000200_saved_decks.sql plus PUBLIC_LOCKED: going private is refused while another player has a copy of the
-- deck. Making it public is always allowed. It still keeps counting toward play rates either way.
create or replace function public.set_deck_visibility(p_deck_id uuid, p_is_public boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := auth.uid();
  hit uuid;
begin
  if uid is null then
    raise exception 'NOT_SIGNED_IN';
  end if;
  -- Locks the row, so a visibility change and copy_deck see one state.
  select d.id into hit from public.decks d where d.id = p_deck_id and d.user_id = uid for update;
  if hit is null then
    raise exception 'DECK_NOT_FOUND';
  end if;
  if not p_is_public and public.deck_public_locked(p_deck_id) then
    raise exception 'PUBLIC_LOCKED';
  end if;
  update public.decks d set is_public = p_is_public, updated_at = now() where d.id = p_deck_id;
end;
$$;

revoke all on function public.set_deck_visibility(uuid, boolean) from public, anon;
grant execute on function public.set_deck_visibility(uuid, boolean) to authenticated;

-- === my_card_availability: the copy family holds nothing ===

-- Replaces 20261006000600_collection_mode.sql. Security definer now, keyed on auth.uid() in every read: the copy-family
-- walk has to pass through decks the caller can't read (another player's private copy) to reach their own relatives.
-- It returns only the caller's collection and their own built decks.
-- The family: every deck reachable from p_deck_id through copied_from, in either direction, at any depth. UNION (not
-- UNION ALL) drops decks already reached, so the walk ends even on a cycle.
create or replace function public.my_card_availability(p_deck_id uuid default null)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  with recursive family (id) as (
    select p_deck_id where p_deck_id is not null
    union
    select n.id
    from family f
    cross join lateral (
      select d.copied_from as id from public.decks d where d.id = f.id and d.copied_from is not null
      union all
      select c.id from public.decks c where c.copied_from = f.id
    ) n
  )
  select jsonb_build_object(
    'owned', coalesce((
      select jsonb_agg(jsonb_build_array(o.card_id, o.copies) order by o.card_id)
      from (
        select ci.card_id, sum(ci.quantity)::integer as copies
        from public.collection_items ci
        where ci.user_id = auth.uid()
        group by ci.card_id
        having sum(ci.quantity) > 0
      ) o
    ), '[]'::jsonb),
    'built', coalesce((
      select jsonb_agg(
               jsonb_build_object(
                 'id', d.id,
                 'code', d.code,
                 'name', d.name,
                 'cards', coalesce((
                   select jsonb_agg(jsonb_build_array(dc.card_id, dc.copies) order by dc.card_id)
                   from (
                     select c.card_id, sum(c.quantity)::integer as copies
                     from public.deck_cards c
                     where c.deck_id = d.id
                     group by c.card_id
                   ) dc
                 ), '[]'::jsonb)
               )
               order by d.name, d.id
             )
      from public.decks d
      where d.user_id = auth.uid()
        and d.is_built
        and not exists (select 1 from family f where f.id = d.id)
    ), '[]'::jsonb)
  )
$$;

revoke all on function public.my_card_availability(uuid) from public, anon;
grant execute on function public.my_card_availability(uuid) to authenticated, service_role;

-- === deck_build_info: one read for the deck page ===

-- {builtCount, publicLocked, copiedFrom, clonedFromDeleted} for a deck the caller can see, else null. copiedFrom
-- ({code, slug, name}) only for a copy of another player's deck, while the caller can see that deck; slug is the path
-- decoration beside the code ("deck" without a commander). clonedFromDeleted: it was copied from another player's deck
-- that has since been deleted.
create function public.deck_build_info(p_deck_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'builtCount', d.built_count,
    'publicLocked', public.deck_public_locked(d.id),
    'copiedFrom', (
      select jsonb_build_object('code', s.code, 'slug', coalesce(c.slug, 'deck'), 'name', s.name)
      from public.decks s
      left join public.cards c on c.id = s.commander_1
      where s.id = d.copied_from and d.copied_from_player and (s.is_public or s.user_id = auth.uid())
    ),
    'clonedFromDeleted', d.copied_from_player and d.copied_from is null
  )
  from public.decks d
  where d.id = p_deck_id and (d.is_public or d.user_id = auth.uid())
$$;

revoke all on function public.deck_build_info(uuid) from public;
grant execute on function public.deck_build_info(uuid) to anon, authenticated;
