-- The backup outside Supabase (20261229000300_player_backup.sql): every account deletion is written down for a restore to
-- repeat, and admins hear when no copy was stored or a deletion waits, but only once it is switched on.
-- Runs in a transaction and rolls back.
\set ON_ERROR_STOP on
begin;

create temp table t (name text, ok boolean, detail text);
grant all on t to authenticated, anon;
create or replace function chk(p_name text, p_ok boolean, p_detail text default '') returns void
language sql as $$ insert into t values (p_name, coalesce(p_ok, false), p_detail); $$;

select chk('a new database sends nothing anywhere',
  (select not (value->>'enabled')::boolean and not is_public from public.app_config where key = 'backup'));

insert into auth.users (id, instance_id, aud, role, email, encrypted_password, created_at, updated_at)
select id::uuid, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'pb-' || n || '@test.invalid', '', now(), now()
from unnest(array['dddddddd-0000-4000-8000-000000000001', 'dddddddd-0000-4000-8000-000000000002', 'dddddddd-0000-4000-8000-000000000003'])
  with ordinality as u (id, n);
delete from public.account_deletions;

-- === an account that goes ===
-- The trigger is on the table, so it sees every way there is: the account page, the admin area and the dashboard alike.
delete from auth.users where id in ('dddddddd-0000-4000-8000-000000000002', 'dddddddd-0000-4000-8000-000000000003');
select chk('each account deleted is written down, and waits',
  (select count(*) = 2 and bool_and(stored_at is null) from public.account_deletions
    where user_id in ('dddddddd-0000-4000-8000-000000000002', 'dddddddd-0000-4000-8000-000000000003')));

set local role authenticated;
set local request.jwt.claims = '{"sub":"dddddddd-0000-4000-8000-000000000001"}';
do $$ begin
  perform count(*) from public.account_deletions;
  insert into t values ('a player cannot read who was deleted', false, 'it answered');
exception when insufficient_privilege then
  insert into t values ('a player cannot read who was deleted', true, '');
end $$;
reset role;

-- === what admins hear ===
delete from public.sync_runs where job::text = 'player_backup';
update public.account_deletions set deleted_at = now() - interval '7 hours';
update public.app_config set updated_at = now() - interval '31 hours' where key = 'backup';
select chk('while it is off, nothing is late', not exists (select 1 from public.admin_alerts_collect() where kind = 'backup_late'));

update public.app_config set value = value || '{"enabled": true}' where key = 'backup';
create temp table heard as select * from public.admin_alerts_collect() where kind = 'backup_late';
select chk('no copy for 30 hours and a deletion waiting for six each alert', (select count(*) from heard) = 2,
  (select string_agg(ref || ' ' || title, '; ') from heard));
select chk('once a day each', not exists (select 1 from public.admin_alerts_collect() where kind = 'backup_late'));

delete from public.admin_alerts_sent where kind = 'backup_late';
update public.account_deletions set stored_at = now();
insert into public.sync_runs (job, status, worker_id, started_at, finished_at, metrics)
values ('player_backup', 'failed_sanity', 'test', now() - interval '29 hours', now() - interval '29 hours', '{"bytes": 1}'),
       ('player_backup', 'failed', 'test', now(), now(), null);
select chk('a stored copy counts though it was reported, and a failed run does not',
  not exists (select 1 from public.admin_alerts_collect() where kind = 'backup_late'));
update public.sync_runs set metrics = '{"bytes": 1, "receipt": "taken then"}', finished_at = now() - interval '24 hours'
where job::text = 'player_backup' and status = 'failed_sanity';
select chk('the daily email gets the receipt of a copy stored since the last one', public.admin_alerts_digest()->'backups' = '["taken then"]'::jsonb);
delete from public.sync_runs where job::text = 'player_backup' and status = 'failed_sanity';
select chk('so without it the copy is late again', exists (select 1 from public.admin_alerts_collect() where kind = 'backup_late' and ref like 'copy:%'));

rollback;
