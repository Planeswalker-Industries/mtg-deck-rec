-- Deck Assemble (T110), part 2: built marks, the builders count, copies and the copy family.
--
-- 1. deck_built_marks: a player's built mark on a deck they don't own, a reference that never copies the deck. The
--    marker keeps reading the deck and its cards, even after its owner deletes it. The owner keeps decks.is_built.
-- 2. deck_builders and decks.built_count: "Built N times", the other players who ever marked the deck built or copied
--    it, counted once each. Unmarking never removes a row, so the count never goes down and toggling can't raise it.
--    Writing it never touches updated_at: the deck's content didn't change, so the corpus has nothing to re-read.
-- 3. copy_deck: a copy of another player's deck (the deck page's Edit), with copied_from, an original snapshot of the
--    source's cards, and the caller counted as a builder. duplicate_deck records copied_from too, without counting.
-- 4. The Public lock: while another player has a mark on a deck or a live copy of it, its owner can't make it private.
-- 5. my_card_availability: marked decks hold their cards like the caller's own built decks, and a built deck in the
--    copy family of the deck being improved holds nothing against it. A copy is a draft of the same cardboard.
-- 6. deck_build_info: the deck page's count, the viewer's mark, the lock, the source of a copy and the deleted flag.
-- 7. Rename, visibility and built refuse an owner's deleted deck.

-- === Tables ===

create table public.deck_built_marks (
  user_id uuid not null references auth.users (id) on delete cascade,
  deck_id uuid not null references public.decks (id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (user_id, deck_id)
);
-- The Public lock and orphan_shared_decks look marks up by deck.
create index deck_built_marks_deck on public.deck_built_marks (deck_id);

comment on table public.deck_built_marks is
  'A player''s built mark on another player''s deck: its cards are taken in their collection. Written by set_deck_built.';

create table public.deck_builders (
  deck_id uuid not null references public.decks (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  first_at timestamptz not null default now(),
  primary key (deck_id, user_id)
);
-- An account delete cascades here.
create index deck_builders_user on public.deck_builders (user_id);

comment on table public.deck_builders is
  'Every other player who ever marked the deck built or copied it, once each. Never read through the API.';

alter table public.decks add column built_count integer not null default 0;
comment on column public.decks.built_count is
  'Other players who ever marked the deck built or copied it (deck_builders). Never goes down; never moves updated_at.';

alter table public.deck_built_marks enable row level security;
alter table public.deck_builders enable row level security;

create policy own_built_marks_read on public.deck_built_marks
  for select to authenticated using (user_id = (select auth.uid()));

revoke all on public.deck_built_marks, public.deck_builders from anon, authenticated;
grant select on public.deck_built_marks to authenticated;
grant all on public.deck_built_marks, public.deck_builders to service_role;

-- === A marker reads the deck, its cards and its original, deleted or not ===

create policy built_decks_read on public.decks
  for select to authenticated using (
    exists (select 1 from public.deck_built_marks m where m.deck_id = decks.id and m.user_id = (select auth.uid()))
  );
create policy built_deck_cards_read on public.deck_cards
  for select to authenticated using (
    exists (select 1 from public.deck_built_marks m where m.deck_id = deck_cards.deck_id and m.user_id = (select auth.uid()))
  );
create policy built_deck_snapshots_read on public.deck_snapshots
  for select to authenticated using (
    exists (select 1 from public.deck_built_marks m where m.deck_id = deck_snapshots.deck_id and m.user_id = (select auth.uid()))
  );

-- === Helpers (no API role) ===

-- Whether p_user may see the deck: the same rule as the read policies. Null p_user is a signed-out visitor.
create function public.deck_readable_by(p_deck_id uuid, p_user uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.decks d
    where d.id = p_deck_id
      and (
        (d.deleted_at is null and (d.is_public or d.user_id = p_user))
        or exists (select 1 from public.deck_built_marks m where m.deck_id = d.id and m.user_id = p_user)
      )
  )
$$;

-- Whether other players depend on the deck: a mark, or a live copy, by anyone but its owner. Locks Public on, and
-- keeps the deck when its owner's account goes. The owner's own copies don't count.
create function public.deck_public_locked(p_deck_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.deck_built_marks m join public.decks d on d.id = m.deck_id
    where m.deck_id = p_deck_id and m.user_id is distinct from d.user_id
  ) or exists (
    select 1 from public.decks c join public.decks d on d.id = c.copied_from
    where c.copied_from = p_deck_id and c.deleted_at is null and c.user_id is distinct from d.user_id
  )
$$;

-- Counts p_user among the deck's builders the first time only.
create function public.record_deck_builder(p_deck_id uuid, p_user uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.deck_builders (deck_id, user_id) values (p_deck_id, p_user)
  on conflict (deck_id, user_id) do nothing;
  if found then
    update public.decks d set built_count = d.built_count + 1 where d.id = p_deck_id;
  end if;
end;
$$;

revoke all on function public.deck_readable_by(uuid, uuid) from public, anon, authenticated;
revoke all on function public.deck_public_locked(uuid) from public, anon, authenticated;
revoke all on function public.record_deck_builder(uuid, uuid) from public, anon, authenticated;

-- === set_deck_built: the owner's switch, or anyone else's mark ===

-- Replaces 20261006000600_collection_mode.sql. The owner sets is_built (not on a deleted deck). Anyone else who can see
-- the deck marks or unmarks it; a first mark counts them as a builder. Unmarking a deck its owner deleted works while
-- the mark lasts, and then the deck is gone for them too.
create or replace function public.set_deck_built(p_deck_id uuid, p_is_built boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := auth.uid();
  v_owner uuid;
  v_deleted boolean;
begin
  if uid is null then
    raise exception 'NOT_SIGNED_IN';
  end if;
  select d.user_id, d.deleted_at is not null into v_owner, v_deleted from public.decks d where d.id = p_deck_id;
  if v_owner = uid then
    if v_deleted then
      raise exception 'DECK_NOT_FOUND';
    end if;
    update public.decks d set is_built = p_is_built where d.id = p_deck_id;
    return;
  end if;
  if not public.deck_readable_by(p_deck_id, uid) then
    raise exception 'DECK_NOT_FOUND';
  end if;
  if p_is_built then
    insert into public.deck_built_marks (user_id, deck_id) values (uid, p_deck_id)
    on conflict (user_id, deck_id) do nothing;
    perform public.record_deck_builder(p_deck_id, uid);
  else
    delete from public.deck_built_marks m where m.user_id = uid and m.deck_id = p_deck_id;
  end if;
end;
$$;

revoke all on function public.set_deck_built(uuid, boolean) from public, anon;
grant execute on function public.set_deck_built(uuid, boolean) to authenticated, service_role;

-- === copy_deck: another player's deck into the caller's decks ===

-- For a deck the caller can see and doesn't own (owners use duplicate_deck). The copy is public, as every new deck is,
-- and keeps the source's cards as its original so its Changelog compares against the deck as copied. The owner's
-- budget and Deck stats choices stay with the owner.
create function public.copy_deck(p_deck_id uuid)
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
  select * into source from public.decks d where d.id = p_deck_id;
  if source.id is null or source.user_id is not distinct from uid or not public.deck_readable_by(p_deck_id, uid) then
    raise exception 'DECK_NOT_FOUND';
  end if;
  if (select count(*) from public.decks d where d.user_id = uid and d.deleted_at is null) >= max_decks then
    raise exception 'TOO_MANY_DECKS';
  end if;

  insert into public.decks as d (user_id, name, commander_1, commander_2, color_identity, card_count, bracket, include_in_corpus, copied_from)
  values (
    uid,
    public.clean_deck_name(left(source.name, max_name - 7) || ' (copy)', max_name),
    source.commander_1, source.commander_2, source.color_identity, source.card_count, source.bracket,
    source.include_in_corpus, source.id
  )
  returning d.id, d.code into new_id, new_code;

  insert into public.deck_cards (deck_id, card_id, section, quantity)
  select new_id, dc.card_id, dc.section, dc.quantity from public.deck_cards dc where dc.deck_id = p_deck_id;

  insert into public.deck_snapshots (deck_id, kind, cards)
  select new_id, 'original', coalesce(
    jsonb_agg(jsonb_build_object('cardId', dc.card_id, 'quantity', dc.quantity, 'section', dc.section) order by dc.section, dc.card_id),
    '[]'::jsonb)
  from public.deck_cards dc where dc.deck_id = p_deck_id;

  perform public.record_deck_builder(p_deck_id, uid);

  return query select new_id, new_code;
end;
$$;

revoke all on function public.copy_deck(uuid) from public, anon;
grant execute on function public.copy_deck(uuid) to authenticated;

-- === duplicate_deck records copied_from ===

-- Identical to 20261130000100_deck_soft_delete.sql apart from copied_from. The owner's own copy neither counts nor
-- locks; it joins the copy family, so a duplicate of a built deck doesn't treat that deck's cards as taken.
create or replace function public.duplicate_deck(p_deck_id uuid, p_name text default null)
returns uuid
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
begin
  if uid is null then
    raise exception 'NOT_SIGNED_IN';
  end if;
  select * into source from public.decks d where d.id = p_deck_id and d.user_id = uid and d.deleted_at is null;
  if source.id is null then
    raise exception 'DECK_NOT_FOUND';
  end if;
  if (select count(*) from public.decks d where d.user_id = uid and d.deleted_at is null) >= max_decks then
    raise exception 'TOO_MANY_DECKS';
  end if;

  insert into public.decks (user_id, name, is_public, commander_1, commander_2, color_identity, card_count, bracket, include_in_corpus, stat_choices, copied_from)
  values (
    uid,
    coalesce(public.clean_deck_name(p_name, max_name), public.clean_deck_name(left(source.name, max_name - 7) || ' (copy)', max_name)),
    source.is_public, source.commander_1, source.commander_2, source.color_identity, source.card_count, source.bracket, source.include_in_corpus,
    source.stat_choices, source.id
  )
  returning id into new_id;

  insert into public.deck_cards (deck_id, card_id, section, quantity)
  select new_id, dc.card_id, dc.section, dc.quantity from public.deck_cards dc where dc.deck_id = p_deck_id;

  -- The source is the caller's own deck (checked above), so its budget comes along.
  insert into public.deck_budgets (deck_id, card_cap_usd, spend_usd)
  select new_id, b.card_cap_usd, b.spend_usd from public.deck_budgets b where b.deck_id = p_deck_id;

  return new_id;
end;
$$;

revoke all on function public.duplicate_deck(uuid, text) from public, anon;
grant execute on function public.duplicate_deck(uuid, text) to authenticated;

-- === Rename and visibility: the owner's live decks; Public locks while others depend on it ===

-- Identical to 20260916000200_saved_decks.sql apart from deleted_at.
create or replace function public.rename_deck(p_deck_id uuid, p_name text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := auth.uid();
  max_name integer := coalesce((select (value ->> 'maxNameChars')::integer from public.app_config where key = 'decks'), 80);
  clean_name text := public.clean_deck_name(p_name, max_name);
  hit uuid;
begin
  if uid is null then
    raise exception 'NOT_SIGNED_IN';
  end if;
  if clean_name is null then
    raise exception 'DECK_NAME_REQUIRED';
  end if;
  update public.decks d set name = clean_name, updated_at = now()
  where d.id = p_deck_id and d.user_id = uid and d.deleted_at is null
  returning d.id into hit;
  if hit is null then
    raise exception 'DECK_NOT_FOUND';
  end if;
end;
$$;

revoke all on function public.rename_deck(uuid, text) from public, anon;
grant execute on function public.rename_deck(uuid, text) to authenticated;

-- 20260916000200_saved_decks.sql plus deleted_at and PUBLIC_LOCKED: going private is refused while another player has
-- a mark on the deck or a live copy of it. Making it public is always allowed.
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
  -- Locks the row, so a visibility change and the lock check see one state.
  select d.id into hit from public.decks d
  where d.id = p_deck_id and d.user_id = uid and d.deleted_at is null
  for update;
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

-- === orphan_shared_decks counts marks too ===

-- Replaces 20261130000100_deck_soft_delete.sql: a deck another player marked built is kept as well as one they copied.
create or replace function public.orphan_shared_decks(p_user uuid)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_kept integer;
begin
  update public.decks d set user_id = null
  where d.user_id = p_user and public.deck_public_locked(d.id);
  get diagnostics v_kept = row_count;
  return v_kept;
end;
$$;

revoke all on function public.orphan_shared_decks(uuid) from public, anon, authenticated;

-- === my_card_availability: marked decks hold cards; the copy family holds nothing ===

-- Replaces 20261006000600_collection_mode.sql. Security definer now, keyed on auth.uid() in every read: the copy-family
-- walk has to pass through decks the caller can't read (a deleted source, another player's private copy) to reach their
-- own relatives. It returns only the caller's collection and the decks they built or marked.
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
      where (
          (d.user_id = auth.uid() and d.is_built and d.deleted_at is null)
          or exists (select 1 from public.deck_built_marks m where m.deck_id = d.id and m.user_id = auth.uid())
        )
        and not exists (select 1 from family f where f.id = d.id)
    ), '[]'::jsonb)
  )
$$;

revoke all on function public.my_card_availability(uuid) from public, anon;
grant execute on function public.my_card_availability(uuid) to authenticated, service_role;

-- === deck_build_info: one read for the deck page ===

-- {builtCount, viewerBuilt, publicLocked, copiedFrom, deleted} for a deck the caller can see, else null. viewerBuilt is
-- the owner's switch for the owner, the viewer's mark for anyone signed in, false signed out. copiedFrom ({code, slug,
-- name}) only while the caller can see the source; slug is the path decoration beside the code ("deck" without a
-- commander). deleted is only ever true for a player who marked the deck built.
create function public.deck_build_info(p_deck_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'builtCount', d.built_count,
    'viewerBuilt', case
      when d.user_id = auth.uid() then d.is_built
      else exists (select 1 from public.deck_built_marks m where m.deck_id = d.id and m.user_id = auth.uid())
    end,
    'publicLocked', public.deck_public_locked(d.id),
    'copiedFrom', (
      select jsonb_build_object('code', s.code, 'slug', coalesce(c.slug, 'deck'), 'name', s.name)
      from public.decks s
      left join public.cards c on c.id = s.commander_1
      where s.id = d.copied_from and public.deck_readable_by(s.id, auth.uid())
    ),
    'deleted', d.deleted_at is not null
  )
  from public.decks d
  where d.id = p_deck_id and public.deck_readable_by(d.id, auth.uid())
$$;

revoke all on function public.deck_build_info(uuid) from public;
grant execute on function public.deck_build_info(uuid) to anon, authenticated;
