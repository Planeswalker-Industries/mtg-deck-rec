-- An admin switches a source that refused us back on from the panel, and figures say since when they are recorded.
--
-- admin_enable_source(p_source) clears one source's switch-off and writes 'admin.source_enable' to the audit log with
-- the reason it cleared. It starts nothing: the worker's schedule does. It refuses any name it doesn't list, Moxfield
-- (crawl.state has a row for it) included.
--
-- A crawl switched back on after weeks would read as weeks late at once, on screen and by email, so both read when that
-- audit row was written: admin_worker_schedule() returns it as switchedOnAt (and crawls.<source>.disabledAt, for the
-- dialog), and admin_alerts_collect()'s 'crawl_late' leaves out a slot from before it.
--
-- admin_daily_trends() returns recsSince, and its newErrors counts players' tickets only: ours aren't an outage.
-- admin_step_counts() returns since.
--
-- The four functions made again keep their signatures, so their grants stand; they are written out again.
--
-- Rollback: drop function public.admin_enable_source(text) and public.admin_step_counts(integer), which its file only
-- creates; then run admin_worker_schedule and admin_alerts_collect with their grants from 20261226000700_admin_alarms.sql,
-- admin_daily_trends from 20261219000300_rec_events_fresh.sql and admin_step_counts with its grants from
-- 20261224000200_step_counts.sql.

-- === The switch ===

-- True when it switched the source on, false when it was on already: then nothing is written.
create function public.admin_enable_source(p_source text)
returns boolean
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_actor constant uuid := public.require_platform_admin();
  -- In @mtg/core/worker too, as SWITCHABLE_SOURCES (scripts/check-rules.mjs).
  c_sources constant text[] := array['archidekt', 'topdeck', 'edhrec', 'manapool', 'cardkingdom'];
  -- Where app_config keeps the reason: a store's is inside store_prices, the others' in the source's own row.
  v_key constant text := case when p_source in ('manapool', 'cardkingdom') then 'store_prices' else p_source end;
  v_path constant text[] := case when p_source in ('manapool', 'cardkingdom') then array[p_source, 'disabledReason'] else array['disabledReason'] end;
  v_reason text;
begin
  if p_source is null or p_source <> all (c_sources) then
    raise exception 'That source can''t be switched on here.' using errcode = '23514';
  end if;

  -- The row is locked before it is read, so of two presses at once the second finds the source on.
  if p_source = 'archidekt' then
    select s.disabled_reason into v_reason from crawl.state s where s.source = p_source and s.disabled for update;
    if not found then
      return false;
    end if;
    update crawl.state set disabled = false, disabled_reason = null, disabled_at = null where source = p_source;
  else
    select c.value #>> v_path into v_reason
      from public.app_config c
     where c.key = v_key and nullif(c.value #>> v_path, '') is not null
       for update;
    if not found then
      return false;
    end if;
    update public.app_config set value = value #- v_path, updated_at = now() where key = v_key;
  end if;

  insert into public.audit_log (actor, action, payload)
  values (v_actor, 'admin.source_enable', jsonb_build_object('source', p_source, 'reason', v_reason));
  return true;
end;
$$;

revoke execute on function public.admin_enable_source(text) from public, anon;
grant execute on function public.admin_enable_source(text) to authenticated, service_role;

-- === The schedule the panel reads ===

-- As 20261226000700_admin_alarms.sql made it, with when each source was switched off and back on.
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

-- === The emails ===

-- As 20261226000700_admin_alarms.sql made it, but a slot from before a switch-on isn't a missed crawl.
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

-- === Since when ===

-- As 20261219000300_rec_events_fresh.sql made it, with recsSince and players' errors alone.
create or replace function public.admin_daily_trends(p_days integer default 30, p_mode text default null)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  -- 90 days: the longest window the screens offer, and a bound on the walk over rec_events.
  c_max_days constant integer := 90;
  c_modes constant text[] := array['add', 'cut', 'swap', 'build'];
  -- Builds log the list shown and no decision on its cards (T135).
  c_decided_modes constant text[] := array['add', 'cut', 'swap'];
  v_days integer := least(greatest(coalesce(p_days, 30), 1), c_max_days);
  v_today date := (now() at time zone 'utc')::date;
  v_first date := v_today - (v_days - 1);
  v_start timestamptz := v_first::timestamp at time zone 'utc';
  -- Every mode named, so rec_events_mode_created serves the walk as one range per mode.
  v_modes text[] := case when p_mode = any (c_modes) then array[p_mode] else c_modes end;
  v_decided text[] := array(select m from unnest(v_modes) m where m = any (c_decided_modes));
  v_series jsonb;
  v_takers bigint;
begin
  perform public.require_platform_admin();

  with days as (
    select d::date as day from generate_series(v_first, v_today, interval '1 day') as g(d)
  ),
  signups as (
    select (u.created_at at time zone 'utc')::date as day, count(*) as n
    from auth.users u
    where u.created_at >= v_start and u.deleted_at is null
    group by 1
  ),
  journeys as (
    select (j.hour at time zone 'utc')::date as day, sum(j.starts) as n
    from public.journey_starts_hourly j
    where j.hour >= v_start
    group by 1
  ),
  recs as (
    select (e.created_at at time zone 'utc')::date as day,
           count(*) filter (where e.kind = 'shown') as shown,
           count(*) filter (where e.kind = 'accepted' and e.mode = any (v_decided)) as accepted,
           count(*) filter (where e.kind = 'declined' and e.mode = any (v_decided)) as declined
    from public.rec_events e
    where e.mode = any (v_modes) and e.created_at >= v_start
    group by 1
  ),
  saves as (
    select (d.created_at at time zone 'utc')::date as day, count(*) as n
    from public.decks d
    where d.created_at >= v_start
    group by 1
  ),
  errors as (
    select (t.first_seen_at at time zone 'utc')::date as day, count(*) as n
    from public.error_tickets t
    where t.first_seen_at >= v_start and t.origin = 'visitor'
    group by 1
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'day', days.day,
           'signups', coalesce(signups.n, 0),
           'journeys', coalesce(journeys.n, 0),
           'listsShown', coalesce(recs.shown, 0),
           'accepted', coalesce(recs.accepted, 0),
           'declined', coalesce(recs.declined, 0),
           'decksSaved', coalesce(saves.n, 0),
           'newErrors', coalesce(errors.n, 0)
         ) order by days.day), '[]'::jsonb)
    into v_series
  from days
  left join signups using (day)
  left join journeys using (day)
  left join recs using (day)
  left join saves using (day)
  left join errors using (day);

  select count(distinct e.voter_key)
    into v_takers
  from public.rec_events e
  where e.mode = any (v_decided) and e.kind = 'accepted' and e.created_at >= v_start;

  return jsonb_build_object(
    'days', v_days,
    -- The UTC day the log's first event was recorded, whatever p_mode is. One probe of rec_events_mode_created per mode.
    'recsSince', (
      select (min(first.created_at) at time zone 'utc')::date
      from unnest(c_modes) as m(mode)
      cross join lateral (
        select e.created_at from public.rec_events e where e.mode = m.mode order by e.created_at limit 1
      ) first
    ),
    'series', v_series,
    'funnel', jsonb_build_object(
      'journeys', coalesce((select sum((x->>'journeys')::bigint) from jsonb_array_elements(v_series) x), 0),
      'takers', v_takers,
      'saves', coalesce((select sum((x->>'decksSaved')::bigint) from jsonb_array_elements(v_series) x), 0)
    )
  );
end;
$$;

revoke execute on function public.admin_daily_trends(integer, text) from public, anon;
grant execute on function public.admin_daily_trends(integer, text) to authenticated, service_role;

-- As 20261224000200_step_counts.sql made it, with since.
create or replace function public.admin_step_counts(p_days integer default 30)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  -- 90 days: the longest window the screens offer, as admin_daily_trends.
  c_max_days constant integer := 90;
  v_days integer := least(greatest(coalesce(p_days, 30), 1), c_max_days);
  v_today date := (now() at time zone 'utc')::date;
  v_first date := v_today - (v_days - 1);
  v_return_first date := v_today - (c_max_days - 1);
  v_return_start timestamptz := v_return_first::timestamp at time zone 'utc';
  v_dates jsonb;
  v_rows jsonb;
  v_signed_out jsonb;
  v_signed_in jsonb;
begin
  perform public.require_platform_admin();

  select jsonb_agg(d::date order by d)
    into v_dates
    from generate_series(v_first, v_today, interval '1 day') as g(d);

  select coalesce(jsonb_agg(jsonb_build_object(
           'day', s.day,
           'step', s.step,
           'signedIn', s.signed_in,
           'fromDiscovery', s.from_discovery,
           'sessions', s.sessions
         ) order by s.day, s.step, s.signed_in, s.from_discovery), '[]'::jsonb)
    into v_rows
    from public.step_counts s
   where s.day >= v_first;

  select jsonb_build_object(
           'imported', coalesce(sum(s.sessions) filter (where s.step = 'import_succeeded'), 0),
           'returned', coalesce(sum(s.sessions) filter (where s.step = 'collection_returned'), 0)
         )
    into v_signed_out
    from public.step_counts s
   where s.day >= v_return_first and not s.signed_in;

  -- One probe of collection_imports_user and decks_user per account; last seen only for those inside the window.
  with accounts as materialized (
    select i.imported_at, k.saved_at,
           public.account_last_seen_at(u.id, u.last_sign_in_at, j.last_started_at) as last_seen_at
    from auth.users u
    left join public.account_journey_starts j on j.user_id = u.id
    cross join lateral (
      select min(c.committed_at) as imported_at
      from public.collection_imports c
      where c.user_id = u.id and c.status = 'committed'
    ) i
    cross join lateral (select min(d.created_at) as saved_at from public.decks d where d.user_id = u.id) k
    where u.deleted_at is null and (i.imported_at >= v_return_start or k.saved_at >= v_return_start)
  ),
  anchors as (
    select g.kind, g.anchor, a.last_seen_at
    from accounts a
    cross join lateral (values
      ('imported', a.imported_at),
      ('saved', a.saved_at),
      ('both', case when a.imported_at is not null and a.saved_at is not null then greatest(a.imported_at, a.saved_at) end)
    ) as g(kind, anchor)
    where g.anchor >= v_return_start
  ),
  figures as (
    select w.after_days, k.kind, k.position,
           count(a.anchor) as cohort,
           count(a.anchor) filter (where a.last_seen_at >= a.anchor + make_interval(days => w.after_days)) as returned
    from (values (7), (30)) as w(after_days)
    cross join (values ('imported', 1), ('saved', 2), ('both', 3)) as k(kind, position)
    left join anchors a on a.kind = k.kind and a.anchor <= now() - make_interval(days => w.after_days)
    group by w.after_days, k.kind, k.position
  )
  select jsonb_agg(jsonb_build_object(
           'afterDays', f.after_days, 'group', f.kind, 'cohort', f.cohort, 'returned', f.returned
         ) order by f.after_days, f.position)
    into v_signed_in
    from figures f;

  return jsonb_build_object(
    'days', v_days,
    -- The first UTC day anything was counted.
    'since', (select min(s.day) from public.step_counts s),
    'dates', v_dates,
    'rows', v_rows,
    'returns', jsonb_build_object(
      'windowDays', c_max_days,
      'signedOut', v_signed_out,
      'signedIn', v_signed_in
    )
  );
end;
$$;

revoke all on function public.admin_step_counts(integer) from public, anon;
grant execute on function public.admin_step_counts(integer) to authenticated, service_role;
