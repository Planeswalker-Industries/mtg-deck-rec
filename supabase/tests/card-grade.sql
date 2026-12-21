-- The card grade's inputs (T131): serving_grade_inputs, serving_grade_globals and serving_build_pool's p_grade. Needs the
-- local catalog and corpus, and a grade precompute (cli precompute --part grade). Runs in a transaction and rolls back.
\set ON_ERROR_STOP on
begin;

create temp table t (name text, ok boolean, detail text);
grant all on t to authenticated, anon;
create or replace function chk(p_name text, p_ok boolean, p_detail text default '') returns void
language sql as $$ insert into t values (p_name, coalesce(p_ok, false), p_detail); $$;

-- develop's serving_build_pool (20261215000100_land_entry.sql), to show the round without p_grade is unchanged.
create function pg_temp.build_pool_develop(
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

-- The single commander with the most decks, a pool card to keep, and some of its collection.
select k.commander_1 as cmd, k.color_identity as cmd_identity
from public.commander_keys k join public.commander_stats s on s.commander_key_id = k.id
where k.commander_2 is null order by s.deck_count desc, k.id limit 1 \gset
select (p.card).card_id as kept
from public.serving_add_pool(array[:cmd], array[:cmd], true, null, 400, 'adds') p order by p.pool, p."position" limit 1 \gset
create temp table owned as
  select (p.card).card_id as id from public.serving_add_pool(array[:cmd], array[:cmd], true, null, 400, 'adds') p
  order by p.pool, p."position" offset 1 limit 150;
-- A legal commander the precompute has no set for.
select c.id as lone from public.cards c
where c.can_be_commander and c.legal_commander = 'legal' and c.deleted_at is null
  and not exists (select 1 from public.commander_sets s where s.commander_1 = c.id and s.commander_2 = 0)
order by c.id limit 1 \gset

create temp table r as
select public.serving_build_pool(array[:cmd], array[:kept], array[:cmd, :kept], true, array['Plains', 'Island', 'Forest']) as off_today,
       pg_temp.build_pool_develop(array[:cmd], array[:kept], array[:cmd, :kept], true, array['Plains', 'Island', 'Forest']) as develop,
       public.serving_build_pool(array[:cmd], array[:kept], array[:cmd, :kept], true, array['Plains', 'Island', 'Forest'],
                                 array(select id from owned)) as off_owned,
       pg_temp.build_pool_develop(array[:cmd], array[:kept], array[:cmd, :kept], true, array['Plains', 'Island', 'Forest'],
                                  array(select id from owned)) as develop_owned,
       public.serving_build_pool(array[:cmd], array[:kept], array[:cmd, :kept], true, array['Plains', 'Island', 'Forest'],
                                 null, 400, true) as on_today;
create temp table g as select on_today -> 'grade' as g from r;
create temp table asked as
  select distinct (p -> 'card' ->> 'card_id')::int as id from r, jsonb_array_elements(r.on_today -> 'pool') p
  union select :kept
  union select (c ->> 'missing')::int from r, jsonb_array_elements(r.on_today -> 'combos') c where c ->> 'missing' is not null;

select chk('without p_grade the round is develop''s, with and without a collection',
  off_today = develop and off_owned = develop_owned and not (off_today ? 'grade')) from r;
select chk('with p_grade the round is the same plus the grade', (on_today - 'grade') = off_today and on_today ? 'grade') from r;
select chk('the grade holds the pool''s, the deck''s and the missing pieces'' cards, nothing else',
  (select count(*) from g, jsonb_array_elements(g -> 'cards')) = (select count(*) from asked a join public.cards c on c.id = a.id and c.deleted_at is null)
  and not exists (select 1 from g, jsonb_array_elements(g -> 'cards') c where (c ->> 0)::int not in (select id from asked)));
select chk('the grade reads the commander''s colour identity', (g ->> 'identity')::int = :cmd_identity) from g;
select chk('the commander comes with its type line, text and tags',
  jsonb_array_length(g -> 'commanders') = 1 and (g -> 'commanders' -> 0 ->> 0)::int = :cmd
  and length(g -> 'commanders' -> 0 ->> 2) > 0) from g;
select chk('jobs are the cards'' jobs only',
  not exists (
    select 1 from g, jsonb_array_elements(g -> 'jobs') j
    where not exists (select 1 from jsonb_array_elements(g -> 'cards') c, jsonb_array_elements(c -> 6) o where o = j -> 0))) from g;
select chk('each job''s play is at the mana values of the cards doing it',
  not exists (
    select 1 from g, jsonb_array_elements(g -> 'jobs') j, jsonb_array_elements(j -> 2) p
    where not exists (
      select 1 from jsonb_array_elements(g -> 'cards') c, jsonb_array_elements(c -> 6) o
      where o = j -> 0 and (c ->> 1)::numeric = (p ->> 0)::numeric))) from g;
select chk('the set''s tag counts are for the tags the cards hold, and each card has a count per similar key',
  g -> 'set' is not null and jsonb_array_length(g -> 'set' -> 'similar') > 0
  and not exists (
    select 1 from jsonb_array_elements(g -> 'set' -> 'tags') x
    where not exists (select 1 from jsonb_array_elements(g -> 'cards') c, jsonb_array_elements(c -> 9) o where o = x -> 0))
  and not exists (
    select 1 from jsonb_array_elements(g -> 'cards') c
    where jsonb_array_length(c -> 12) <> jsonb_array_length(g -> 'set' -> 'similar'))) from g;
select chk('the grade part is serving_grade_inputs over the same cards',
  (select jsonb_agg(c order by (c ->> 0)::int) from jsonb_array_elements(g -> 'cards') c)
    = (select jsonb_agg(c order by (c ->> 0)::int) from jsonb_array_elements(x -> 'cards') c)
  and (select jsonb_agg(j order by (j ->> 0)::int) from jsonb_array_elements(g -> 'jobs') j)
    = (select jsonb_agg(j order by (j ->> 0)::int) from jsonb_array_elements(x -> 'jobs') j)
  and (g - 'cards' - 'jobs') = (x - 'cards' - 'jobs'))
from g, lateral (select public.serving_grade_inputs(array[:cmd], array(select id from asked)) as x) s;
select chk('the grade reads the precompute''s state', g -> 'state' ? 'stamp' and g -> 'state' ? 'minDecks') from g;

select public.serving_grade_inputs(array[:lone], array(select id from asked limit 20)) as lone_grade \gset
create temp table l as select :'lone_grade'::jsonb as l;
select chk('a commander with no set reads no profile and no similar commanders',
  l -> 'set' = 'null'::jsonb and not exists (select 1 from jsonb_array_elements(l -> 'cards') c where jsonb_array_length(c -> 12) > 0)
  and jsonb_array_length(l -> 'cards') = 20) from l;
select chk('no commander and no cards read empty',
  public.serving_grade_inputs('{}', '{}') -> 'cards' = '[]'::jsonb and public.serving_grade_inputs(null, null) -> 'set' = 'null'::jsonb);
select chk('more than two commander ids read two at most',
  jsonb_array_length(public.serving_grade_inputs((select array_agg(id) from (select id from public.cards order by id limit 30) c), '{}') -> 'commanders') <= 2);
select chk('the card cap covers both pools, the deck and the combos'' missing pieces',
  jsonb_array_length(public.serving_grade_inputs(array[:cmd], (select array_agg(id) from (select id from public.cards where deleted_at is null order by id limit 1600) c)) -> 'cards') = 1600);

select chk('the globals carry the state, the creature types and every functional tag''s stats',
  v -> 'state' = (select version from public.precompute_state where part = 'grade')
  and jsonb_array_length(v -> 'globals' -> 'creatureTypes') > 0
  and jsonb_array_length(v -> 'tags') = (select count(*) from public.tags where grade_idf is not null))
from (select public.serving_grade_globals() as v) s;
select chk('every functional tag has an ordinal, each its own',
  not exists (select 1 from public.functional_tags f join public.tags t on t.id = f.tag_id where t.grade_ordinal is null)
  and (select count(*) from public.tags where grade_ordinal is not null) = (select count(distinct grade_ordinal) from public.tags));
select chk('a job row''s play has an entry at each mana value up to the highest',
  not exists (select 1 from public.job_stats where cardinality(play_by_mv) = 0));

set local role anon;
select chk('anon reads the grade inputs and the globals',
  public.serving_grade_inputs(array[:cmd], array[:kept]) is not null and public.serving_grade_globals() is not null);
select chk('anon builds with the grade', public.serving_build_pool(array[:cmd], '{}', array[:cmd], true, array['Plains'], null, 400, true) ? 'grade');

reset role;
select name, case when ok then 'PASS' else 'FAIL' end as result, detail from t order by ctid;
select count(*) filter (where not ok) as failures, count(*) as total from t;
rollback;
