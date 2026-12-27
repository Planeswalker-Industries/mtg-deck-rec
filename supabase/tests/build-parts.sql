-- Checks serving_build_part (20261227000300) against serving_build_pool, which reads the same in one query: the parts put
-- together hold the same pools, pairs, weights, combos, missing pieces, basic lands, land facts and grade inputs, for
-- commanders of one, three and five colours and a pair, with and without a collection. Reads the real catalog, so it
-- needs a synced database. Rolls back.
--
-- Against a database that doesn't have the migration yet, run both in one transaction that rolls back:
--   (echo "begin; set local lock_timeout = '2s';"; cat supabase/migrations/20261227000300_serving_build_parts.sql \
--     supabase/tests/build-parts.sql) | docker exec -i supabase_db_mtg_deck_rec psql -X -U postgres -d postgres -v ON_ERROR_STOP=1 -q
\set ON_ERROR_STOP on
begin;

create temp table t (name text, ok boolean, detail text);

-- A jsonb array in an order of its own: the two reads may list the same rows differently.
create function pg_temp.sorted(p jsonb) returns jsonb
language sql immutable as $$ select coalesce(jsonb_agg(e order by e), '[]') from jsonb_array_elements(p) e $$;

-- Two answers over different cards as one, what both hold once.
create function pg_temp.joined(a jsonb, b jsonb) returns jsonb
language sql immutable as $$
  select coalesce(jsonb_agg(e order by e), '[]') from (select e from jsonb_array_elements(a) e union select e from jsonb_array_elements(b) e) u
$$;

-- The grade's jobs a mana value at a time: each read holds only its own cards' mana values.
create function pg_temp.job_rows(p jsonb) returns jsonb
language sql immutable as $$
  select coalesce(jsonb_agg(jsonb_build_array(j -> 0, j -> 1, v)), '[]') from jsonb_array_elements(p) j left join lateral jsonb_array_elements(j -> 2) v on true
$$;

-- The commander set's part of the grade; one without tags when there is no profile.
create function pg_temp.set_of(p jsonb) returns jsonb
language sql immutable as $$ select case when jsonb_typeof(p -> 'set') = 'object' then p -> 'set' else '{"tags": []}' end $$;

create function pg_temp.check_build(
  p_name text, p_commanders integer[], p_kept integer[], p_game_changers boolean, p_owned integer[], p_limit integer
)
returns void
language plpgsql as $$
declare
  c_basics constant text[] := array['Plains', 'Island', 'Swamp', 'Mountain', 'Forest', 'Wastes'];
  v_exclude integer[] := p_commanders || p_kept;
  w jsonb := public.serving_build_pool(p_commanders, p_kept, v_exclude, p_game_changers, c_basics, p_owned, p_limit, true);
  v_pool jsonb;
  v_ids integer[];
  v_missing integer[];
  v jsonb;
  g jsonb;
  g2 jsonb;
  k text;
begin
  select jsonb_agg(jsonb_build_object('part', 'own') || e) into v_pool
  from jsonb_array_elements(public.serving_build_part('pool', p_commanders, p_exclude => v_exclude, p_allow_game_changers => p_game_changers,
                                                      p_owned => p_owned, p_limit => p_limit) -> 'pool') e;
  if p_owned is not null then
    select coalesce(v_pool, '[]') || jsonb_agg(jsonb_build_object('part', 'open') || e) into v_pool
    from jsonb_array_elements(public.serving_build_part('pool', p_commanders, p_exclude => v_exclude, p_allow_game_changers => p_game_changers,
                                                        p_limit => p_limit) -> 'pool') e;
  end if;
  select array_agg(distinct x) into v_ids
  from (select (e -> 'card' ->> 'card_id')::integer as x from jsonb_array_elements(v_pool) e union select unnest(p_kept)) i;
  v := jsonb_build_object('pool', v_pool)
    || public.serving_build_part('pairs', p_commanders, v_ids)
    || public.serving_build_part('combos', p_commanders, v_ids, v_exclude, p_game_changers)
    || public.serving_build_part('cards', p_commanders, v_ids, p_basic_names => c_basics);

  foreach k in array array['pool', 'own', 'global', 'cards', 'combos', 'missing', 'basics', 'tapped', 'mayTap'] loop
    insert into t values (p_name || ': ' || k, pg_temp.sorted(v -> k) = pg_temp.sorted(w -> k),
                          format('%s rows, %s in the whole', jsonb_array_length(v -> k), jsonb_array_length(w -> k)));
  end loop;

  -- The grade's inputs in two reads, the pools' and the deck's cards then the missing pieces, joined as the app joins them.
  select coalesce(array_agg((e ->> 'card_id')::integer), '{}') into v_missing from jsonb_array_elements(v -> 'missing') e;
  g := public.serving_grade_inputs(p_commanders, v_ids);
  g2 := public.serving_grade_inputs(p_commanders, v_missing);
  insert into t
  select p_name || ': grade ' || x.part, x.ok, ''
  from (values
    ('stamp, identity and commanders', (g - array['cards', 'jobs', 'set']) = (w -> 'grade') - array['cards', 'jobs', 'set']),
    ('cards', pg_temp.joined(g -> 'cards', g2 -> 'cards') = pg_temp.sorted(w -> 'grade' -> 'cards')),
    ('jobs', pg_temp.joined(pg_temp.job_rows(g -> 'jobs'), pg_temp.job_rows(g2 -> 'jobs')) = pg_temp.sorted(pg_temp.job_rows(w -> 'grade' -> 'jobs'))),
    ('set', pg_temp.set_of(g) - 'tags' = pg_temp.set_of(w -> 'grade') - 'tags'),
    ('set tags', pg_temp.joined(pg_temp.set_of(g) -> 'tags', pg_temp.set_of(g2) -> 'tags') = pg_temp.sorted(pg_temp.set_of(w -> 'grade') -> 'tags'))
  ) x (part, ok);
end;
$$;

-- Twelve commanders: three of each width with many decks and few, and three pairs (one no commander key knows).
create temp table asked as
  select row_number() over () as n, * from (
    select ids, name from (
      select array[c.id] as ids, format('%s colours, %s', bit_count(c.color_identity::integer::bit(5)), c.name) as name,
             row_number() over (partition by bit_count(c.color_identity::integer::bit(5)) order by md5(c.id::text)) as place
      from public.cards c
      join public.commander_keys k on k.commander_1 = c.id and k.commander_2 is null
      join public.commander_stats s on s.commander_key_id = k.id and s.deck_count >= 20
      where c.legal_commander = 'legal' and c.deleted_at is null and bit_count(c.color_identity::integer::bit(5)) in (1, 3, 5)
    ) solo where place <= 3
    union all
    select ids, name from (
      select array[k.commander_1, k.commander_2] as ids, 'a pair, ' || k.id as name
      from public.commander_keys k join public.commander_stats s on s.commander_key_id = k.id
      where k.commander_2 is not null order by s.deck_count desc, k.id limit 2
    ) pair
    union all
    select ids, name from (
      select array[a.id, b.id] as ids, 'a pair nobody plays' as name
      from public.cards a join public.cards b on b.id > a.id and b.partner_kind = a.partner_kind
      where a.partner_kind = 'partner' and a.deleted_at is null and b.deleted_at is null
        and a.legal_commander = 'legal' and b.legal_commander = 'legal'
        and not exists (select 1 from public.commander_keys k where k.commander_1 = a.id and k.commander_2 = b.id)
      order by md5(a.id || ':' || b.id) limit 1
    ) unknown
  ) c;
create temp table owned as
  select array_agg(id) as ids from (
    select id from public.cards where legal_commander = 'legal' and deleted_at is null order by md5('owned' || id) limit 4000
  ) o;
create temp table kept as
  select a.n, array(
    select c.id from public.cards c
    where c.legal_commander = 'legal' and c.deleted_at is null and c.id <> all (a.ids)
      and c.color_identity & ~(select bit_or(m.color_identity) from public.cards m where m.id = any (a.ids)) = 0
    order by md5(a.n || ':' || c.id) limit 20
  ) as ids
  from asked a;

insert into t select 'twelve commanders', count(*) = 12, count(*)::text from asked;

\o /dev/null
select pg_temp.check_build(a.name || ', everyone''s pool', a.ids, '{}', a.n % 2 = 0, null, 400) from asked a;
select pg_temp.check_build(a.name || ', a collection and cards to keep', a.ids, k.ids, a.n % 2 = 1, o.ids, 400) from asked a join kept k using (n) cross join owned o;
\o

insert into t
select 'an empty ask answers empty',
       public.serving_build_part('pairs', array[-1]) = '{"own": [], "global": []}'::jsonb
       and public.serving_build_part('combos', array[-1]) = '{"combos": [], "missing": []}'::jsonb
       and public.serving_build_part('cards', array[-1]) = '{"cards": [], "basics": [], "tapped": [], "mayTap": []}'::jsonb, '';

insert into t
select 'every API role may run it, and nobody by default',
       (select bool_and(has_function_privilege(r, f, 'execute')) from unnest(array['anon', 'authenticated', 'service_role']) r)
       and not exists (select 1 from pg_proc p, aclexplode(p.proacl) a where p.oid = f::regprocedure and a.grantee = 0), ''
from (values ('public.serving_build_part(text, integer[], integer[], integer[], boolean, text[], integer[], integer)')) v (f);

select name, detail from t where not ok order by ctid;
select count(*) filter (where not ok) as failures, count(*) as total from t;

rollback;
