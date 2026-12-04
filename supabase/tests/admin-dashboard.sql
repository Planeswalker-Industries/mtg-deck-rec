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

-- === Users list: counts on the page, and sorts by them ===
insert into public.decks (id, user_id, name, is_public, card_count)
values
  ('dddddddd-0000-4000-8000-0000000000d1', 'bbbbbbbb-0000-4000-8000-0000000000d1', 'Deck one', false, 1),
  ('dddddddd-0000-4000-8000-0000000000d2', 'bbbbbbbb-0000-4000-8000-0000000000d1', 'Deck two', false, 1);

set local role authenticated;
set local request.jwt.claims = '{"sub":"aaaaaaaa-0000-4000-8000-0000000000d1"}';
select chk('a page counts its own rows'' decks',
  (select deck_count = 2 from public.admin_list_users(p_search => 'dash-player@test.invalid')));
select chk('sorting by decks puts the player with the most first',
  (select bool_and(deck_count >= coalesce(prev, deck_count)) from (
     select deck_count, lag(deck_count) over (order by ord desc) as prev
     from public.admin_list_users(p_sort => 'deck_count', p_ascending => false, p_limit => 200) with ordinality as x(id, email, display_name, is_admin, admin_note, admin_since, created_at, last_sign_in_at, email_confirmed_at, banned_until, deck_count, collection_count, journey_count, total_count, ord)
   ) s));
select chk('the total counts every match, not the page',
  (select bool_and(total_count >= 2) from public.admin_list_users(p_search => 'dash-', p_limit => 1))
  and (select count(*) = 1 from public.admin_list_users(p_search => 'dash-', p_limit => 1)));
select chk('paging by email returns the next row, not the same one',
  (select email from public.admin_list_users(p_search => 'dash-', p_sort => 'email', p_ascending => true, p_limit => 1))
  <> (select email from public.admin_list_users(p_search => 'dash-', p_sort => 'email', p_ascending => true, p_offset => 1, p_limit => 1)));

reset role;

-- === Alerts: each thing alerts once, the digest once a day, and no API role reaches them ===
update public.app_config set value = value || '{"enabled": true, "digestHourUtc": 0}'::jsonb where key = 'admin_alerts';
delete from public.admin_alerts_sent;
insert into public.sync_runs (job, status, worker_id, started_at, heartbeat_at, finished_at, error)
values ('precompute_roles', 'failed', 'test', now() - interval '5 minutes', now() - interval '5 minutes', now(), 'boom');
insert into public.sync_runs (job, status, worker_id, started_at, heartbeat_at)
values ('precompute_combos', 'running', 'test', now() - interval '3 hours', now() - interval '2 hours');
insert into public.feedback_reports (user_id, message, page_path) values ('bbbbbbbb-0000-4000-8000-0000000000d1', 'help', '/decks');

create temp table first_alerts as select * from public.admin_alerts_collect();
select chk('a failed run alerts', exists (select 1 from first_alerts where kind = 'sync_run' and detail->>'error' = 'boom'));
select chk('a run with no heartbeat alerts as stuck', exists (select 1 from first_alerts where kind = 'sync_stuck'));
select chk('a new report alerts, without its sender',
  exists (select 1 from first_alerts where kind = 'feedback_report' and detail->>'message' = 'help' and not (detail ? 'userId')));
select chk('a second collection alerts nothing again', (select count(*) = 0 from public.admin_alerts_collect()));
select chk('the digest is claimed once a day', public.admin_alerts_claim_digest() and not public.admin_alerts_claim_digest());
select chk('the digest counts the open report', ((public.admin_alerts_digest())->>'openReports')::int >= 1);
update public.app_config set value = value || '{"enabled": false}'::jsonb where key = 'admin_alerts';
insert into public.feedback_reports (user_id, message, page_path) values ('bbbbbbbb-0000-4000-8000-0000000000d1', 'again', '/decks');
select chk('switched off, nothing is collected', (select count(*) = 0 from public.admin_alerts_collect()));

set local role authenticated;
set local request.jwt.claims = '{"sub":"aaaaaaaa-0000-4000-8000-0000000000d1"}';
select refused('even an admin cannot collect alerts through the API', 'select * from public.admin_alerts_collect()');
select refused('nor read the recipients', 'select * from public.admin_alerts_recipients()');
reset role;

select name, case when ok then 'PASS' else 'FAIL' end as result, detail from t order by ctid;
select count(*) filter (where not ok) as failures, count(*) as total from t;

rollback;
