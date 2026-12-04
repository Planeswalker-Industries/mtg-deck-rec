-- The admin dashboard's reads and writes added on 2026-12-04: each refuses a signed-in player who is not an admin, and
-- answers the admin with what the screens show. Runs in a transaction and rolls back, so it leaves nothing behind.
\set ON_ERROR_STOP on
begin;

create temp table t (name text, ok boolean, detail text);
grant all on t to authenticated, anon;
create or replace function chk(p_name text, p_ok boolean, p_detail text default '') returns void
language sql as $$ insert into t values (p_name, coalesce(p_ok, false), p_detail); $$;

-- Runs a statement as the non-admin and records whether it was refused with insufficient_privilege.
create or replace function refused(p_name text, p_sql text) returns void
language plpgsql as $$
begin
  execute p_sql;
  insert into t values (p_name, false, 'no error raised');
exception when others then
  insert into t values (p_name, sqlstate = '42501', sqlstate || ' ' || sqlerrm);
end $$;

insert into auth.users (id, instance_id, aud, role, email, encrypted_password, created_at, updated_at)
values
  ('aaaaaaaa-0000-4000-8000-0000000000d1', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'dash-admin@test.invalid', '', now(), now()),
  ('bbbbbbbb-0000-4000-8000-0000000000d1', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'dash-player@test.invalid', '', now(), now());
insert into public.platform_admins (user_id, note) values ('aaaaaaaa-0000-4000-8000-0000000000d1', 'test admin');

-- === Latest sync run of each job ===
insert into public.sync_runs (job, status, worker_id, started_at, heartbeat_at, finished_at)
values
  ('oracle_tags', 'succeeded', 'test', now() - interval '2 days', now() - interval '2 days', now() - interval '2 days'),
  ('oracle_tags', 'failed', 'test', now() - interval '1 hour', now() - interval '1 hour', now() - interval '1 hour'),
  ('scryfall_catalog', 'succeeded', 'test', now() - interval '3 hours', now() - interval '3 hours', now() - interval '3 hours');

set local role authenticated;
set local request.jwt.claims = '{"sub":"bbbbbbbb-0000-4000-8000-0000000000d1"}';
select refused('non-admin cannot read the latest runs', 'select * from public.admin_latest_sync_runs()');

set local request.jwt.claims = '{"sub":"aaaaaaaa-0000-4000-8000-0000000000d1"}';
select chk('one row per job that has run',
  (select count(*) = count(distinct job) from public.admin_latest_sync_runs()));
select chk('the newest run of a job wins',
  (select status = 'failed' from public.admin_latest_sync_runs() where job = 'oracle_tags'));
select chk('every job with a run is there',
  (select count(*) >= 2 from public.admin_latest_sync_runs() where job in ('oracle_tags', 'scryfall_catalog')));

reset role;

select name, case when ok then 'PASS' else 'FAIL' end as result, detail from t order by ctid;
select count(*) filter (where not ok) as failures, count(*) as total from t;

rollback;
