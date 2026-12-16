-- The printing each card of a saved deck shows (contract v51; owner approved 2026-12-16).
--
-- 1. deck_cards.printing_id: the printing whose art the deck page, the Assemble page and the link preview show for
--    that card; null shows the card's default art. printing_from_list: the printing was named in the decklist itself
--    ("1 Sol Ring (C21) 263"), so reopening the deck writes it back onto the line.
-- 2. save_deck picks each card's printing, in this order: the one the decklist names (a card row's "printingId");
--    else the one the saver's collection shows on the collection page (their zoom choice while
--    they still own it in that finish, else the most valuable printing they own: @mtg/core/collection
--    ownedPrintings and shownPrinting); else the one already stored, unless that one came from the list and the
--    list no longer names it. A row without the "printingId" key (a save that doesn't carry the list's printings)
--    keeps a stored list printing as it is. A printing that is not a printing of the card is ignored. Same
--    signature; otherwise identical to 20261214000300_deck_competitive.sql.
-- 3. duplicate_deck and copy_deck carry both columns, so a copy shows the art its source was saved with. Otherwise
--    identical to 20261214000300_deck_competitive.sql.
--
-- Both columns are covered by the table's select grant to anon and authenticated (20260916000200_saved_decks.sql);
-- writes go only through the functions below. Rows saved before this read as null: the default art.
--
-- Rollback: drop the two columns (and the index) and re-run the three functions from
-- 20261214000300_deck_competitive.sql.

alter table public.deck_cards
  add column printing_id uuid references public.printings (id),
  add column printing_from_list boolean not null default false;

create index deck_cards_printing on public.deck_cards (printing_id) where printing_id is not null;

comment on column public.deck_cards.printing_id is
  'The printing whose art the deck shows for this card; null shows the default art. Set through save_deck.';
comment on column public.deck_cards.printing_from_list is
  'printing_id was named in the decklist (set and collector number), not taken from the owner''s collection.';

-- The printing a user's collection page shows for each of the given cards: the zoom choice while that printing is
-- still owned in that finish, else the most valuable owned copy (copies matched by name alone count at the card's
-- reference price, and show no printing), more copies first on a tie. Mirrors @mtg/core/collection shownPrinting.
-- Internal: save_deck calls it; no API role may.
create or replace function public.collection_shown_printings(p_user_id uuid, p_card_ids integer[])
returns table (card_id integer, printing_id uuid)
language sql
stable
security definer
set search_path = ''
as $$
  with owned as (
    select i.card_id, i.printing_id, i.finish, sum(i.quantity) as quantity
    from public.collection_items i
    where i.user_id = p_user_id and i.card_id = any (p_card_ids)
    group by i.card_id, i.printing_id, i.finish
  ),
  priced as (
    select
      o.*,
      case
        when o.printing_id is null then c.reference_price_usd
        when o.finish = 'foil' then p.usd_foil
        when o.finish = 'etched' then p.usd_etched
        else p.usd
      end as price,
      (ch.printing_id is not null) as chosen
    from owned o
    join public.cards c on c.id = o.card_id
    left join public.printings p on p.id = o.printing_id
    left join public.collection_printing_choices ch
      on ch.user_id = p_user_id and ch.card_id = o.card_id and ch.printing_id = o.printing_id and ch.finish = o.finish
  )
  select distinct on (r.card_id) r.card_id, r.printing_id
  from priced r
  order by r.card_id, r.chosen desc, r.price desc nulls last, r.quantity desc
$$;

revoke all on function public.collection_shown_printings(uuid, integer[]) from public, anon, authenticated;
grant execute on function public.collection_shown_printings(uuid, integer[]) to service_role;

create or replace function public.save_deck(
  p_deck_id uuid default null,
  p_name text default null,
  p_cards jsonb default '[]'::jsonb,
  p_bracket smallint default null,
  p_stat_choices jsonb default null,
  p_budget jsonb default null,
  p_competitive boolean default null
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
    if (select count(*) from public.decks d where d.user_id = uid) >= max_decks then
      raise exception 'TOO_MANY_DECKS';
    end if;
    insert into public.decks (user_id, name) values (uid, clean_name) returning id into v_deck_id;
  else
    -- Also locks the row, so concurrent saves of one deck serialise.
    update public.decks d set name = clean_name, updated_at = now()
    where d.id = v_deck_id and d.user_id = uid
    returning d.id into v_deck_id;
    if v_deck_id is null then
      raise exception 'DECK_NOT_FOUND';
    end if;
  end if;

  -- One row per card and section: the upsert below fails when a key repeats. A commander sent twice is still one
  -- commander; repeated main entries add up. A deck has one companion, one copy: the first one sent is kept.
  -- A row's "printingId" is the printing its decklist line names (null: none); one that isn't a printing of the card
  -- is ignored. A row without the key comes from a save that doesn't know the list (the structured editor).
  create temp table stg_deck_cards on commit drop as
  with sent as (
    select
      j."cardId" as card_id,
      case lower(coalesce(j.section, 'main'))
        when 'commander' then 'commander'
        when 'companion' then 'companion'
        else 'main'
      end as section,
      least(greatest(coalesce(j.quantity, 1), 1), 100) as quantity,
      p.id as printing_id,
      -- The key present (even null) says the save knows the list's printings; absent keeps a stored list printing.
      e.item ? 'printingId' as printing_known,
      e.ord
    from jsonb_array_elements(coalesce(p_cards, '[]'::jsonb)) with ordinality as e(item, ord)
    cross join lateral jsonb_to_record(e.item) as j("cardId" integer, quantity integer, section text, "printingId" uuid)
    left join public.printings p on p.id = j."printingId" and p.card_id = j."cardId" and p.deleted_at is null
    where j."cardId" is not null
      and exists (select 1 from public.cards c where c.id = j."cardId" and c.deleted_at is null)
  ),
  grouped as (
    select
      r.card_id,
      r.section,
      case r.section
        when 'commander' then max(r.quantity)
        when 'companion' then 1
        else least(sum(r.quantity), 100)
      end::smallint as quantity,
      (array_agg(r.printing_id order by r.ord) filter (where r.printing_id is not null))[1] as listed_printing_id,
      bool_or(r.printing_known) as printing_known
    from sent r
    where r.section <> 'companion'
      or r.card_id = (select s.card_id from sent s where s.section = 'companion' order by s.ord limit 1)
    group by r.card_id, r.section
  ),
  collection as (
    select cp.card_id, cp.printing_id
    from public.collection_shown_printings(uid, array(select distinct g.card_id from grouped g)) cp
  )
  -- The list's printing (sent, or stored when this save doesn't know the list's), else the collection's, else the one
  -- stored before, unless the list put it there and no longer names it.
  select
    g.card_id,
    g.section,
    g.quantity,
    case
      when g.listed_printing_id is not null then g.listed_printing_id
      when not g.printing_known and dc.printing_from_list then dc.printing_id
      else coalesce(col.printing_id, case when not dc.printing_from_list then dc.printing_id end)
    end as printing_id,
    g.listed_printing_id is not null or (not g.printing_known and coalesce(dc.printing_from_list, false)) as printing_from_list
  from grouped g
  left join collection col on col.card_id = g.card_id
  left join public.deck_cards dc on dc.deck_id = v_deck_id and dc.card_id = g.card_id and dc.section = g.section;

  -- Only the differences are written, so an unchanged save leaves no dead rows behind.
  delete from public.deck_cards dc
  where dc.deck_id = v_deck_id
    and not exists (
      select 1 from stg_deck_cards s where s.card_id = dc.card_id and s.section = dc.section
    );

  insert into public.deck_cards (deck_id, card_id, section, quantity, printing_id, printing_from_list)
  select v_deck_id, s.card_id, s.section, s.quantity, s.printing_id, s.printing_from_list from stg_deck_cards s
  on conflict (deck_id, card_id, section) do update
    set quantity = excluded.quantity, printing_id = excluded.printing_id, printing_from_list = excluded.printing_from_list
  where (public.deck_cards.quantity, public.deck_cards.printing_id, public.deck_cards.printing_from_list)
    is distinct from (excluded.quantity, excluded.printing_id, excluded.printing_from_list);
  select
    min(c.id) filter (where s.section = 'commander'),
    max(c.id) filter (where s.section = 'commander'),
    coalesce(bit_or(c.color_identity) filter (where s.section = 'commander'), 0)::smallint,
    -- The companion is beside the 100: it never counts in the deck's size.
    coalesce(sum(s.quantity) filter (where s.section <> 'companion'), 0)::integer,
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
      -- Null keeps the stored switch, as a null bracket keeps the bracket.
      competitive = coalesce(p_competitive, d.competitive),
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

revoke all on function public.save_deck(uuid, text, jsonb, smallint, jsonb, jsonb, boolean) from public, anon;
grant execute on function public.save_deck(uuid, text, jsonb, smallint, jsonb, jsonb, boolean) to authenticated;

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
  select * into source from public.decks d where d.id = p_deck_id and d.user_id = uid;
  if source.id is null then
    raise exception 'DECK_NOT_FOUND';
  end if;
  if (select count(*) from public.decks d where d.user_id = uid) >= max_decks then
    raise exception 'TOO_MANY_DECKS';
  end if;

  insert into public.decks (user_id, name, is_public, commander_1, commander_2, color_identity, card_count, bracket, competitive, include_in_corpus, stat_choices, copied_from, family_id)
  values (
    uid,
    coalesce(public.clean_deck_name(p_name, max_name), public.clean_deck_name(left(source.name, max_name - 7) || ' (copy)', max_name)),
    source.is_public, source.commander_1, source.commander_2, source.color_identity, source.card_count, source.bracket, source.competitive, source.include_in_corpus,
    source.stat_choices, source.id, coalesce(source.family_id, source.id)
  )
  returning id into new_id;

  insert into public.deck_cards (deck_id, card_id, section, quantity, printing_id, printing_from_list)
  select new_id, dc.card_id, dc.section, dc.quantity, dc.printing_id, dc.printing_from_list from public.deck_cards dc where dc.deck_id = p_deck_id;

  -- The source is the caller's own deck (checked above), so its budget comes along.
  insert into public.deck_budgets (deck_id, card_cap_usd, spend_usd)
  select new_id, b.card_cap_usd, b.spend_usd from public.deck_budgets b where b.deck_id = p_deck_id;

  return new_id;
end;
$$;

revoke all on function public.duplicate_deck(uuid, text) from public, anon;
grant execute on function public.duplicate_deck(uuid, text) to authenticated;

create or replace function public.copy_deck(p_deck_id uuid, p_built boolean default false)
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
    user_id, name, commander_1, commander_2, color_identity, card_count, bracket, competitive, include_in_corpus,
    is_built, copied_from, copied_from_player, family_id
  )
  values (
    uid,
    public.clean_deck_name(left(source.name, max_name - 7) || ' (copy)', max_name),
    source.commander_1, source.commander_2, source.color_identity, source.card_count, source.bracket, source.competitive,
    source.include_in_corpus, coalesce(p_built, false), source.id, true, coalesce(source.family_id, source.id)
  )
  returning d.id, d.code into new_id, new_code;

  insert into public.deck_cards (deck_id, card_id, section, quantity, printing_id, printing_from_list)
  select new_id, dc.card_id, dc.section, dc.quantity, dc.printing_id, dc.printing_from_list from public.deck_cards dc where dc.deck_id = p_deck_id;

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
