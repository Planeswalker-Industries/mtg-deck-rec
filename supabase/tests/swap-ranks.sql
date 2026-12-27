-- Checks serving_swap_ranks and serving_swap_matches (20261227000200) against serving_swap_candidates, whose rows they
-- read in two halves and for several cards at once: each card's candidates, order, rung, numbers and card facts from the
-- first, each pair's matches and their tags from the second, on every rung, with and without a collection. Reads the real
-- catalog, so it needs a synced database. Rolls back.
--
-- Against a database that doesn't have the migration yet, run both in one transaction that rolls back:
--   (echo "begin; set local lock_timeout = '2s';"; cat supabase/migrations/20261227000200_serving_swap_ranks.sql \
--     supabase/tests/swap-ranks.sql) | docker exec -i supabase_db_mtg_deck_rec psql -X -U postgres -d postgres -v ON_ERROR_STOP=1 -q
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

create or replace function pg_temp.check_both(
  p_name text, p_commanders integer[], p_exclude integer[], p_game_changers boolean, p_owned integer[], p_limit integer, p_rungs integer
)
returns void
language plpgsql as $$
declare
  -- As many pairs as serving_swap_matches reads at once.
  c_pairs constant integer := 1000;
  v jsonb := public.serving_swap_ranks(array(select id from targets), p_commanders, p_exclude, p_game_changers, p_owned, p_limit);
  m jsonb;
  v_missing bigint;
  v_extra bigint;
  v_rows bigint;
  v_rungs bigint;
begin
  set local client_min_messages = warning;
  drop table if exists ranks, apart, one_by_one, facts, found_matches, found_tags;
  create temp table one_by_one as
    select t.id as target, c.*, row_number() over (partition by t.id order by c.ord) as place
    from targets t
    cross join lateral public.serving_swap_candidates(t.id, p_commanders, p_exclude, p_game_changers, p_owned, p_limit)
      with ordinality as c (tag_similarity, staple_score, is_functional_twin, matches, match_tags, card, rung, ord);
  create temp table facts as
    select (f.card ->> 'card_id')::integer as id, f.card
    from (
      select jsonb_object_agg(k.name, e.card -> (k.n - 1)::integer) as card
      from jsonb_array_elements(v -> 'cards') with ordinality e (card, at)
      cross join lateral jsonb_array_elements_text(v -> 'columns') with ordinality k (name, n)
      group by e.at
    ) f;

  create temp table apart as
    select o.target, o.place, (o.card).card_id as card_id, to_jsonb(o.tag_similarity) as similarity, to_jsonb(o.staple_score) as staple,
           o.is_functional_twin as twin, o.rung::integer as rung,
           (select jsonb_object_agg(k, to_jsonb(o.card) -> k) from jsonb_array_elements_text(v -> 'columns') k) as card
    from one_by_one o;
  create temp table ranks as
    select p.key::integer as target, r.n as place, (r.v ->> 0)::integer as card_id, r.v -> 1 as similarity, r.v -> 2 as staple,
           (r.v ->> 3)::boolean as twin, (r.v ->> 4)::integer as rung, f.card
    from jsonb_each(v -> 'pools') p
    cross join lateral jsonb_array_elements(p.value) with ordinality r (v, n)
    left join facts f on f.id = (r.v ->> 0)::integer;
  select count(*), count(distinct rung) into v_rows, v_rungs from apart;
  select count(*) into v_missing from (select * from apart except all select * from ranks) d;
  select count(*) into v_extra from (select * from ranks except all select * from apart) d;
  insert into t values (
    p_name || ': ranks', v_missing = 0 and v_extra = 0 and v_rows > 0 and v_rungs >= p_rungs,
    format('%s missing, %s extra of %s rows on %s rungs', v_missing, v_extra, v_rows, v_rungs)
  );
  insert into t
  select p_name || ': every target''s own facts', count(*) = 0, format('%s without', count(*))
  from targets where id not in (select id from facts);

  create temp table found_matches (target integer, card_id integer, rung integer, matches jsonb);
  create temp table found_tags (id uuid, slug text, label text);
  for batch in 0 .. (v_rows - 1) / c_pairs loop
    select public.serving_swap_matches(array_agg(b.target), array_agg(b.card_id), array_agg(b.rung::smallint)) into m
    from (select target, card_id, rung from ranks order by target, place offset batch * c_pairs limit c_pairs) b;
    insert into found_matches select (e ->> 0)::integer, (e ->> 1)::integer, (e ->> 2)::integer, e -> 3 from jsonb_array_elements(m -> 'matches') e;
    insert into found_tags select (e ->> 'id')::uuid, e ->> 'slug', e ->> 'label' from jsonb_array_elements(m -> 'tags') e;
  end loop;
  select count(*) filter (where coalesce(f.matches, '[]') <> o.matches) into v_missing
  from (
    select o.target, (o.card).card_id as card_id, o.rung::integer as rung,
           (select coalesce(jsonb_agg(jsonb_build_array(x.m ->> 'targetTagId', x.m ->> 'candidateTagId', x.m ->> 'viaTagId', x.m -> 'distance') order by x.n), '[]')
              from jsonb_array_elements(o.matches) with ordinality x (m, n)) as matches
    from one_by_one o
  ) o
  left join found_matches f using (target, card_id, rung);
  select count(*) into v_extra
  from (
    select distinct (e ->> 'id')::uuid as id, e ->> 'slug' as slug, e ->> 'label' as label
    from one_by_one o cross join lateral jsonb_array_elements(o.match_tags) e
    except select id, slug, label from found_tags
  ) d;
  insert into t values (
    p_name || ': matches', v_missing = 0 and v_extra = 0 and exists (select 1 from found_matches),
    format('%s of %s pairs differ, %s tags missing', v_missing, v_rows, v_extra)
  );
end;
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
select pg_temp.check_both('everyone''s pool', array[:solo], '{}', false, null, 220, 1);
select pg_temp.check_both('two commanders and game changers', array[:solo, :pair_a], '{}', true, null, 220, 1);
select pg_temp.check_both('a collection, without the deck''s cards', array[:solo], :'deck'::integer[], false, :'owned'::integer[], 120, 1);
-- Every card falls short on rung 1, so all of them read the roles and the slot.
update public.app_config set value = jsonb_set(value, '{swap,ladderMinSuggestions}', '100000') where key = 'scoring';
select pg_temp.check_both('every rung', array[:solo], '{}', false, null, 60, 3);
select pg_temp.check_both('every rung of a collection', array[:solo], :'deck'::integer[], false, :'owned'::integer[], 60, 3);
\o

insert into t
select 'an empty ask and an unknown card answer empty',
       (public.serving_swap_ranks('{}', array[:solo], '{}', false) - 'columns') = '{"pools": {}, "cards": []}'::jsonb
       and (public.serving_swap_ranks(array[-1], array[:solo], '{}', false) - 'columns') = '{"pools": {}, "cards": []}'::jsonb
       and public.serving_swap_matches('{}', '{}', '{}') = '{"matches": [], "tags": []}'::jsonb
       and public.serving_swap_matches(array[-1], array[-1], array[1::smallint]) = '{"matches": [], "tags": []}'::jsonb, '';

insert into t
select 'every API role may run ' || f.name || ', and nobody by default',
       (select bool_and(has_function_privilege(r, f.name, 'execute')) from unnest(array['anon', 'authenticated', 'service_role']) r)
       and not exists (select 1 from pg_proc p, aclexplode(p.proacl) a where p.oid = f.name::regprocedure and a.grantee = 0), ''
from (values
  ('public.serving_swap_ranks(integer[], integer[], integer[], boolean, integer[], integer)'),
  ('public.serving_swap_matches(integer[], integer[], smallint[])')
) f (name);

select name, case when ok then 'PASS' else 'FAIL' end as result, detail from t order by ctid;
select count(*) filter (where not ok) as failures, count(*) as total from t;

rollback;
