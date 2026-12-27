-- crawl.claim_state (20261227000500_crawl_claim_state.sql): free, held or stale by the run's last mark, and the claim,
-- the sweep and the admin's reads agreeing with it. Runs in a transaction and rolls back, so it leaves nothing behind.
\set ON_ERROR_STOP on
begin;

create temp table t (name text, ok boolean, detail text);
grant all on t to authenticated, anon, service_role;
create or replace function chk(p_name text, p_ok boolean, p_detail text default '') returns void
language sql as $$ insert into t values (p_name, coalesce(p_ok, false), p_detail); $$;

insert into auth.users (id, instance_id, aud, role, email, encrypted_password, created_at, updated_at)
values ('eeeeeeee-0000-4000-8000-000000000002', '00000000-0000-0000-0000-000000000000', 'authenticated',
        'authenticated', 'crawl-claim-admin@test.invalid', '', now(), now());
insert into public.platform_admins (user_id, note) values ('eeeeeeee-0000-4000-8000-000000000002', 'crawl claim test');
select set_config('request.jwt.claims', '{"sub":"eeeeeeee-0000-4000-8000-000000000002"}', true);

-- Archidekt's row, scheduled, with every run it has a year old: the run below is its only recent one.
insert into crawl.state (source) values ('archidekt') on conflict do nothing;
insert into public.app_config (key, value) values ('archidekt', '{}') on conflict do nothing;
update public.app_config set value = value - 'staleClaimSeconds' where key = 'archidekt';
update public.app_config set value = value || '{"crawlSources": ["archidekt"], "crawlHourUtc": 0}' where key = 'worker';
update crawl.runs set state = 'failed', finished_at = coalesce(finished_at, now())
 where source = 'archidekt' and state in ('queued', 'running');
update crawl.runs set started_at = started_at - interval '1 year' where source = 'archidekt';
delete from public.audit_log where action = 'admin.source_enable';
insert into crawl.runs (source, state, started_at)
values ('archidekt', 'running', now() - interval '3 days') returning id as run \gset

-- Sets the claim's age and its run's last mark, each null for none.
create function stage(p_run bigint, p_claimed interval, p_marked interval) returns void
language sql as $$
  update crawl.state set running_run_id = p_run, client_id = 'test', claimed_at = now() - p_claimed, disabled = false
   where source = 'archidekt';
  update crawl.runs set state = 'running', finished_at = null, error = null, progress_at = now() - p_marked where id = p_run;
$$;
-- The claim as each reader has it: the function, the overview, the schedule, and whether a missed day is emailed.
create function readers() returns text
language plpgsql as $$
declare
  v_late integer;
begin
  delete from public.admin_alerts_sent where kind = 'crawl_late';
  select count(*) into v_late from public.admin_alerts_collect() a where a.kind = 'crawl_late';
  return format('%s/%s/%s/%s', crawl.claim_state('archidekt'),
    (select o.claim from public.admin_crawl_overview() o where o.source = 'archidekt'),
    case when (public.admin_worker_schedule()->'crawls'->'archidekt'->>'running')::boolean then 'running' else 'not running' end,
    case when v_late > 0 then 'late' else 'not late' end);
end;
$$;

-- === the three states, read alike everywhere ===
select stage(null, null, null);
select chk('no run holds it: free', readers() = 'free/free/not running/late', readers());
select stage(:run, '1 minute', null);
select chk('just claimed, no mark yet: held', readers() = 'held/held/running/not late', readers());
select stage(:run, '9 hours', '9 minutes');
select chk('an old claim whose run marked itself 9 minutes ago: held', readers() = 'held/held/running/not late', readers());
select stage(:run, '9 hours', '10 minutes');
select chk('10 minutes without a mark: stale', readers() = 'stale/stale/not running/late', readers());
select stage(:run, '11 minutes', null);
select chk('claimed 11 minutes ago and never marked: stale', readers() = 'stale/stale/not running/late', readers());
select stage(:run, null, null);
select chk('nothing says when: stale', crawl.claim_state('archidekt') = 'stale');
select chk('a source without a row has no claim', crawl.claim_state('nowhere') is null);

-- === the setting ===
select stage(:run, '9 hours', '9 minutes');
update public.app_config set value = value || '{"staleClaimSeconds": 300}' where key = 'archidekt';
select chk('the source''s setting moves the limit', crawl.claim_state('archidekt') = 'stale');
select stage(:run, '9 hours', '2 minutes');
update public.app_config set value = value || '{"staleClaimSeconds": 30}' where key = 'archidekt';
select chk('a setting under three marks doesn''t make a live run look dead', crawl.claim_state('archidekt') = 'held');
update public.app_config set value = value - 'staleClaimSeconds' where key = 'archidekt';

-- === a mark ===
select stage(:run, '9 hours', '30 minutes');
select public.crawl_run_progress(:run, '{"decks_written": 1}');
select chk('a mark makes a stale claim held again', crawl.claim_state('archidekt') = 'held');

-- === the claim: the seconds it is sent change nothing ===
insert into crawl.runs (source, state) values ('archidekt', 'queued') returning id as second_run \gset
select stage(:run, '9 hours', '9 minutes');
select chk('a held claim is never taken, whatever the service sends',
  public.crawl_claim('archidekt', :second_run, 'test-2', 0) = jsonb_build_object('claimed', false, 'tookOver', false, 'heldBy', :run)
  and (select running_run_id = :run from crawl.state where source = 'archidekt')
  and (select state = 'running' from crawl.runs where id = :run));
select stage(:run, '9 hours', '11 minutes');
select chk('a stale claim is taken over, whatever the service sends',
  public.crawl_claim('archidekt', :second_run, 'test-2', 28800) = jsonb_build_object('claimed', true, 'tookOver', true, 'heldBy', :second_run));
select chk('the run it was taken from is closed as abandoned',
  (select state = 'failed' and finished_at is not null and error like 'abandoned:%' from crawl.runs where id = :run));
insert into crawl.runs (source, state) values ('archidekt', 'queued') returning id as third_run \gset
select chk('the next claim finds it held',
  public.crawl_claim('archidekt', :third_run, 'test-3', 0) = jsonb_build_object('claimed', false, 'tookOver', false, 'heldBy', :second_run));
select public.crawl_run_progress(:run, '{"decks_written": 5}');
select chk('a late mark from the run that lost its claim changes nothing',
  (select state = 'failed' from crawl.runs where id = :run) and crawl.claim_state('archidekt') = 'held');

-- === the sweep ===
update crawl.runs set state = 'failed', finished_at = now() where id = :third_run;
select stage(:second_run, '9 hours', '9 minutes');
select chk('the sweep leaves the held claim''s run', public.crawl_close_stale_runs('archidekt', 0) = 0);
select stage(:second_run, '9 hours', '11 minutes');
select chk('the sweep closes a stale claim''s run', public.crawl_close_stale_runs('archidekt', 28800) = 1);
select chk('and says for how long it was quiet',
  (select error = 'abandoned: no progress for 10 min' from crawl.runs where id = :second_run));

-- === the migration's setting and grants ===
select chk('only the service role may read a claim',
  not has_function_privilege('authenticated', 'crawl.claim_state(text)', 'execute')
  and not has_function_privilege('anon', 'crawl.claim_state(text)', 'execute')
  and has_function_privilege('service_role', 'crawl.claim_state(text)', 'execute')
  and not has_function_privilege('authenticated', 'crawl.stale_after(text)', 'execute')
  and not has_function_privilege('anon', 'crawl.stale_after(text)', 'execute')
  and has_function_privilege('service_role', 'crawl.stale_after(text)', 'execute'));
select chk('the functions made again keep their callers',
  not has_function_privilege('authenticated', 'public.crawl_claim(text, bigint, text, int)', 'execute')
  and has_function_privilege('service_role', 'public.crawl_claim(text, bigint, text, int)', 'execute')
  and not has_function_privilege('authenticated', 'public.admin_alerts_collect()', 'execute')
  and has_function_privilege('service_role', 'public.admin_alerts_collect()', 'execute')
  and not has_function_privilege('anon', 'public.admin_crawl_overview()', 'execute')
  and has_function_privilege('authenticated', 'public.admin_crawl_overview()', 'execute')
  and not has_function_privilege('anon', 'public.admin_worker_schedule()', 'execute')
  and has_function_privilege('authenticated', 'public.admin_worker_schedule()', 'execute'));

select name, case when ok then 'PASS' else 'FAIL' end as result, detail from t order by ctid;
select count(*) filter (where not ok) as failures, count(*) as total from t;

rollback;
