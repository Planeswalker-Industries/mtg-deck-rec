-- Saved decks keep the companion (T126).
--
-- 1. deck_cards.section allows 'companion': the one card kept beside the 100.
-- 2. save_deck passes the companion through instead of folding it into the main deck, and keeps at most one companion
--    row (the first one sent), one copy. The deck's card count stays on the commanders and the 99. Otherwise identical to
--    20261115000200_deck_budgets.sql.
-- 3. save_deck_original keeps the companion in the original snapshot too.
--
-- Copying a deck (duplicate_deck, build_deck) copies every section already. The collator reads only 'commander' and
-- 'main', so a companion never reaches the corpus.

alter table public.deck_cards drop constraint deck_cards_section_check;
alter table public.deck_cards add constraint deck_cards_section_check check (section in ('commander', 'main', 'companion'));

comment on column public.deck_cards.section is
  'commander, main (the 99), or companion: at most one per deck, beside the 100 and never in decks.card_count.';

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
      e.ord
    from jsonb_array_elements(coalesce(p_cards, '[]'::jsonb)) with ordinality as e(item, ord)
    cross join lateral jsonb_to_record(e.item) as j("cardId" integer, quantity integer, section text)
    where j."cardId" is not null
      and exists (select 1 from public.cards c where c.id = j."cardId" and c.deleted_at is null)
  )
  select
    r.card_id,
    r.section,
    case r.section
      when 'commander' then max(r.quantity)
      when 'companion' then 1
      else least(sum(r.quantity), 100)
    end::smallint as quantity
  from sent r
  where r.section <> 'companion'
    or r.card_id = (select s.card_id from sent s where s.section = 'companion' order by s.ord limit 1)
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

-- Identical to 20260922000100_deck_snapshots.sql apart from the companion section.
create or replace function public.save_deck_original(p_deck_id uuid, p_cards jsonb)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := auth.uid();
  max_cards integer := coalesce(((select value from public.app_config where key = 'decks') ->> 'maxCards')::integer, 250);
  clean jsonb;
  written integer;
begin
  if uid is null then
    raise exception 'NOT_SIGNED_IN';
  end if;
  if coalesce(jsonb_array_length(p_cards), 0) > max_cards then
    raise exception 'DECK_TOO_LARGE';
  end if;
  if not exists (select 1 from public.decks d where d.id = p_deck_id and d.user_id = uid) then
    raise exception 'DECK_NOT_FOUND';
  end if;

  select coalesce(jsonb_agg(jsonb_build_object('cardId', r."cardId", 'quantity', r.quantity, 'section', r.section) order by r.section, r."cardId"), '[]'::jsonb)
  into clean
  from jsonb_to_recordset(p_cards) as r("cardId" integer, quantity smallint, section text)
  where r.section in ('commander', 'main', 'companion')
    and r.quantity between 1 and 100
    and exists (select 1 from public.cards c where c.id = r."cardId");

  insert into public.deck_snapshots (deck_id, kind, cards)
  values (p_deck_id, 'original', clean)
  on conflict (deck_id, kind) do nothing;
  get diagnostics written = row_count;
  return written > 0;
end;
$$;

revoke all on function public.save_deck_original(uuid, jsonb) from public, anon;
grant execute on function public.save_deck_original(uuid, jsonb) to authenticated;
