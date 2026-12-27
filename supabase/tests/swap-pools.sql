-- Checks serving_swap_pools (20261227000100) against serving_swap_candidates, which it reads for several cards at once:
-- each card's rows, order, matches, tags and card rows are the same, on every rung, with and without a collection. Reads the
-- real catalog, so it needs a synced database. Rolls back.
--
-- Against a database that doesn't have the migration yet, run both in one transaction that rolls back:
--   (echo "begin; set local lock_timeout = '2s';"; cat supabase/migrations/20261227000100_serving_swap_pools.sql \
--     supabase/tests/swap-pools.sql) | docker exec -i supabase_db_mtg_deck_rec psql -X -U postgres -d postgres -v ON_ERROR_STOP=1 -q
\set ON_ERROR_STOP on
begin;

create temp table t (name text, ok boolean, detail text);

create temp table targets as
  select id from (
    select id from public.cards
    where deleted_at is null and legal_commander = 'legal' and not is_basic_land and id in (select card_id from public.card_substitutes)
    order by md5(id::text) limit 14
  ) c
  union
  select id from (
    select id from public.cards where deleted_at is null and type_line like '%Land%' and not is_basic_land order by md5(id::text) limit 3
  ) l;

create or replace function pg_temp.differences(p_commanders integer[], p_exclude integer[], p_game_changers boolean, p_owned integer[], p_limit integer)
returns table (missing bigint, extra bigint, compared bigint, rungs bigint)
language plpgsql as $$
declare
  v jsonb := public.serving_swap_pools(array(select id from targets), p_commanders, p_exclude, p_game_changers, p_owned, p_limit);
begin
  drop table if exists together, apart, one_by_one;
  create temp table one_by_one as
    select t.id as target, c.*, row_number() over (partition by t.id order by c.ord) as place
    from targets t
    cross join lateral public.serving_swap_candidates(t.id, p_commanders, p_exclude, p_game_changers, p_owned, p_limit)
      with ordinality as c (tag_similarity, staple_score, is_functional_twin, matches, match_tags, card, rung, ord);
  create temp table apart as
    select o.target, o.place, (o.card).card_id as card_id, to_jsonb(o.tag_similarity) as similarity, to_jsonb(o.staple_score) as staple,
           o.is_functional_twin as twin, o.rung::integer as rung, to_jsonb(o.card) as card,
           (select coalesce(jsonb_agg(jsonb_build_array(m ->> 'targetTagId', m ->> 'candidateTagId', m ->> 'viaTagId', m -> 'distance') order by n), '[]')
              from jsonb_array_elements(o.matches) with ordinality x (m, n)) as matches
    from one_by_one o;
  create temp table together as
    select p.key::integer as target, r.n as place, (r.v ->> 0)::integer as card_id, r.v -> 1 as similarity, r.v -> 2 as staple,
           (r.v ->> 3)::boolean as twin, (r.v ->> 5)::integer as rung, c.card, r.v -> 4 as matches
    from jsonb_each(v -> 'pools') p
    cross join lateral jsonb_array_elements(p.value) with ordinality r (v, n)
    left join (select (e ->> 'card_id')::integer as id, e as card from jsonb_array_elements(v -> 'cards') e) c on c.id = (r.v ->> 0)::integer;
  return query select
    (select count(*) from (select * from apart except all select * from together) d),
    (select count(*) from (select * from together except all select * from apart) d),
    (select count(*) from apart),
    (select count(distinct a.rung) from apart a);
end;
$$;

create or replace function pg_temp.same(p_name text, p_commanders integer[], p_exclude integer[], p_game_changers boolean, p_owned integer[], p_limit integer, p_rungs integer)
returns void
language sql as $$
  insert into t
  select p_name, d.missing = 0 and d.extra = 0 and d.compared > 0 and d.rungs >= p_rungs,
         format('%s missing, %s extra of %s rows on %s rungs', d.missing, d.extra, d.compared, d.rungs)
  from pg_temp.differences(p_commanders, p_exclude, p_game_changers, p_owned, p_limit) d;
$$;

select id as pair_a from public.cards where can_be_commander and legal_commander = 'legal' and partner_kind is not null and deleted_at is null
  order by md5(id::text) limit 1 \gset
select id as solo from public.cards where can_be_commander and legal_commander = 'legal' and deleted_at is null and color_identity in (7, 14, 28, 31)
  order by md5(id::text) limit 1 \gset
select array_agg(id) as owned from (
  select id from public.cards where legal_commander = 'legal' and deleted_at is null order by md5('owned' || id) limit 4000
) o \gset
select array_agg(id) as deck from (
  select substitute_id as id from public.card_substitutes where card_id in (select id from targets) order by md5(substitute_id::text) limit 99
) d \gset

\o /dev/null
select pg_temp.same('everyone''s pool', array[:solo], '{}', false, null, 220, 1);
select pg_temp.same('two commanders and game changers', array[:solo, :pair_a], '{}', true, null, 220, 1);
select pg_temp.same('a collection, without the deck''s cards', array[:solo], :'deck'::integer[], false, :'owned'::integer[], 120, 1);
-- Every card falls short on rung 1, so all of them read the roles and the slot.
update public.app_config set value = jsonb_set(value, '{swap,ladderMinSuggestions}', '100000') where key = 'scoring';
select pg_temp.same('every rung', array[:solo], '{}', false, null, 60, 3);
select pg_temp.same('every rung of a collection', array[:solo], :'deck'::integer[], false, :'owned'::integer[], 60, 3);
\o

insert into t
select 'the tags every match names come with it',
       not exists (
         select 1
         from jsonb_each(v -> 'pools') p, jsonb_array_elements(p.value) r, jsonb_array_elements(r -> 4) m, jsonb_array_elements_text(jsonb_path_query_array(m, '$[0 to 2]')) tag
         where tag is not null and tag not in (select e ->> 'id' from jsonb_array_elements(v -> 'tags') e)
       ), ''
from (select public.serving_swap_pools(array(select id from targets), array[:solo], '{}', false, null, 60) as v) x;

insert into t
select 'an empty ask and an unknown card answer empty',
       public.serving_swap_pools('{}', array[:solo], '{}', false) = '{"pools": {}, "cards": [], "tags": []}'::jsonb
       and public.serving_swap_pools(array[-1], array[:solo], '{}', false) = '{"pools": {}, "cards": [], "tags": []}'::jsonb, '';

insert into t
select 'every API role may run it, and nobody by default',
       bool_and(has_function_privilege(r, 'public.serving_swap_pools(integer[], integer[], integer[], boolean, integer[], integer)', 'execute'))
       and not exists (
         select 1 from pg_proc p, aclexplode(p.proacl) a
         where p.oid = 'public.serving_swap_pools(integer[], integer[], integer[], boolean, integer[], integer)'::regprocedure and a.grantee = 0
       ), ''
from unnest(array['anon', 'authenticated', 'service_role']) r;

select name, case when ok then 'PASS' else 'FAIL' end as result, detail from t order by ctid;
select count(*) filter (where not ok) as failures, count(*) as total from t;

rollback;
