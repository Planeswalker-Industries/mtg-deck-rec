-- TopDeck in the worker's schedule (20261203000300_topdeck_worker_duty.sql): an admin can ask for a `topdeck` run, a
-- player who is not an admin can't, an unknown duty is still refused, an ask while TopDeck is switched off is refused, and the schedule read returns the
-- `topdeck_entries` job, the interval and whether TopDeck is switched off. Runs in a transaction and rolls back.
\set ON_ERROR_STOP on
begin;

create temp table t (name text, ok boolean, detail text);
grant all on t to authenticated, anon, service_role;
create or replace function chk(p_name text, p_ok boolean, p_detail text default '') returns void
language sql as $$ insert into t values (p_name, coalesce(p_ok, false), p_detail); $$;

insert into auth.users (id, instance_id, aud, role, email, encrypted_password, created_at, updated_at)
values
  ('aaaaaaaa-0000-4000-8000-0000000000f2', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'td-admin@test.invalid', '', now(), now()),
  ('bbbbbbbb-0000-4000-8000-0000000000f2', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'td-player@test.invalid', '', now(), now());
insert into public.platform_admins (user_id, note) values ('aaaaaaaa-0000-4000-8000-0000000000f2', 'test admin');
-- Start from no waiting asks, and TopDeck switched on.
update public.worker_requests set picked_at = now() where picked_at is null;
update public.app_config set value = value - 'disabledReason' where key = 'topdeck';

select chk('the worker config carries the weekly interval',
  (select (value->>'topdeckEveryDays')::integer from public.app_config where key = 'worker') = 7);

-- === a signed-in player who is not an admin ===
set local role authenticated;
set local request.jwt.claims = '{"sub":"bbbbbbbb-0000-4000-8000-0000000000f2"}';

do $$ begin
  perform public.admin_request_worker_run('topdeck');
  insert into t values ('non-admin cannot ask for a TopDeck sync', false, 'no error raised');
exception when others then
  insert into t values ('non-admin cannot ask for a TopDeck sync', sqlstate = '42501', sqlstate || ' ' || sqlerrm);
end $$;

-- === the admin ===
set local request.jwt.claims = '{"sub":"aaaaaaaa-0000-4000-8000-0000000000f2"}';

select public.admin_request_worker_run('topdeck') as ask \gset

do $$ begin
  perform public.admin_request_worker_run('topdecks');
  insert into t values ('an unknown duty is refused', false, 'no error raised');
exception when others then
  insert into t values ('an unknown duty is refused', sqlstate = '23514', sqlstate || ' ' || sqlerrm);
end $$;

select public.admin_worker_schedule() as switched_on \gset

reset role;
select chk('an admin can ask for a TopDeck sync',
  (:'ask'::jsonb)->>'duty' = 'topdeck'
  and (select count(*) from public.worker_requests where duty = 'topdeck' and picked_at is null) = 1, :'ask');
select chk('the ask writes one audit row',
  (select count(*) from public.audit_log
    where actor = 'aaaaaaaa-0000-4000-8000-0000000000f2' and action = 'admin.request_worker_run'
      and payload->>'duty' = 'topdeck') = 1);
select chk('the schedule returns the topdeck_entries job',
  (:'switched_on'::jsonb)->'jobs' ? 'topdeck_entries'
  and (:'switched_on'::jsonb)->'jobs' ? 'edhrec_pages', :'switched_on');
select chk('the schedule says TopDeck is on while no disabledReason is set',
  (:'switched_on'::jsonb)->'topdeck'->>'disabled' = 'false', :'switched_on');
select chk('the schedule lists the waiting ask',
  (:'switched_on'::jsonb)->'waiting' @> '[{"duty": "topdeck"}]'::jsonb, :'switched_on');

-- === TopDeck switched off by a block ===
update public.app_config set value = value || '{"disabledReason": "403 from the API"}'::jsonb where key = 'topdeck';

set local role authenticated;
set local request.jwt.claims = '{"sub":"aaaaaaaa-0000-4000-8000-0000000000f2"}';
select public.admin_worker_schedule() as switched_off \gset

reset role;
select chk('the schedule says TopDeck is off while disabledReason is set',
  (:'switched_off'::jsonb)->'topdeck'->>'disabled' = 'true', :'switched_off');

update public.worker_requests set picked_at = now() where duty = 'topdeck' and picked_at is null;
set local role authenticated;
set local request.jwt.claims = '{"sub":"aaaaaaaa-0000-4000-8000-0000000000f2"}';
do $$ begin
  perform public.admin_request_worker_run('topdeck');
  insert into t values ('a TopDeck sync is refused while TopDeck is switched off', false, 'no error raised');
exception when others then
  insert into t values ('a TopDeck sync is refused while TopDeck is switched off', sqlstate = '23514', sqlstate || ' ' || sqlerrm);
end $$;
reset role;

select name, case when ok then 'PASS' else 'FAIL' end as result, detail from t order by ctid;
select count(*) filter (where not ok) as failures, count(*) as total from t;

rollback;
