-- Weekly deck builders (20261224000250_weekly_builders.sql): only an admin reads them, the window is clamped, and a
-- returning builder is one who worked on a deck on an earlier day. Runs in a transaction and rolls back.
\set ON_ERROR_STOP on
begin;

create temp table t (name text, ok boolean, detail text);
grant all on t to authenticated, anon, service_role;
create or replace function chk(p_name text, p_ok boolean, p_detail text default '') returns void
language sql as $$ insert into t values (p_name, coalesce(p_ok, false), p_detail); $$;

select chk('the read is for signed-in callers, who must be admins',
  has_function_privilege('authenticated', 'public.admin_weekly_builders(integer)', 'execute')
  and not has_function_privilege('anon', 'public.admin_weekly_builders(integer)', 'execute'));

insert into auth.users (id, instance_id, aud, role, email, encrypted_password, created_at, updated_at)
select ('aaaaaaaa-0000-4000-8000-0000000000d' || n)::uuid, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
       'weekly-' || n || '@test.invalid', '', now() - interval '60 days', now()
from generate_series(1, 5) n;
insert into public.platform_admins (user_id, note) values ('aaaaaaaa-0000-4000-8000-0000000000d1', 'test admin');

set local role authenticated;
set local request.jwt.claims = '{"sub":"aaaaaaaa-0000-4000-8000-0000000000d2"}';
do $$ begin
  perform public.admin_weekly_builders();
  insert into t values ('non-admin cannot read the counts', false, 'no error raised');
exception when others then
  insert into t values ('non-admin cannot read the counts', sqlstate = '42501', sqlstate || ' ' || sqlerrm);
end $$;
set local request.jwt.claims = '{"sub":"aaaaaaaa-0000-4000-8000-0000000000d1"}';
select public.admin_weekly_builders(4) as before \gset
reset role;

-- Noon on the Monday four, three and two weeks back, so no case depends on the day the test runs.
create temp table mondays as
select n, (date_trunc('week', now() at time zone 'utc') - make_interval(weeks => n) + interval '12 hours') at time zone 'utc' as at
from generate_series(1, 4) n;
create function pg_temp.saved(p_user int, p_at timestamptz) returns void language sql as $$
  insert into public.decks (user_id, name, created_at, updated_at)
  values (('aaaaaaaa-0000-4000-8000-0000000000d' || p_user)::uuid, 'weekly test', p_at, p_at) $$;
create function pg_temp.chose(p_user int, p_at timestamptz, p_kind text) returns void language sql as $$
  insert into public.rec_events (voter_key, user_id, batch_id, kind, mode, card_ids, position, collection, created_at)
  values ('weekly-test-' || p_user, ('aaaaaaaa-0000-4000-8000-0000000000d' || p_user)::uuid, gen_random_uuid(), p_kind, 'add', array[1], 0, 'none', p_at) $$;

-- 2: a deck three weeks back, a card two weeks back: new, then returning.
select pg_temp.saved(2, at) from mondays where n = 3;
select pg_temp.chose(2, at, 'accepted') from mondays where n = 2;
-- 3: twice on one day two weeks back: a builder, not returning.
select pg_temp.saved(3, at), pg_temp.chose(3, at + interval '1 hour', 'accepted') from mondays where n = 2;
-- 4: two days of one week, three weeks back: returning in it. Then only a card passed on, which is not deck work.
select pg_temp.saved(4, at), pg_temp.chose(4, at + interval '1 day', 'accepted') from mondays where n = 3;
select pg_temp.chose(4, at, 'declined') from mondays where n = 2;
-- 5: first deck before the window, another last week: returning.
select pg_temp.saved(5, at) from mondays where n in (1, 4);
-- 1, an admin: never counted.
select pg_temp.saved(1, at) from mondays where n in (1, 2, 3);

set local role authenticated;
set local request.jwt.claims = '{"sub":"aaaaaaaa-0000-4000-8000-0000000000d1"}';
select public.admin_weekly_builders(4) as after \gset
select public.admin_weekly_builders(1000) as longest \gset
select public.admin_weekly_builders(0) as shortest \gset
reset role;

select chk('the window is clamped to 1 to 52 weeks, oldest first, this week last',
  jsonb_array_length(:'longest'::jsonb) = 52 and jsonb_array_length(:'shortest'::jsonb) = 1 and jsonb_array_length(:'after'::jsonb) = 4
  and (:'after'::jsonb)->3->>'week' = date_trunc('week', now() at time zone 'utc')::date::text
  and (:'after'::jsonb)->0->>'week' < (:'after'::jsonb)->1->>'week');

with diff as (
  select n, (a->>'builders')::int - (b->>'builders')::int as builders, (a->>'returning')::int - (b->>'returning')::int as came_back
  from jsonb_array_elements(:'after'::jsonb) with ordinality as x(a, n)
  join jsonb_array_elements(:'before'::jsonb) with ordinality as y(b, n) using (n)
),
expected (n, label, builders, came_back) as (
  values (1, 'three weeks back', 2, 1), (2, 'two weeks back', 2, 1), (3, 'last week', 1, 1), (4, 'this week', 0, 0)
)
select chk(e.label || ': ' || e.came_back || ' of ' || e.builders || ' returning',
  d.builders = e.builders and d.came_back = e.came_back, d.came_back || ' of ' || d.builders)
from expected e join diff d using (n) order by e.n;

select name, case when ok then 'PASS' else 'FAIL' end as result, detail from t order by ctid;
select count(*) filter (where not ok) as failures, count(*) as total from t;

rollback;
