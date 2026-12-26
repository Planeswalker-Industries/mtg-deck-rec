-- An open error that surges emails again, and a recommendation request that recovered on a retry reads apart from one
-- that failed for good.
--
-- An error ticket alerted once, when it opened, so an old ticket failing for every player said nothing. A ticket past its
-- first hour with admin_alerts.surgePerHour events in the last hour now alerts as 'error_surge', at most once in 24 hours.
--
-- The browser tries a recommendation request up to three times. rec_latency_hourly.failures counts every failed try;
-- gave_up counts the last ones, where the player got an error. Rows written before this hold 0 there, so their failures
-- read as retried.
--
-- record_rec_latency gains a parameter and admin_list_error_tickets a column, which Postgres takes only as a drop and a
-- create. Callers that don't name the parameter count as before.
--
-- Rollback: drop function public.record_rec_latency(text, integer, boolean, boolean),
-- public.admin_list_error_tickets(boolean, text, text, text, text, text, integer, integer, text) and
-- public.admin_service_health(integer), which its file only creates; then run record_rec_latency and admin_service_health
-- with their grants from 20261204000800_service_health.sql, and admin_list_error_tickets with its grants and
-- admin_alerts_collect from 20261226000500_error_ticket_origin.sql; then
-- `alter table public.rec_latency_hourly drop column gave_up` and
-- `update public.app_config set value = value - 'surgePerHour', updated_at = now() where key = 'admin_alerts'`.

-- === The setting ===

-- 10 in an hour is the owner's pick (2026-12-26). At most 25: a ticket keeps its newest 25 events
-- (error_tickets.eventsPerTicket), which is what the last hour is counted from.
update public.app_config
set value = value || '{"surgePerHour": 10}'::jsonb, updated_at = now()
where key = 'admin_alerts' and not value ? 'surgePerHour';

-- === Requests that failed for good ===

-- Under the table's row level security with no policy, as every column of it.
alter table public.rec_latency_hourly
  add column gave_up integer not null default 0 check (gave_up >= 0);

drop function public.record_rec_latency(text, integer, boolean);

-- Counts one recommendation request. The server calls it with the service role after the response; nobody else can.
-- As 20261204000800_service_health.sql made it, with p_gave_up: a last try that failed.
create function public.record_rec_latency(p_route text, p_ms integer, p_ok boolean default true, p_gave_up boolean default false)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  -- 35 days: the longest window the admin area reads (30 days) and a few days' margin.
  c_keep constant interval := interval '35 days';
  v_hour timestamptz := date_trunc('hour', now());
  v_le integer := (select min(b) from unnest(public.rec_latency_buckets()) b where b >= greatest(coalesce(p_ms, 0), 0));
  v_new boolean;
  v_failed integer := case when coalesce(p_ok, true) then 0 else 1 end;
  -- Only a failure can be a last one.
  v_gave_up integer := case when coalesce(p_gave_up, false) then v_failed else 0 end;
begin
  if p_route is null or p_route !~ '^[a-z]{1,20}$' then
    return;
  end if;

  insert into public.rec_latency_hourly as h (hour, route, le_ms, requests, failures, gave_up)
  values (v_hour, p_route, v_le, 1, v_failed, v_gave_up)
  on conflict (hour, route, le_ms) do update
    set requests = h.requests + 1, failures = h.failures + excluded.failures, gave_up = h.gave_up + excluded.gave_up
  returning (xmax = 0) into v_new;

  -- A row new this hour is the moment to drop what has aged out: at most once per hour per bucket, by primary key.
  if v_new then
    delete from public.rec_latency_hourly h where h.hour < v_hour - c_keep;
  end if;
end;
$$;

revoke all on function public.record_rec_latency(text, integer, boolean, boolean) from public, anon, authenticated;
grant execute on function public.record_rec_latency(text, integer, boolean, boolean) to service_role;

-- As 20261204000800_service_health.sql made it, with each route's gaveUp, and players' fallbacks only.
create or replace function public.admin_service_health(p_hours integer default 24)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  -- 720 hours: the 30 days rec_latency_hourly keeps with margin.
  c_max_hours constant integer := 720;
  v_hours integer := least(greatest(coalesce(p_hours, 24), 1), c_max_hours);
  v_since timestamptz := now() - make_interval(hours => v_hours);
  v_index jsonb;
  v_latency jsonb;
begin
  perform public.require_platform_admin();

  select jsonb_build_object(
           'checkedAt', s.checked_at,
           'collections', s.collections,
           'lastDrainAt', s.last_drain_at,
           'lastDrainJob', s.last_drain_job,
           'lastDrainWritten', s.last_drain_written,
           'lastDrainRemoved', s.last_drain_removed,
           'lastRebuildAt', s.last_rebuild_at
         )
    into v_index
    from public.search_index_status s;

  -- Percentiles from the cumulative histogram: the first bucket whose running total reaches the share.
  with per_route as (
    select h.route, h.le_ms, sum(h.requests) as n, sum(h.failures) as failed, sum(h.gave_up) as gave_up
    from public.rec_latency_hourly h
    where h.hour >= date_trunc('hour', v_since)
    group by h.route, h.le_ms
  ),
  running as (
    select p.*, sum(p.n) over (partition by p.route order by p.le_ms) as cum, sum(p.n) over (partition by p.route) as total
    from per_route p
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'route', r.route,
           'requests', r.total,
           'failures', r.failed,
           'gaveUp', r.gave_up,
           'p50Ms', r.p50,
           'p95Ms', r.p95
         ) order by r.route), '[]'::jsonb)
    into v_latency
  from (
    select x.route, max(x.total) as total, sum(x.failed) as failed, sum(x.gave_up) as gave_up,
           min(x.le_ms) filter (where x.cum >= 0.5 * x.total) as p50,
           min(x.le_ms) filter (where x.cum >= 0.95 * x.total) as p95
    from running x
    group by x.route
  ) r;

  return jsonb_build_object(
    'hours', v_hours,
    'index', v_index,
    'catalog', jsonb_build_object(
      'cards', (select count(*) from public.cards c where c.deleted_at is null),
      'tags', (select count(*) from public.tags t where t.deleted_at is null),
      'commanders', (select count(*) from public.commander_keys)
    ),
    'queue', (select jsonb_build_object('pending', count(*), 'oldest', min(q.enqueued_at)) from public.search_index_queue q),
    -- Each fall back from the index opens or adds to a warning ticket in its area, so the open ones are the count.
    -- Players' only: our own scripts' and previews' say nothing about the index players read.
    'fallbacks', (
      select coalesce(jsonb_agg(jsonb_build_object(
               'ticketId', t.id, 'area', t.area, 'occurrences', t.occurrences, 'lastSeenAt', t.last_seen_at
             ) order by t.last_seen_at desc), '[]'::jsonb)
      from public.error_tickets t
      where t.area like 'searchIndex.%' and t.resolved_at is null and t.origin = 'visitor'
    ),
    'latencyBucketsMs', to_jsonb(public.rec_latency_buckets()),
    'latency', v_latency
  );
end;
$$;

revoke all on function public.admin_service_health(integer) from public, anon;
grant execute on function public.admin_service_health(integer) to authenticated, service_role;

-- === The list ===

drop function public.admin_list_error_tickets(boolean, text, text, text, text, text, integer, integer, text);

-- As 20261226000500_error_ticket_origin.sql made it, with each ticket's count for the last hour, and a sort by it.
create function public.admin_list_error_tickets(
  p_open_only boolean default true,
  p_level text default null,
  p_source text default null,
  p_area text default null,
  -- 'hide' (the default) leaves muted tickets out, 'only' lists nothing else, 'all' lists both.
  p_muted text default 'hide',
  -- 'last_seen' (newest first), 'occurrences' (most first) or 'last_hour' (most in the last hour, then newest).
  p_sort text default 'last_seen',
  p_offset integer default 0,
  p_limit integer default 25,
  -- 'visitor' (the default) lists players' tickets, 'own' our own scripts' and previews', 'all' both.
  p_origin text default 'visitor'
)
returns table (
  id bigint,
  level text,
  source text,
  area text,
  code text,
  message text,
  page_path text,
  occurrences integer,
  -- Times in the last hour, up to the events kept (eventsPerTicket). Null for a warning, which the app doesn't write each time.
  last_hour integer,
  accounts integer,
  first_seen_at timestamptz,
  last_seen_at timestamptz,
  recurrence_of bigint,
  resolved_at timestamptz,
  muted boolean,
  origin text,
  total_count bigint
)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_limit integer := least(greatest(coalesce(p_limit, 25), 1), 200);
  v_offset integer := greatest(coalesce(p_offset, 0), 0);
  v_by_count boolean := p_sort = 'occurrences';
  v_by_hour boolean := p_sort = 'last_hour';
  v_hour_ago constant timestamptz := now() - interval '1 hour';
begin
  perform public.require_platform_admin();

  return query
  with listed as (
    select t.*, public.error_ticket_muted(t.area, t.code) as is_muted,
      case
        when t.level <> 'error' then null
        -- Only a ticket seen within the hour has events to count.
        when t.last_seen_at <= v_hour_ago then 0
        else (select count(*)::integer from public.error_events e where e.ticket_id = t.id and e.occurred_at > v_hour_ago)
      end as in_last_hour
    from public.error_tickets t
    where (not coalesce(p_open_only, true) or t.resolved_at is null)
      and (p_level is null or t.level = p_level)
      and (p_source is null or t.source = p_source)
      and (p_area is null or t.area = p_area)
      and (p_origin = 'all' or t.origin = coalesce(p_origin, 'visitor'))
  )
  select l.id, l.level, l.source, l.area, l.code, l.message, l.page_path, l.occurrences, l.in_last_hour,
    -- Distinct signed-in accounts among the events kept: a floor, since older events are dropped.
    (select count(distinct e.user_id)::integer from public.error_events e where e.ticket_id = l.id),
    l.first_seen_at, l.last_seen_at, l.recurrence_of, l.resolved_at, l.is_muted, l.origin,
    count(*) over () as total_count
  from listed l
  where case coalesce(p_muted, 'hide') when 'only' then l.is_muted when 'all' then true else not l.is_muted end
  order by case when v_by_count then l.occurrences when v_by_hour then coalesce(l.in_last_hour, 0) end desc nulls last,
    l.last_seen_at desc, l.id desc
  offset v_offset
  limit v_limit;
end;
$$;

revoke execute on function public.admin_list_error_tickets(boolean, text, text, text, text, text, integer, integer, text) from public, anon;
grant execute on function public.admin_list_error_tickets(boolean, text, text, text, text, text, integer, integer, text) to authenticated, service_role;

-- === Surges ===

-- As 20261226000500_error_ticket_origin.sql made it, with the 'error_surge' alert.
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
