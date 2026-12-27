-- Rollback: make the five functions again from the files named above each (dropping admin_crawl_overview first), put
-- staleClaimSeconds back to 28800 in both rows, then drop crawl.claim_state and crawl.stale_after.
--
-- A dead crawl is noticed in 10 minutes. The crawl marks its run every minute (crawl_run_progress), so a claim is live
-- by its last mark, no longer by its age. crawl.claim_state says free, held or stale, and everything that asks reads it.

-- The setting counts from the last mark now: 10 minutes, where it was the longest a whole run could take.
update public.app_config c
   set value = jsonb_set(c.value, '{staleClaimSeconds}', '600'), updated_at = now()
 where c.key in (select s.source from crawl.state s)
   and c.value ? 'staleClaimSeconds'
   and c.value->'staleClaimSeconds' is distinct from '600';

-- How long a source's run may go without a mark before its process counts as dead (app_config.<source>.staleClaimSeconds).
-- Ten missed marks: a restart of the database or a slow minute never looks like a death. Never under three, whatever the
-- setting says, or a healthy run would look dead between two marks.
create function crawl.stale_after(p_source text)
returns interval
language sql
stable
set search_path = ''
as $$
  select make_interval(secs => greatest(180, coalesce(
    (select (c.value->>'staleClaimSeconds')::integer from public.app_config c where c.key = p_source), 600)));
$$;

-- A source's claim: `free`; `held` by a run that marked itself (or claimed) within crawl.stale_after; or `stale`, left
-- by a process that died, for the next run to take over. Null for a source without a crawl.state row.
create function crawl.claim_state(p_source text)
returns text
language sql
stable
set search_path = ''
as $$
  select case
           when s.running_run_id is null then 'free'
           -- greatest() skips a null: a run that has just claimed has no mark yet.
           when greatest(s.claimed_at, r.progress_at) > now() - crawl.stale_after(s.source) then 'held'
           else 'stale'
         end
    from crawl.state s
    left join crawl.runs r on r.id = s.running_run_id
   where s.source = p_source;
$$;

revoke all on function crawl.stale_after(text) from public, anon, authenticated;
revoke all on function crawl.claim_state(text) from public, anon, authenticated;
grant execute on function crawl.stale_after(text) to service_role;
grant execute on function crawl.claim_state(text) to service_role;

-- As in 20261005000200_data_layers.sql, but crawl.claim_state decides. p_stale_after_seconds is not read: the search
-- service still sends it, for a database without this migration.
create or replace function public.crawl_claim(
  p_source text,
  p_run_id bigint,
  p_client_id text,
  p_stale_after_seconds int
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_prior_run bigint;
begin
  -- Both rows are locked before the claim is judged: a second claim waits here and then sees the first one's, and a mark
  -- on its way either lands before the judgement or finds its run closed.
  select running_run_id into v_prior_run
    from crawl.state where source = p_source for update;
  if not found then
    return jsonb_build_object('claimed', false, 'tookOver', false, 'heldBy', 0);
  end if;
  perform 1 from crawl.runs where id = v_prior_run for update;
  if crawl.claim_state(p_source) = 'held' then
    return jsonb_build_object('claimed', false, 'tookOver', false, 'heldBy', v_prior_run);
  end if;

  update crawl.state
     set running_run_id = p_run_id, client_id = p_client_id, claimed_at = now()
   where source = p_source;

  if v_prior_run is not null then
    update crawl.runs
       set state = 'failed',
           finished_at = coalesce(finished_at, now()),
           error = coalesce(nullif(error, ''), 'abandoned: the claim went stale and was taken over')
     where id = v_prior_run and state in ('queued', 'running');
  end if;
  return jsonb_build_object('claimed', true, 'tookOver', v_prior_run is not null, 'heldBy', p_run_id);
end;
$$;

revoke all on function public.crawl_claim(text, bigint, text, int) from public, anon, authenticated;
grant execute on function public.crawl_claim(text, bigint, text, int) to service_role;

-- As in 20261126000100_crawl_run_progress.sql, but the held claim and the window are crawl.claim_state's.
-- p_stale_after_seconds is not read, as above.
create or replace function public.crawl_close_stale_runs(p_source text, p_stale_after_seconds int)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_window interval := crawl.stale_after(p_source);
  v_live_run bigint;
  v_abandoned integer := 0;
  v_unfinished integer := 0;
begin
  select s.running_run_id into v_live_run
    from crawl.state s
   where s.source = p_source
     and crawl.claim_state(s.source) = 'held';

  update crawl.runs r
     set state = 'failed',
         finished_at = now(),
         error = coalesce(nullif(r.error, ''),
                          format('abandoned: no progress for %s min', (extract(epoch from v_window) / 60)::integer))
   where r.source = p_source
     and r.state in ('queued', 'running')
     and r.finished_at is null
     and r.id is distinct from v_live_run
     and coalesce(r.progress_at, r.started_at) < now() - v_window;
  get diagnostics v_abandoned = row_count;

  update crawl.runs r
     set state = 'failed',
         error = coalesce(nullif(r.error, ''), 'interrupted')
   where r.source = p_source
     and r.state = 'running'
     and r.finished_at is not null;
  get diagnostics v_unfinished = row_count;

  return v_abandoned + v_unfinished;
end;
$$;

revoke all on function public.crawl_close_stale_runs(text, int) from public, anon, authenticated;
grant execute on function public.crawl_close_stale_runs(text, int) to service_role;

comment on column crawl.runs.progress_at is
  'The run''s last mark (crawl_run_progress): after its claim, every minute and after every commander visit. crawl.claim_state calls the claim of a run without one for crawl.stale_after stale.';

-- As in 20261201000100_crawl_corpus_counts.sql, plus the claim. A new column needs the function dropped first.
drop function public.admin_crawl_overview();
create function public.admin_crawl_overview()
returns table (
  source text,
  decks bigint,
  last_fetched_at timestamptz,
  disabled boolean,
  disabled_reason text,
  probe_ok_at timestamptz,
  running_run_id bigint,
  claimed_at timestamptz,
  last_run_id bigint,
  last_run_state text,
  last_run_started_at timestamptz,
  last_run_finished_at timestamptz,
  last_run_decks_written integer,
  last_run_error text,
  last_run_progress_at timestamptz,
  last_run_commanders_visited integer,
  last_run_throttles integer,
  last_run_skipped_malformed integer,
  claim text
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform public.require_platform_admin();

  return query
  select
    s.source,
    s.deck_count as decks,
    d.newest,
    s.disabled,
    s.disabled_reason,
    s.probe_ok_at,
    s.running_run_id,
    s.claimed_at,
    r.id, r.state, r.started_at, r.finished_at, r.decks_written, r.error,
    r.progress_at, r.commanders_visited, r.throttles, r.skipped_malformed,
    crawl.claim_state(s.source)
  from crawl.state s
  -- Every inner reference is aliased: the RETURNS TABLE column names (source, decks, ...) are in scope as plpgsql
  -- variables inside the body, so a bare column of the same name is ambiguous and the function will not run.
  left join lateral (
    select max(dd.fetched_at) as newest
    from crawl.decks dd where dd.source = s.source
  ) d on true
  left join lateral (
    select cr.id, cr.state, cr.started_at, cr.finished_at, cr.decks_written, cr.error,
           cr.progress_at, cr.commanders_visited, cr.throttles, cr.skipped_malformed
    from crawl.runs cr where cr.source = s.source order by cr.id desc limit 1
  ) r on true
  order by s.source;
end;
$$;

revoke all on function public.admin_crawl_overview() from public, anon;
grant execute on function public.admin_crawl_overview() to authenticated, service_role;

-- As in 20261226000800_admin_enable_source.sql, with crawl.claim_state for whether a crawl runs now.
create or replace function public.admin_worker_schedule()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_jobs jsonb;
  -- The jobs of .github/workflows/sync.yml. In @mtg/core/worker too, as DAILY_SYNC_JOBS (scripts/check-rules.mjs).
  c_daily_jobs constant text[] := array['scryfall_catalog', 'scryfall_printings', 'oracle_tags', 'spellbook_combos'];
begin
  perform public.require_platform_admin();

  select coalesce(jsonb_object_agg(j.job, jsonb_build_object(
           'lastStartedAt', (select max(r.started_at) from public.sync_runs r where r.job = j.job::public.sync_job),
           'lastSucceededAt', (select max(r.started_at) from public.sync_runs r
                               where r.job = j.job::public.sync_job and r.status = 'succeeded')
         )), '{}'::jsonb)
    into v_jobs
    from unnest(array['corpus_collate', 'precompute_baseline', 'precompute_scores', 'precompute_global_pairs',
                      'edhrec_pages', 'topdeck_entries']) as j (job);

  return jsonb_build_object(
    'schedule', coalesce((select c.value from public.app_config c where c.key = 'worker'), '{}'::jsonb),
    'jobs', v_jobs,
    'crawls', coalesce((
      select jsonb_object_agg(s.source, jsonb_build_object(
               'disabled', s.disabled,
               'disabledAt', case when s.disabled then s.disabled_at end,
               -- A run refused as 'already running' crawled nothing, and the worker doesn't count it.
               'lastStartedAt', (select max(r.started_at) from crawl.runs r
                                 where r.source = s.source and r.error is distinct from 'already running'),
               'running', crawl.claim_state(s.source) = 'held'
             ))
        from crawl.state s
    ), '{}'::jsonb),
    'topdeck', jsonb_build_object(
      'disabled', coalesce((select nullif(c.value->>'disabledReason', '') is not null
                              from public.app_config c where c.key = 'topdeck'), false)
    ),
    -- The serving worker's row alone, by the name it checks in under (apps/worker/src/jobs/lookups.ts).
    'workerSeenAt', (select w.heartbeat_at from public.worker_status w where w.name = 'commander-requests'),
    'silentMinutes', coalesce((select (c.value->>'workerSilentMinutes')::integer from public.app_config c
                               where c.key = 'admin_alerts'), 30),
    'dailySync', (
      select jsonb_object_agg(j.job, (select max(r.started_at) from public.sync_runs r where r.job = j.job::public.sync_job))
        from unnest(c_daily_jobs) as j (job)
    ),
    'switchedOff', jsonb_build_object(
      'edhrec', (select nullif(c.value->>'disabledReason', '') from public.app_config c where c.key = 'edhrec'),
      'manapool', (select nullif(c.value->'manapool'->>'disabledReason', '') from public.app_config c where c.key = 'store_prices'),
      'cardkingdom', (select nullif(c.value->'cardkingdom'->>'disabledReason', '') from public.app_config c where c.key = 'store_prices')
    ),
    -- When a person last switched each source back on, from admin_enable_source's audit rows: nothing before it was missed.
    'switchedOnAt', coalesce((
      select jsonb_object_agg(e.source, e.at)
        from (
          select a.payload->>'source' as source, max(a.created_at) as at
            from public.audit_log a
           where a.action = 'admin.source_enable' and a.payload ? 'source'
           group by 1
        ) e
    ), '{}'::jsonb),
    'waiting', coalesce((
      select jsonb_agg(jsonb_build_object('duty', r.duty, 'requestedAt', r.requested_at) order by r.requested_at)
        from public.worker_requests r
       where r.picked_at is null
    ), '[]'::jsonb)
  );
end;
$$;

revoke execute on function public.admin_worker_schedule() from public, anon;
grant execute on function public.admin_worker_schedule() to authenticated, service_role;

-- As in 20261226000800_admin_enable_source.sql, with crawl.claim_state for whether a crawl runs now.
create or replace function public.admin_alerts_collect()
returns table (kind text, ref text, title text, detail jsonb, happened_at timestamptz)
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_config jsonb := coalesce((select c.value from public.app_config c where c.key = 'admin_alerts'), '{}'::jsonb);
  v_since timestamptz := now() - make_interval(hours => coalesce((v_config->>'lookbackHours')::integer, 48));
  v_stuck interval := make_interval(mins => coalesce((v_config->>'stuckAfterMinutes')::integer, 45));
  v_silent interval := make_interval(mins => coalesce((v_config->>'workerSilentMinutes')::integer, 30));
  -- Events a ticket keeps, as log_error_event reads it. A count can't pass it, so neither may the surge's.
  v_kept constant integer := greatest(coalesce(
    (select (c.value->>'eventsPerTicket')::integer from public.app_config c where c.key = 'error_tickets'), 25), 1);
  v_surge constant integer := least(greatest(coalesce((v_config->>'surgePerHour')::integer, 10), 1), v_kept);
  -- The least time between two surge emails of one ticket: once a day at most is the owner's rule (2026-12-26).
  c_surge_again constant interval := interval '24 hours';
  -- What is late, by the rules of @mtg/core/worker (crawlLateSince, dailySyncLate), where each number is explained.
  -- scripts/check-rules.mjs holds these to it.
  c_late_after constant interval := interval '1 hour';
  c_sync_late constant interval := interval '42 hours';
  c_sync_run constant interval := interval '2 hours';
  c_daily_jobs constant text[] := array['scryfall_catalog', 'scryfall_printings', 'oracle_tags', 'spellbook_combos'];
  v_worker constant jsonb := coalesce((select c.value from public.app_config c where c.key = 'worker'), '{}'::jsonb);
  v_crawl_hour constant interval := make_interval(hours => coalesce((v_worker->>'crawlHourUtc')::integer, 8));
  v_crawl_sources constant jsonb := coalesce(nullif(v_worker->'crawlSources', 'null'), '["archidekt"]');
  -- The UTC day of the newest crawl slot that is over an hour old.
  v_crawl_day constant date := ((now() - c_late_after - v_crawl_hour) at time zone 'utc')::date;
begin
  if not coalesce((v_config->>'enabled')::boolean, true) then
    return;
  end if;

  return query
  with candidates as (
    -- A worker job that failed, failed its sanity check, or was abandoned.
    select 'sync_run'::text as kind, r.id::text as ref,
           format('%s %s', r.job, replace(r.status::text, '_', ' ')) as title,
           jsonb_build_object('job', r.job, 'status', r.status, 'error', left(r.error, 500), 'runId', r.id) as detail,
           r.finished_at as happened_at
    from public.sync_runs r
    where r.status in ('failed', 'failed_sanity', 'abandoned') and r.finished_at > v_since
    union all
    -- A run that still says running, but whose worker stopped heartbeating.
    select 'sync_stuck', r.id::text, format('%s stuck: no heartbeat since %s', r.job, to_char(r.heartbeat_at, 'YYYY-MM-DD HH24:MI "UTC"')),
           jsonb_build_object('job', r.job, 'runId', r.id, 'startedAt', r.started_at), r.heartbeat_at
    from public.sync_runs r
    where r.status = 'running' and r.heartbeat_at < now() - v_stuck and r.heartbeat_at > v_since
    union all
    -- A crawl source that switched itself off (a 403 or a bot challenge). Keyed by when, so a second block alerts again.
    select 'crawl_disabled', s.source || ':' || coalesce(s.disabled_at::text, ''), format('%s crawl switched off', s.source),
           jsonb_build_object('source', s.source, 'reason', s.disabled_reason), coalesce(s.disabled_at, now())
    from crawl.state s
    where s.disabled and coalesce(s.disabled_at, now()) > v_since
    union all
    -- The worker stopped checking in. Keyed by its last check-in, so each silence alerts once.
    select 'worker_silent', w.name || ':' || w.heartbeat_at::text, format('Worker %s silent since %s', w.name, to_char(w.heartbeat_at, 'YYYY-MM-DD HH24:MI "UTC"')),
           jsonb_build_object('worker', w.name), w.heartbeat_at
    from public.worker_status w
    where w.heartbeat_at < now() - v_silent and w.heartbeat_at > v_since
    union all
    -- A daily crawl that didn't start: on and scheduled, crawling nothing now, and no run since the start of the slot's UTC
    -- day (a run by hand or a failed one is that day's). Keyed by the day missed. One that never ran has nothing to miss,
    -- and a slot from before a person switched the source back on (admin_enable_source's audit row) wasn't missed.
    select 'crawl_late', format('%s:%s', s.source, to_char(v_crawl_day, 'YYYY-MM-DD')), format('%s crawl didn''t start', s.source),
           jsonb_build_object('source', s.source, 'lastStartedAt', newest.started_at),
           v_crawl_day::timestamp at time zone 'utc' + v_crawl_hour
    from crawl.state s
    cross join lateral (
      select max(r.started_at) as started_at from crawl.runs r
      where r.source = s.source and r.error is distinct from 'already running'
    ) newest
    cross join lateral (
      select max(a.created_at) as at from public.audit_log a
      where a.action = 'admin.source_enable' and a.payload->>'source' = s.source
    ) switched_on
    where not s.disabled and v_crawl_sources ? s.source
      and newest.started_at < v_crawl_day::timestamp at time zone 'utc'
      and (switched_on.at is null or switched_on.at <= v_crawl_day::timestamp at time zone 'utc' + v_crawl_hour)
      and crawl.claim_state(s.source) <> 'held'
    union all
    -- The daily card sync didn't start, or its last run left jobs out. Keyed by the day missed: the one after the last start,
    -- then one more every 24 hours. 'part' and 'all' are keyed apart, so the whole sync stopping still emails on a day a part
    -- of it already has. A job that never ran here is left out.
    select 'sync_late',
           format('%s:%s', case when l.every_job then 'all' else 'part' end,
                  to_char((l.since at time zone 'utc')::date + 1
                          + floor(extract(epoch from now() - l.since - c_sync_late) / extract(epoch from interval '1 day'))::integer, 'YYYY-MM-DD')),
           format('%s hasn''t run for %s hours', case when l.every_job then 'Daily card sync' else 'Part of the daily card sync' end,
                  floor(extract(epoch from now() - l.since) / extract(epoch from interval '1 hour'))),
           jsonb_build_object('jobs', l.jobs, 'message', case when not l.every_job then array_to_string(l.jobs, ', ') end),
           l.since
    from (
      select max(d.started_at) as since, array_agg(d.job order by d.ord) as jobs, count(*) = max(d.ran) as every_job
      from (
        select x.*, max(x.started_at) over () as newest, count(*) over () as ran
        from (
          select j.job, j.ord, (select max(r.started_at) from public.sync_runs r where r.job = j.job::public.sync_job) as started_at
          from unnest(c_daily_jobs) with ordinality as j (job, ord)
        ) x
        where x.started_at is not null
      ) d
      where d.newest <= now() - c_sync_late
         or (d.newest <= now() - c_sync_run and d.started_at <= now() - c_sync_late and d.started_at < d.newest - c_sync_run)
    ) l
    where l.since is not null
    union all
    -- A new kind of error (warnings wait for the digest), unless it is our own or its area or code is muted.
    select 'error_ticket', t.id::text, format('New error: %s%s', t.area, coalesce(' · ' || t.code, '')),
           jsonb_build_object('ticketId', t.id, 'message', left(t.message, 300), 'source', t.source,
                              'recurrenceOf', t.recurrence_of, 'page', t.page_path),
           t.first_seen_at
    from public.error_tickets t
    where t.level = 'error' and t.origin = 'visitor' and t.first_seen_at > v_since and t.resolved_at is null
      and not public.error_ticket_muted(t.area, t.code)
    union all
    -- An open error players keep running into: surgePerHour or more in the last hour, on a ticket past its first hour (its
    -- 'error_ticket' alert covers that one). Keyed by the UTC day, and not within c_surge_again of the ticket's last one:
    -- two sides of midnight are two days. Errors only: the app writes a warning at most once a minute, so the kept events
    -- don't count those.
    select 'error_surge', format('%s:%s', t.id, to_char(now() at time zone 'utc', 'YYYY-MM-DD')),
           format('%s%s: %s%s in the last hour', t.area, coalesce(' · ' || t.code, ''),
                  case when h.events >= v_kept then 'at least ' else '' end,
                  case when h.events = 1 then '1 time' else h.events || ' times' end),
           jsonb_build_object('ticketId', t.id, 'message', left(t.message, 300), 'source', t.source,
                              'lastHour', h.events, 'page', t.page_path),
           h.newest
    from public.error_tickets t
    cross join lateral (
      select count(*)::integer as events, max(e.occurred_at) as newest
      from public.error_events e
      where e.ticket_id = t.id and e.occurred_at > now() - interval '1 hour'
    ) h
    where t.level = 'error' and t.origin = 'visitor' and t.resolved_at is null
      and t.first_seen_at < now() - interval '1 hour' and t.last_seen_at > now() - interval '1 hour'
      and h.events >= v_surge
      and not public.error_ticket_muted(t.area, t.code)
      -- A surge handed back (admin_alerts_release) has no row here, so it goes out again.
      and not exists (select 1 from public.admin_alerts_sent s
                      where s.kind = 'error_surge' and s.ref like t.id || ':%' and s.sent_at > now() - c_surge_again)
    union all
    -- A new feedback report. The sender stays anonymous: the email holds the message and the page, never who.
    select 'feedback_report', f.id::text, 'New feedback report',
           jsonb_build_object('reportId', f.id, 'message', left(f.message, 500), 'page', f.page_path), f.created_at
    from public.feedback_reports f
    where f.created_at > v_since and f.resolved_at is null
  ),
  fresh as (
    insert into public.admin_alerts_sent (kind, ref)
    select c.kind, c.ref from candidates c
    on conflict do nothing
    returning admin_alerts_sent.kind, admin_alerts_sent.ref
  )
  select c.kind, c.ref, c.title, c.detail, c.happened_at
  from candidates c
  join fresh f on f.kind = c.kind and f.ref = c.ref
  order by c.happened_at;
end;
$$;

revoke all on function public.admin_alerts_collect() from public, anon, authenticated;
grant execute on function public.admin_alerts_collect() to service_role;
