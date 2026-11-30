-- Deck Assemble (T110), part 1: soft delete and ownerless decks.
--
-- 1. An owner's delete hides a deck (decks.deleted_at) instead of removing it: from its owner, from strangers and from
--    the homepage. Only an admin removes the row (T111). Its cards keep feeding the aggregates, as a hidden deck's do.
-- 2. A deck other players depend on (a copy of it, and from 20261130000200 a built mark on it) outlives its owner's
--    account: decks.user_id goes null instead of the row cascading away. orphan_shared_decks does that from the
--    auth.users delete trigger, so every way an account is deleted keeps them, as it already re-keys votes.
-- 3. decks.copied_from: the deck a copy was made from, for a copy's Changelog link, the Public lock and the copy
--    family the collection's availability ignores (20261130000200 writes it).
-- 4. A deleted deck no longer counts toward the deck cap (maxDecks), and saving or duplicating one is refused as missing.

alter table public.decks add column deleted_at timestamptz;
-- The FK stays on delete cascade: an unshared deck still goes with its owner's account.
alter table public.decks alter column user_id drop not null;
alter table public.decks add column copied_from uuid references public.decks (id) on delete set null;

comment on column public.decks.deleted_at is
  'Set by delete_deck: the owner deleted the deck. Hidden from every API read; only an admin removes the row.';
comment on column public.decks.user_id is
  'The owner. Null when the owner deleted their account while other players had copied (or marked built) the deck.';
comment on column public.decks.copied_from is
  'The deck this one was copied from (copy_deck, duplicate_deck). Null for an original, or when that deck was removed.';

-- The copy-family walk and the Public lock look copies up by their source.
create index decks_copied_from on public.decks (copied_from) where copied_from is not null;

-- === Reads: a deleted deck is gone for everyone, its owner included ===

drop policy own_decks_read on public.decks;
drop policy public_decks_read on public.decks;
drop policy own_decks_delete on public.decks;
create policy own_decks_read on public.decks
  for select to authenticated using (user_id = (select auth.uid()) and deleted_at is null);
create policy public_decks_read on public.decks
  for select to anon, authenticated using (is_public and deleted_at is null);

drop policy own_deck_cards_read on public.deck_cards;
drop policy public_deck_cards_read on public.deck_cards;
create policy own_deck_cards_read on public.deck_cards
  for select to authenticated using (
    exists (select 1 from public.decks d where d.id = deck_id and d.user_id = (select auth.uid()) and d.deleted_at is null)
  );
create policy public_deck_cards_read on public.deck_cards
  for select to anon, authenticated using (
    exists (select 1 from public.decks d where d.id = deck_id and d.is_public and d.deleted_at is null)
  );

-- Readable exactly when the deck is, like deck_cards.
drop policy own_deck_snapshots_read on public.deck_snapshots;
drop policy public_deck_snapshots_read on public.deck_snapshots;
create policy own_deck_snapshots_read on public.deck_snapshots
  for select to authenticated using (
    exists (select 1 from public.decks d where d.id = deck_id and d.user_id = (select auth.uid()) and d.deleted_at is null)
  );
create policy public_deck_snapshots_read on public.deck_snapshots
  for select to anon, authenticated using (
    exists (select 1 from public.decks d where d.id = deck_id and d.is_public and d.deleted_at is null)
  );

-- Deleting goes through delete_deck only.
revoke delete on public.decks from authenticated;

-- === delete_deck ===

-- Hides one of the caller's decks. updated_at stays: the deck's content didn't change, so the corpus has nothing to
-- re-read. A deck that isn't the caller's, or is already deleted, is reported missing.
create function public.delete_deck(p_deck_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := auth.uid();
begin
  if uid is null then
    raise exception 'NOT_SIGNED_IN';
  end if;
  update public.decks d set deleted_at = now()
  where d.id = p_deck_id and d.user_id = uid and d.deleted_at is null;
  if not found then
    raise exception 'DECK_NOT_FOUND';
  end if;
end;
$$;

revoke all on function public.delete_deck(uuid) from public, anon;
grant execute on function public.delete_deck(uuid) to authenticated;

-- === Ownerless decks ===

-- Lets go of p_user's decks that another player depends on, so deleting the account leaves them in place with no
-- owner: a deck another player has a live copy of. 20261130000200 adds built marks. Returns how many it kept.
-- Deleted decks count too: a copy's family and a marker's reference still point at them.
create function public.orphan_shared_decks(p_user uuid)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_kept integer;
begin
  update public.decks d set user_id = null
  where d.user_id = p_user
    and exists (
      select 1 from public.decks c
      where c.copied_from = d.id and c.deleted_at is null and c.user_id is distinct from p_user
    );
  get diagnostics v_kept = row_count;
  return v_kept;
end;
$$;

revoke all on function public.orphan_shared_decks(uuid) from public, anon, authenticated;

-- Every account delete (delete_my_account, admin_delete_user, the dashboard) runs this before the decks cascade.
-- Identical to 20261007000100_review_fixes.sql apart from the orphan_shared_decks call.
create or replace function public.handle_deleted_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_key text := 'x:' || gen_random_uuid()::text;
begin
  update public.swap_votes
  set voter_key = v_key, user_id = null
  where voter_key = 'u:' || old.id::text or user_id = old.id;
  update public.rec_events
  set voter_key = v_key, user_id = null
  where user_id = old.id;
  perform public.orphan_shared_decks(old.id);
  return old;
end;
$$;

revoke execute on function public.handle_deleted_user() from public, anon, authenticated;

-- === Admin: deleted decks stay listed, marked ===

-- Identical to 20261126000200_admin_user_decks.sql apart from "deletedAt".
create or replace function public.admin_user_decks(p_user_id uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  -- 500: far above any real account's saved decks; the screen lists them all on one page.
  c_max_decks constant integer := 500;
  v_actor uuid := public.require_platform_admin();
  v_decks jsonb;
begin
  select coalesce(jsonb_agg(row_to_json(x)::jsonb order by x."updatedAt" desc, x.id), '[]'::jsonb)
    into v_decks
  from (
    select
      d.id,
      d.code,
      d.name,
      d.is_public as "isPublic",
      d.is_built as "isBuilt",
      array_remove(array[d.commander_1, d.commander_2], null) as "commanderIds",
      d.card_count as "cardCount",
      d.bracket,
      d.created_at as "createdAt",
      d.updated_at as "updatedAt",
      d.deleted_at as "deletedAt"
    from public.decks d
    where d.user_id = p_user_id
    order by d.updated_at desc, d.id
    limit c_max_decks
  ) x;

  insert into public.audit_log (actor, action, payload)
  values (v_actor, 'admin.view_user_decks', jsonb_build_object('user_id', p_user_id));

  return v_decks;
end;
$$;

revoke execute on function public.admin_user_decks(uuid) from public, anon;
grant execute on function public.admin_user_decks(uuid) to authenticated, service_role;

-- === The deck cap counts live decks; a deleted deck can't be saved over or duplicated ===

-- Identical to 20261115000200_deck_budgets.sql apart from deleted_at in the cap and the existing-deck update.
create or replace function public.save_deck(
  p_deck_id uuid default null,
  p_name text default null,
  p_cards jsonb default '[]'::jsonb,
  p_bracket smallint default null,
  p_stat_choices jsonb default null,
  p_budget jsonb default null
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := auth.uid();
  config jsonb := coalesce((select value from public.app_config where key = 'decks'), '{}'::jsonb);
  max_decks integer := coalesce((config ->> 'maxDecks')::integer, 100);
  max_cards integer := coalesce((config ->> 'maxCards')::integer, 250);
  max_name integer := coalesce((config ->> 'maxNameChars')::integer, 80);
  -- About twice the lines Deck stats shows; the app's schema (MAX_STAT_CHOICES) refuses more before this does.
  max_stat_choices integer := coalesce((config ->> 'maxStatChoices')::integer, 32);
  -- A line key is a role's tag id (a UUID), a card type, 'curve', 'lands', 'basicLands' or 'sources:B'.
  max_stat_key integer := coalesce((config ->> 'maxStatChoiceKeyChars')::integer, 64);
  -- Mirrors MAX_BUDGET_USD in the app's schema: an input sanity bound, far above any deck's cost.
  max_budget numeric := coalesce((config ->> 'maxBudgetUsd')::numeric, 100000);
  budget_cap numeric(10,2);
  budget_spend numeric(10,2);
  v_deck_id uuid := p_deck_id;
  clean_name text := public.clean_deck_name(p_name, max_name);
  row_count_in integer := coalesce(jsonb_array_length(p_cards), 0);
  cmd1 integer;
  cmd2 integer;
  identity smallint;
  total integer;
  legal boolean;
begin
  if uid is null then
    raise exception 'NOT_SIGNED_IN';
  end if;
  if clean_name is null then
    raise exception 'DECK_NAME_REQUIRED';
  end if;
  if row_count_in > max_cards then
    raise exception 'DECK_TOO_LARGE';
  end if;
  if p_stat_choices is not null then
    if jsonb_typeof(p_stat_choices) <> 'object' then
      raise exception 'INVALID_STAT_CHOICES';
    end if;
    if (select count(*) from jsonb_object_keys(p_stat_choices)) > max_stat_choices
      or exists (
        select 1 from jsonb_each(p_stat_choices) c
        where char_length(c.key) not between 1 and max_stat_key
          or jsonb_typeof(c.value) <> 'string'
          or (c.value #>> '{}') not in ('ignore', 'buy')
      )
    then
      raise exception 'INVALID_STAT_CHOICES';
    end if;
  end if;
  if p_budget is not null then
    if jsonb_typeof(p_budget) <> 'object'
      or exists (select 1 from jsonb_object_keys(p_budget) k where k not in ('cardCapUsd', 'spendUsd'))
      or exists (
        select 1 from jsonb_each(p_budget) b
        where jsonb_typeof(b.value) <> 'number' or (b.value #>> '{}')::numeric not between 0 and max_budget
      )
    then
      raise exception 'INVALID_BUDGET';
    end if;
    budget_cap := (p_budget ->> 'cardCapUsd')::numeric;
    budget_spend := (p_budget ->> 'spendUsd')::numeric;
  end if;

  if v_deck_id is null then
    if (select count(*) from public.decks d where d.user_id = uid and d.deleted_at is null) >= max_decks then
      raise exception 'TOO_MANY_DECKS';
    end if;
    insert into public.decks (user_id, name) values (uid, clean_name) returning id into v_deck_id;
  else
    -- Also locks the row, so concurrent saves of one deck serialise.
    update public.decks d set name = clean_name, updated_at = now()
    where d.id = v_deck_id and d.user_id = uid and d.deleted_at is null
    returning d.id into v_deck_id;
    if v_deck_id is null then
      raise exception 'DECK_NOT_FOUND';
    end if;
  end if;

  -- One row per card and section: the upsert below fails when a key repeats. A commander sent twice is still one
  -- commander; repeated main entries add up.
  create temp table stg_deck_cards on commit drop as
  select
    r.card_id,
    r.section,
    case when r.section = 'commander' then max(r.quantity) else least(sum(r.quantity), 100) end::smallint as quantity
  from (
    select
      j."cardId" as card_id,
      case when lower(coalesce(j.section, 'main')) = 'commander' then 'commander' else 'main' end as section,
      least(greatest(coalesce(j.quantity, 1), 1), 100) as quantity
    from jsonb_to_recordset(coalesce(p_cards, '[]'::jsonb)) as j("cardId" integer, quantity integer, section text)
    where j."cardId" is not null
      and exists (select 1 from public.cards c where c.id = j."cardId" and c.deleted_at is null)
  ) r
  group by r.card_id, r.section;

  -- Only the differences are written, so an unchanged save leaves no dead rows behind.
  delete from public.deck_cards dc
  where dc.deck_id = v_deck_id
    and not exists (
      select 1 from stg_deck_cards s where s.card_id = dc.card_id and s.section = dc.section
    );

  insert into public.deck_cards (deck_id, card_id, section, quantity)
  select v_deck_id, s.card_id, s.section, s.quantity from stg_deck_cards s
  on conflict (deck_id, card_id, section) do update set quantity = excluded.quantity
  where public.deck_cards.quantity is distinct from excluded.quantity;

  select
    min(c.id) filter (where s.section = 'commander'),
    max(c.id) filter (where s.section = 'commander'),
    coalesce(bit_or(c.color_identity) filter (where s.section = 'commander'), 0)::smallint,
    coalesce(sum(s.quantity), 0)::integer,
    bool_and(c.legal_commander = 'legal')
  into cmd1, cmd2, identity, total, legal
  from stg_deck_cards s
  join public.cards c on c.id = s.card_id;

  update public.decks d
  set commander_1 = cmd1,
      commander_2 = case when cmd2 is distinct from cmd1 then cmd2 end,
      color_identity = coalesce(identity, 0),
      card_count = coalesce(total, 0),
      bracket = coalesce(p_bracket, d.bracket),
      -- Null keeps the stored choices, as a null bracket keeps the bracket.
      stat_choices = coalesce(p_stat_choices, d.stat_choices),
      -- Legality only. Visibility deliberately does not gate this; see the column comment.
      include_in_corpus = coalesce(legal, false) and cmd1 is not null,
      updated_at = now()
  where d.id = v_deck_id;

  -- Null keeps the stored budget; an empty one clears it; otherwise the row is written only when it changes.
  if p_budget is not null then
    if budget_cap is null and budget_spend is null then
      delete from public.deck_budgets b where b.deck_id = v_deck_id;
    else
      insert into public.deck_budgets (deck_id, card_cap_usd, spend_usd)
      values (v_deck_id, budget_cap, budget_spend)
      on conflict (deck_id) do update set card_cap_usd = excluded.card_cap_usd, spend_usd = excluded.spend_usd, updated_at = now()
      where (public.deck_budgets.card_cap_usd, public.deck_budgets.spend_usd) is distinct from (excluded.card_cap_usd, excluded.spend_usd);
    end if;
  end if;

  drop table stg_deck_cards;
  return v_deck_id;
end;
$$;

revoke all on function public.save_deck(uuid, text, jsonb, smallint, jsonb, jsonb) from public, anon;
grant execute on function public.save_deck(uuid, text, jsonb, smallint, jsonb, jsonb) to authenticated;

-- Identical to 20261115000200_deck_budgets.sql apart from deleted_at in the source lookup and the cap.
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

  insert into public.decks (user_id, name, is_public, commander_1, commander_2, color_identity, card_count, bracket, include_in_corpus, stat_choices)
  values (
    uid,
    coalesce(public.clean_deck_name(p_name, max_name), public.clean_deck_name(left(source.name, max_name - 7) || ' (copy)', max_name)),
    source.is_public, source.commander_1, source.commander_2, source.color_identity, source.card_count, source.bracket, source.include_in_corpus,
    source.stat_choices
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

revoke all on function public.duplicate_deck(uuid, text) from public;
grant execute on function public.duplicate_deck(uuid, text) to authenticated;

-- === The homepage's latest decks leave deleted ones out ===

-- Identical to 20261127000600_home_showcase.sql apart from deleted_at in the latest decks.
create or replace function public.home_showcase(p_days integer default 30)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  c_size constant integer := 3; -- plates per column on the homepage
  c_deck_cards constant integer := 100; -- a complete Commander deck
  c_default_days constant integer := 30;
  c_max_days constant integer := 90; -- keeps the visitor count to a scan of recent rows
  v_days integer := greatest(1, least(c_max_days, coalesce(p_days, c_default_days)));
  v_popular jsonb;
  v_latest jsonb := '[]'::jsonb;
  v_seen text[] := '{}';
  r record;
begin
  with app as (
    select k.id, count(distinct e.voter_key) as visitors
    from public.rec_events e
    join public.commander_keys k
      on k.commander_1 = least(e.commander_ids[1], e.commander_ids[2])
     and coalesce(k.commander_2, 0) = coalesce(
           nullif(greatest(e.commander_ids[1], e.commander_ids[2]), least(e.commander_ids[1], e.commander_ids[2])), 0)
    where e.kind = 'shown'
      and e.created_at > now() - make_interval(days => v_days)
    group by k.id
  ),
  ranked as (
    select k.slug, k.commander_1, k.commander_2, coalesce(a.visitors, 0) as visitors, coalesce(s.deck_count, 0) as deck_count
    from public.commander_keys k
    left join app a on a.id = k.id
    left join public.commander_stats s on s.commander_key_id = k.id
    where (a.id is not null or s.deck_count > 0)
      and exists (select 1 from public.cards c where c.id = k.commander_1 and c.deleted_at is null)
      and (k.commander_2 is null
           or exists (select 1 from public.cards c where c.id = k.commander_2 and c.deleted_at is null))
    order by visitors desc, deck_count desc, k.slug
    limit c_size
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'slug', slug, 'commander1', commander_1, 'commander2', commander_2,
           'visitors', visitors, 'deckCount', deck_count
         ) order by visitors desc, deck_count desc, slug), '[]'::jsonb)
  into v_popular
  from ranked;

  -- Newest first, stopping at the third commander, so the read stays short however many decks are saved.
  for r in
    select d.code, d.created_at, p.c1, p.c2
    from public.decks d
    cross join lateral (
      select least(d.commander_1, d.commander_2) as c1,
             nullif(greatest(d.commander_1, d.commander_2), least(d.commander_1, d.commander_2)) as c2
    ) p
    where d.is_public and d.deleted_at is null
      and d.card_count = c_deck_cards
      and p.c1 is not null
    order by d.created_at desc, d.code
  loop
    continue when (r.c1 || ':' || coalesce(r.c2, 0)) = any (v_seen);
    continue when not exists (select 1 from public.cards c where c.id = r.c1 and c.deleted_at is null)
      or (r.c2 is not null and not exists (select 1 from public.cards c where c.id = r.c2 and c.deleted_at is null));
    v_seen := v_seen || (r.c1 || ':' || coalesce(r.c2, 0));
    v_latest := v_latest || jsonb_build_array(jsonb_build_object(
      'code', r.code,
      'slug', (select k.slug from public.commander_keys k
               where k.commander_1 = r.c1 and coalesce(k.commander_2, 0) = coalesce(r.c2, 0)),
      'commander1', r.c1,
      'commander2', r.c2,
      'createdAt', r.created_at
    ));
    exit when cardinality(v_seen) >= c_size;
  end loop;

  return jsonb_build_object('popular', v_popular, 'latest', v_latest);
end;
$$;

comment on function public.home_showcase(integer) is
  'Homepage Commanders & Decks. Reads rec_events for counts only (distinct visitors per commander key); returns no voter keys, user ids, deck names or private decks.';

revoke all on function public.home_showcase(integer) from public;
grant execute on function public.home_showcase(integer) to anon, authenticated;
