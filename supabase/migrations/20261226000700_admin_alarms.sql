-- What stopped shows on the admin Overview, and a missed crawl or daily card sync emails.
--
-- A dead worker read "On schedule" until the next 04:00 UTC baseline went late, a crawl that never started said nothing
-- at all, and nobody watched the GitHub Actions sync. admin_worker_schedule() now also returns what the panel judges
-- them by:
--   workerSeenAt, silentMinutes   the worker's last check-in, and how long without one counts as down;
--   crawls.<source>.running       a live claim, so a crawl under way isn't late. lastStartedAt leaves out runs refused as
--                                 'already running', as the worker's own check does;
--   dailySync                     each daily card sync job's newest start;
--   switchedOff                   why EDHREC and each store are switched off, for the panel's Switch on.
-- admin_alerts_collect() gains 'crawl_late' and 'sync_late', each once per missed day. 'worker_silent' is as it was.
--
-- Both functions keep their signatures, so their grants stand; they are written out again.
--
-- Rollback: run admin_worker_schedule with its grants from 20261203000300_topdeck_worker_duty.sql and
-- admin_alerts_collect with its grants from 20261226000600_error_surge_and_gave_up.sql.

-- === The schedule the panel reads ===

-- As 20261203000300_topdeck_worker_duty.sql made it, with the facts above.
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
               -- A run refused as 'already running' crawled nothing, and the worker doesn't count it.
               'lastStartedAt', (select max(r.started_at) from crawl.runs r
                                 where r.source = s.source and r.error is distinct from 'already running'),
               -- A live claim. An older one belongs to a crawl that died, and the next run takes it over.
               'running', s.running_run_id is not null and s.claimed_at is not null
                 and s.claimed_at > now() - make_interval(secs => coalesce(
                       (select (c.value->>'staleClaimSeconds')::integer from public.app_config c where c.key = s.source), 28800))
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

-- === The emails ===

-- As 20261226000600_error_surge_and_gave_up.sql made it, with the 'crawl_late' and 'sync_late' alerts.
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
    -- day (a run by hand or a failed one is that day's). Keyed by the day missed. One that never ran has nothing to miss.
    select 'crawl_late', format('%s:%s', s.source, to_char(v_crawl_day, 'YYYY-MM-DD')), format('%s crawl didn''t start', s.source),
           jsonb_build_object('source', s.source, 'lastStartedAt', newest.started_at),
           v_crawl_day::timestamp at time zone 'utc' + v_crawl_hour
    from crawl.state s
    cross join lateral (
      select max(r.started_at) as started_at from crawl.runs r
      where r.source = s.source and r.error is distinct from 'already running'
    ) newest
    where not s.disabled and v_crawl_sources ? s.source
      and newest.started_at < v_crawl_day::timestamp at time zone 'utc'
      and not (s.running_run_id is not null and s.claimed_at is not null
               and s.claimed_at > now() - make_interval(secs => coalesce(
                     (select (c.value->>'staleClaimSeconds')::integer from public.app_config c where c.key = s.source), 28800)))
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
