-- Step counts (20261224000200_step_counts.sql): the table holds a day, a step, two flags and a count and nothing else;
-- only the server's service role counts a step; only an admin reads them; the read is clamped to 90 days; and the
-- return figures count the right accounts. Runs in a transaction and rolls back.
\set ON_ERROR_STOP on
begin;

create temp table t (name text, ok boolean, detail text);
grant all on t to authenticated, anon, service_role;
create or replace function chk(p_name text, p_ok boolean, p_detail text default '') returns void
language sql as $$ insert into t values (p_name, coalesce(p_ok, false), p_detail); $$;

-- === what the table may hold ===
select chk('the table has its five columns and no other',
  (select array_agg(column_name::text order by ordinal_position) from information_schema.columns
    where table_schema = 'public' and table_name = 'step_counts')
  = array['day', 'step', 'signed_in', 'from_discovery', 'sessions']);
select chk('the primary key is the first four',
  (select array_agg(a.attname::text order by array_position(i.indkey::smallint[], a.attnum))
     from pg_index i join pg_attribute a on a.attrelid = i.indrelid and a.attnum = any (i.indkey)
    where i.indrelid = 'public.step_counts'::regclass and i.indisprimary)
  = array['day', 'step', 'signed_in', 'from_discovery']);
select chk('row level security is on, with no policy',
  (select relrowsecurity from pg_class where oid = 'public.step_counts'::regclass)
  and not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'step_counts'));
select chk('the API roles have no privilege on the table',
  not has_table_privilege('anon', 'public.step_counts', 'select, insert, update, delete')
  and not has_table_privilege('authenticated', 'public.step_counts', 'select, insert, update, delete'));
select chk('only the service role counts a step',
  has_function_privilege('service_role', 'public.record_step(text, boolean, boolean)', 'execute')
  and not has_function_privilege('anon', 'public.record_step(text, boolean, boolean)', 'execute')
  and not has_function_privilege('authenticated', 'public.record_step(text, boolean, boolean)', 'execute'));
select chk('the read is for signed-in callers, who must be admins',
  has_function_privilege('authenticated', 'public.admin_step_counts(integer)', 'execute')
  and not has_function_privilege('anon', 'public.admin_step_counts(integer)', 'execute'));

insert into auth.users (id, instance_id, aud, role, email, encrypted_password, created_at, updated_at)
values
  ('aaaaaaaa-0000-4000-8000-0000000000c1', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'steps-admin@test.invalid', '', now(), now()),
  ('bbbbbbbb-0000-4000-8000-0000000000c1', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'steps-player@test.invalid', '', now(), now());
insert into public.platform_admins (user_id, note) values ('aaaaaaaa-0000-4000-8000-0000000000c1', 'test admin');
-- The counts below are this test's own.
delete from public.step_counts;

set local role authenticated;
set local request.jwt.claims = '{"sub":"bbbbbbbb-0000-4000-8000-0000000000c1"}';
do $$ begin
  perform public.admin_step_counts();
  insert into t values ('non-admin cannot read the counts', false, 'no error raised');
exception when others then
  insert into t values ('non-admin cannot read the counts', sqlstate = '42501', sqlstate || ' ' || sqlerrm);
end $$;

-- === counting, as the server does ===
set local role service_role;
select from public.record_step('deck_saved', false, true);
select from public.record_step('deck_saved', false, true);
select from public.record_step('deck_saved', true, true);
do $$ begin
  perform public.record_step('deck_deleted', false, false);
  insert into t values ('an unknown step is refused', false, 'no error raised');
exception when others then
  insert into t values ('an unknown step is refused', sqlstate = '23514', sqlstate || ' ' || sqlerrm);
end $$;
do $$ begin
  perform public.record_step('deck_saved', null, false);
  insert into t values ('a missing flag is refused', false, 'no error raised');
exception when others then
  insert into t values ('a missing flag is refused', sqlstate = '23502', sqlstate || ' ' || sqlerrm);
end $$;

reset role;
select chk('two counts of the same day, step and flags share a row',
  (select count(*) from public.step_counts) = 2
  and (select sessions from public.step_counts where not signed_in) = 2
  and (select day from public.step_counts where not signed_in) = (now() at time zone 'utc')::date);

-- === the read ===
set local role authenticated;
set local request.jwt.claims = '{"sub":"aaaaaaaa-0000-4000-8000-0000000000c1"}';
select public.admin_step_counts(30) as before \gset
reset role;

delete from public.step_counts;
insert into public.step_counts (day, step, signed_in, from_discovery, sessions)
select (now() at time zone 'utc')::date - ago, step, signed_in, from_discovery, sessions
from (values
  (20, 'import_succeeded', false, false, 6),
  (20, 'import_succeeded', false, true, 4),
  (1, 'collection_returned', false, false, 3),
  (1, 'import_succeeded', true, false, 5),
  (100, 'import_succeeded', false, false, 7)
) as v(ago, step, signed_in, from_discovery, sessions);

-- Accounts for the signed-in return figures. Days ago: first committed import, first saved deck, last seen.
-- A: imported 40, seen 5. B: imported 10, never back. C: saved 40, seen 30. D: imported 60, saved 20, seen 12.
-- E: imported 3 (too new). F: imported 100 (outside the window). G: an import never committed.
create temp table people (who text primary key, imported int, saved int, seen int);
insert into people values
  ('a1', 40, null, 5), ('b1', 10, null, 10), ('c1', null, 40, 30), ('d1', 60, 20, 12),
  ('e1', 3, null, 1), ('f1', 100, null, 1), ('a9', null, null, 1);
insert into auth.users (id, instance_id, aud, role, email, encrypted_password, created_at, updated_at, last_sign_in_at)
select ('cccccccc-0000-4000-8000-0000000000' || who)::uuid, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
       'steps-' || who || '@test.invalid', '', now() - interval '120 days', now(), now() - make_interval(days => seen)
from people;
insert into public.collection_imports (user_id, source_app, mode, status, committed_at)
select ('cccccccc-0000-4000-8000-0000000000' || who)::uuid, 'text', 'replace', 'committed', now() - make_interval(days => imported)
from people where imported is not null;
-- A later import doesn't move A's first, and an import never committed counts for nothing.
insert into public.collection_imports (user_id, source_app, mode, status, committed_at)
values
  ('cccccccc-0000-4000-8000-0000000000a1', 'text', 'merge', 'committed', now() - interval '6 days'),
  ('cccccccc-0000-4000-8000-0000000000a9', 'text', 'replace', 'open', null);
insert into public.decks (user_id, name, is_public, card_count, created_at, updated_at)
select ('cccccccc-0000-4000-8000-0000000000' || who)::uuid, 'Steps deck', false, 0,
       now() - make_interval(days => saved), now() - make_interval(days => saved)
from people where saved is not null;

set local role authenticated;
set local request.jwt.claims = '{"sub":"aaaaaaaa-0000-4000-8000-0000000000c1"}';
select public.admin_step_counts(30) as after \gset
select public.admin_step_counts(1000) as longest \gset
select public.admin_step_counts(0) as shortest \gset
reset role;
create temp table kept as select * from public.step_counts;
delete from public.step_counts;
set local role authenticated;
select public.admin_step_counts(30) as empty \gset
reset role;
insert into public.step_counts select * from kept;

select chk('since is the first day counted, before the window or not, and null before any',
  (:'after'::jsonb)->>'since' = ((now() at time zone 'utc')::date - 100)::text
  and (:'shortest'::jsonb)->>'since' = (:'after'::jsonb)->>'since'
  and (:'empty'::jsonb)->'since' = 'null', (:'after'::jsonb)->>'since');

select chk('the read is clamped to 1 to 90 days, one date each',
  (:'longest'::jsonb)->>'days' = '90' and jsonb_array_length((:'longest'::jsonb)->'dates') = 90
  and (:'shortest'::jsonb)->>'days' = '1' and jsonb_array_length((:'shortest'::jsonb)->'dates') = 1
  and (:'after'::jsonb)->>'days' = '30' and jsonb_array_length((:'after'::jsonb)->'dates') = 30);
select chk('the rows are the window''s, with their four keys',
  jsonb_array_length((:'after'::jsonb)->'rows') = 4 and jsonb_array_length((:'longest'::jsonb)->'rows') = 4
  and jsonb_array_length((:'shortest'::jsonb)->'rows') = 0
  and (select bool_and(r ?& array['day', 'step', 'signedIn', 'fromDiscovery', 'sessions'])
         from jsonb_array_elements((:'after'::jsonb)->'rows') r), :'after');
select chk('signed out: returns over imports, signed-in sessions and old days left out, whatever the window',
  (:'after'::jsonb)->'returns'->'signedOut' = '{"imported": 10, "returned": 3}'::jsonb
  and (:'shortest'::jsonb)->'returns'->'signedOut' = '{"imported": 10, "returned": 3}'::jsonb,
  (:'after'::jsonb)->'returns'->>'signedOut');

with figures as (
  select (a->>'afterDays')::int as after_days, a->>'group' as kind,
         (a->>'cohort')::int - (b->>'cohort')::int as cohort,
         (a->>'returned')::int - (b->>'returned')::int as returned
  from jsonb_array_elements((:'after'::jsonb)->'returns'->'signedIn') with ordinality as x(a, n)
  join jsonb_array_elements((:'before'::jsonb)->'returns'->'signedIn') with ordinality as y(b, n) using (n)
),
expected (after_days, kind, cohort, returned) as (
  values (7, 'imported', 3, 2), (7, 'saved', 2, 2), (7, 'both', 1, 1),
         (30, 'imported', 2, 2), (30, 'saved', 1, 0), (30, 'both', 0, 0)
)
select chk('signed in ' || e.after_days || ' days, ' || e.kind || ': ' || e.returned || ' of ' || e.cohort,
  f.cohort = e.cohort and f.returned = e.returned, coalesce(f.returned || ' of ' || f.cohort, 'missing'))
from expected e
left join figures f using (after_days, kind)
order by e.after_days, e.kind;

select name, case when ok then 'PASS' else 'FAIL' end as result, detail from t order by ctid;
select count(*) filter (where not ok) as failures, count(*) as total from t;

rollback;
