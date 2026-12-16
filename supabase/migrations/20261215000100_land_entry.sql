-- T144: Build learns which lands enter tapped. serving_build_pool also returns `tapped` (the pool's and the deck's lands
-- that always enter tapped) and `mayTap` (those that may enter untapped), from Tagger's tags, whose ids live in
-- app_config.land_entry. Build takes an untapped land before one that may enter tapped, and that before one that always
-- does, and leaves a slot to a basic rather than an always-tapped land unless a colour would stay short.
-- Rollback: re-create serving_build_pool from 20261007000100_review_fixes.sql (callers ignore the two keys) and delete
-- the land_entry row.

insert into public.app_config (key, value, is_public)
values (
  'land_entry',
  jsonb_build_object(
    -- Tagger "tapland": non-basic lands that come into play tapped.
    'tappedTagId', '66cf0e37-bf81-4ef6-9b07-f319f44efe7c',
    -- Tagger "conditional-tapland": lands that enter tapped or untapped depending on a condition (shock, check, fast lands).
    'conditionalTagId', 'f45f1a50-c48d-4312-87b0-ef7fd4b43852'
  ),
  false
)
on conflict (key) do nothing;

create or replace function public.serving_build_pool(
  p_commander_ids integer[],
  p_card_ids integer[],
  p_exclude integer[],
  p_allow_game_changers boolean,
  p_basic_names text[],
  p_owned integer[] default null,
  p_limit integer default 400
)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  with limits as materialized (
    select (value ->> 'poolCards')::integer as pool_cards, (value ->> 'deckCards')::integer as deck_cards
    from public.app_config where key = 'serving_limits'
  ),
  asked as materialized (
    select least(coalesce(p_limit, l.pool_cards), l.pool_cards) as pool_limit,
           (coalesce(p_card_ids, '{}'::integer[]))[1:l.deck_cards] as card_ids,
           -- A collection is at most app_config.collections.maxEntries cards.
           case when p_owned is null then null
                else p_owned[1:(select (value ->> 'maxEntries')::integer from public.app_config where key = 'collections')]
           end as owned
    from limits l
  ),
  commanders as (
    select coalesce(array_agg(distinct x order by x), '{}'::integer[]) as ids
    from unnest(coalesce(p_commander_ids, '{}'::integer[])) as x
  ),
  target as materialized (
    select m.ids[1] as c1,
           coalesce(m.ids[2], 0) as c2,
           (select k.id from public.commander_keys k
             where k.commander_1 = m.ids[1] and coalesce(k.commander_2, 0) = coalesce(m.ids[2], 0)) as key_id
    from commanders m
  ),
  pool as materialized (
    select 'own'::text as part, p.pool, p."position", p.card
    from asked a, public.serving_add_pool(p_commander_ids, p_exclude, p_allow_game_changers, a.owned, a.pool_limit, 'adds') p
    union all
    select 'open'::text, p.pool, p."position", p.card
    from asked a, public.serving_add_pool(p_commander_ids, p_exclude, p_allow_game_changers, null, a.pool_limit, 'adds') p
    where a.owned is not null
  ),
  ids as materialized (
    select (p.card).card_id as card_id from pool p where (p.card).card_id is not null
    union
    select x from asked a, unnest(a.card_ids) as x
  ),
  -- The ids as one array, so the pair tables are probed by index instead of hashed whole.
  id_list as materialized (
    select coalesce(array_agg(card_id), '{}'::integer[]) as v from ids
  ),
  own as (
    select p.card_a, p.card_b, p.lift
    from public.commander_card_pairs p, target t, id_list i
    where p.commander_1 = t.c1 and p.commander_2 = t.c2 and p.card_a = any (i.v) and p.card_b = any (i.v)
  ),
  glob as (
    select p.card_a, p.card_b, p.lift
    from public.card_pairs p, id_list i
    where p.card_a = any (i.v) and p.card_b = any (i.v)
  ),
  weights as (
    select i.card_id, coalesce(s.inclusion_shrunk, g.rate, 0)::real as rate, coalesce(s.decks_with, 0) as key_decks
    from ids i
    cross join target t
    left join public.commander_card_stats s on s.commander_key_id = t.key_id and s.card_id = i.card_id
    left join public.card_global_stats g on g.card_id = i.card_id
  ),
  basics as (
    -- By slug (unique, indexed): a basic land's slug is its name in lower case.
    select c.id from public.cards c
    where c.slug = any (array(select lower(n) from unnest(coalesce(p_basic_names, '{}'::text[])) as n))
      and c.is_basic_land and c.deleted_at is null
  ),
  -- How each land enters (T144): Tagger's tags for lands that always enter tapped and lands that may enter untapped,
  -- their ids in app_config.land_entry. A land tagged both enters untapped on a condition, so it counts as the latter.
  land_tags as materialized (
    select (value ->> 'tappedTagId')::uuid as tapped, (value ->> 'conditionalTagId')::uuid as conditional
    from public.app_config where key = 'land_entry'
  ),
  entry as (
    select t.card_id, bool_or(k.ancestor_id = g.conditional) as conditional
    from id_list i
    cross join land_tags g
    join public.card_tags t on t.card_id = any (i.v)
    join public.tag_closure k on k.descendant_id = t.tag_id and k.ancestor_id in (g.tapped, g.conditional)
    group by t.card_id
  ),
  combos as materialized (
    select * from public.serving_deck_combos((select v from id_list), p_commander_ids, p_exclude, p_allow_game_changers, true)
  )
  select jsonb_build_object(
    'pool', coalesce((select jsonb_agg(jsonb_build_object('part', part, 'pool', pool, 'position', "position", 'card', card)) from pool), '[]'::jsonb),
    'own', coalesce((select jsonb_agg(jsonb_build_array(card_a, card_b, lift)) from own), '[]'::jsonb),
    'global', coalesce((select jsonb_agg(jsonb_build_array(card_a, card_b, lift)) from glob), '[]'::jsonb),
    'cards', coalesce((select jsonb_agg(jsonb_build_array(card_id, rate, key_decks)) from weights), '[]'::jsonb),
    -- Each missing card once: many combos share one.
    'combos', coalesce((select jsonb_agg(to_jsonb(c) - 'card') from combos c), '[]'::jsonb),
    'missing', coalesce(
      (select jsonb_agg(m.card) from (select distinct on (c.missing) c.card from combos c where c.missing is not null order by c.missing) m),
      '[]'::jsonb),
    'basics', coalesce(
      (select jsonb_agg(to_jsonb(r)) from public.serving_cards(p_commander_ids, array(select id from basics)) r),
      '[]'::jsonb),
    'tapped', coalesce((select jsonb_agg(card_id order by card_id) from entry where not conditional), '[]'::jsonb),
    'mayTap', coalesce((select jsonb_agg(card_id order by card_id) from entry where conditional), '[]'::jsonb)
  )
$$;

revoke all on function public.serving_build_pool(integer[], integer[], integer[], boolean, text[], integer[], integer) from public;
grant execute on function public.serving_build_pool(integer[], integer[], integer[], boolean, text[], integer[], integer)
  to anon, authenticated, service_role;
