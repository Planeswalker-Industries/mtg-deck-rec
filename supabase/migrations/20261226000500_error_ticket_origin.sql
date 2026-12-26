-- Failures of our own scripts and preview deployments open tickets marked 'own' (/admin/errors, Ours): they never alert
-- and stay out of the badge and the digest. On 2026-12-26 all 25 kept events of the open recs.build ticket were a script
-- of ours. The app decides whose a request is (isOwnTraffic in packages/core/src/errors) and gives our own failure its own
-- fingerprint, so a player's failure of the same kind still opens a player's ticket and alerts.
--
-- log_error_event gains p_origin and admin_list_error_tickets gains p_origin and returns origin, which Postgres takes only
-- as a drop and a create. Callers that name neither (the worker, the crawl, an app deployed before this) log and list
-- visitors' tickets, as before. Tickets already in the table stay visitors'.
--
-- Rollback: drop function public.log_error_event(text, text, text, text, text, text, text, uuid, jsonb, integer, text) and
-- public.admin_list_error_tickets(boolean, text, text, text, text, text, integer, integer, text); then run log_error_event with its
-- grants from 20261217000100_error_ticket_retention.sql, admin_list_error_tickets with its grants, admin_open_counts and
-- admin_alerts_digest from 20261204000700_error_triage.sql, and admin_alerts_collect from 20261205000100_admin_alerts_retry.sql;
-- then `alter table public.error_tickets drop column origin`.

-- Under the table's row level security with no policy, as every column of it: the API roles read it through the
-- functions below only.
alter table public.error_tickets
  add column origin text not null default 'visitor' constraint error_tickets_origin_known check (origin in ('visitor', 'own'));

-- === Logging ===

drop function public.log_error_event(text, text, text, text, text, text, text, uuid, jsonb, integer);

-- As 20261217000100_error_ticket_retention.sql made it, with the origin.
create function public.log_error_event(
  p_fingerprint text,
  p_level text,
  p_source text,
  p_area text,
  p_message text,
  p_code text default null,
  p_page_path text default null,
  p_user_id uuid default null,
  p_detail jsonb default '{}'::jsonb,
  -- Repeats the app counted without writing each (it writes a warning at most once a minute per server instance).
  p_skipped integer default 0,
  -- 'own' for our own scripts and previews. Anything else is a visitor's, so no failure is lost to a wrong word.
  p_origin text default 'visitor'
)
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_origin constant text := case when p_origin = 'own' then 'own' else 'visitor' end;
  -- Used when app_config sets none.
  default_events_per_ticket constant integer := 25;
  default_max_open_tickets constant integer := 500;
  -- Used when app_config sets none: the owner's pick (2026-12-16).
  default_resolved_keep_days constant integer := 90;
  -- The ticket that new kinds of failure join once maxOpenTickets are open. Two kinds opening at the same moment can
  -- both slip past the count, which only means a ticket or two over the limit.
  -- Our own failures have one apart, or a player's could join a ticket that alerts nobody.
  overflow_fingerprint constant text := encode(sha256(convert_to(
    case when v_origin = 'own' then 'error-log overflow own' else 'error-log overflow' end, 'UTF8')), 'hex');
  config jsonb := coalesce((select value from public.app_config where key = 'error_tickets'), '{}'::jsonb);
  events_kept integer := greatest(coalesce((config ->> 'eventsPerTicket')::integer, default_events_per_ticket), 1);
  max_open integer := greatest(coalesce((config ->> 'maxOpenTickets')::integer, default_max_open_tickets), 1);
  resolved_keep_days integer := greatest(coalesce((config ->> 'resolvedKeepDays')::integer, default_resolved_keep_days), 1);
  v_fingerprint text := p_fingerprint;
  v_area text := p_area;
  v_code text := nullif(p_code, '');
  v_page text := nullif(p_page_path, '');
  v_ticket bigint;
  v_cutoff bigint;
  v_skipped integer := greatest(coalesce(p_skipped, 0), 0);
begin
  if p_page_path is not null and (char_length(p_page_path) not between 1 and 500 or p_page_path not like '/%') then
    v_page := null;
  end if;
  -- A user id that matches no account (deleted since) is dropped rather than failing the log.
  if p_user_id is not null and not exists (select 1 from auth.users u where u.id = p_user_id) then
    p_user_id := null;
  end if;

  -- Serialises logging per fingerprint, so two repeats can't both open a ticket.
  perform pg_advisory_xact_lock(hashtextextended('error_ticket:' || v_fingerprint, 0));

  select t.id into v_ticket from public.error_tickets t where t.fingerprint = v_fingerprint and t.resolved_at is null;

  if v_ticket is null
     -- Counted per origin, so our own kinds never push a player's into the overflow ticket.
     and (select count(*) from public.error_tickets t where t.resolved_at is null and t.origin = v_origin) >= max_open
     -- A failure back after its ticket was resolved still gets its own: a regression is what the list is for.
     and not exists (select 1 from public.error_tickets t where t.fingerprint = v_fingerprint) then
    -- Too many kinds of failure open: this one joins the overflow ticket, keeping its own area and code in the event.
    p_detail := coalesce(p_detail, '{}'::jsonb) || jsonb_build_object('overflowFrom', jsonb_build_object('area', v_area, 'code', v_code));
    v_fingerprint := overflow_fingerprint;
    v_area := 'error-log.overflow';
    v_code := null;
    perform pg_advisory_xact_lock(hashtextextended('error_ticket:' || v_fingerprint, 0));
    select t.id into v_ticket from public.error_tickets t where t.fingerprint = v_fingerprint and t.resolved_at is null;
  end if;

  if v_ticket is null then
    insert into public.error_tickets (fingerprint, level, source, area, code, message, page_path, occurrences, origin, recurrence_of)
    values (
      v_fingerprint, p_level, p_source, v_area, v_code, p_message, v_page, 1 + v_skipped, v_origin,
      (select t.id from public.error_tickets t where t.fingerprint = v_fingerprint order by t.id desc limit 1)
    )
    returning id into v_ticket;

    -- A new ticket is the moment to drop resolved ones past the keep window: their events cascade, and a recurrence_of
    -- pointing at one (this new ticket's included) becomes null. The ticket just opened is unresolved, so it stays.
    delete from public.error_tickets t
    where t.resolved_at < now() - make_interval(days => resolved_keep_days);
  else
    update public.error_tickets t
    set occurrences = t.occurrences + 1 + v_skipped,
        last_seen_at = now(),
        message = p_message,
        page_path = coalesce(v_page, t.page_path),
        -- A warning that also fails outright reads as an error from then on.
        level = case when p_level = 'error' then 'error' else t.level end,
        -- The app gives our own failures their own fingerprint. Should a player's ever land on one, it is a player's.
        origin = case when v_origin = 'visitor' then 'visitor' else t.origin end
    where t.id = v_ticket;
  end if;

  insert into public.error_events (ticket_id, user_id, page_path, message, detail)
  values (v_ticket, p_user_id, v_page, p_message, coalesce(p_detail, '{}'::jsonb));

  -- Keep the newest events only: delete just the ones past the limit.
  select e.id into v_cutoff
  from public.error_events e
  where e.ticket_id = v_ticket
  order by e.id desc
  offset events_kept
  limit 1;
  if v_cutoff is not null then
    delete from public.error_events e where e.ticket_id = v_ticket and e.id <= v_cutoff;
  end if;

  return v_ticket;
end;
$$;

revoke execute on function public.log_error_event(text, text, text, text, text, text, text, uuid, jsonb, integer, text) from public, anon, authenticated;
grant execute on function public.log_error_event(text, text, text, text, text, text, text, uuid, jsonb, integer, text) to service_role;

-- === The list ===

drop function public.admin_list_error_tickets(boolean, text, text, text, text, text, integer, integer);

-- As 20261204000700_error_triage.sql made it, with the origin filter and column.
create function public.admin_list_error_tickets(
  p_open_only boolean default true,
  p_level text default null,
  p_source text default null,
  p_area text default null,
  -- 'hide' (the default) leaves muted tickets out, 'only' lists nothing else, 'all' lists both.
  p_muted text default 'hide',
  -- 'last_seen' or 'occurrences', newest or most first.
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
begin
  perform public.require_platform_admin();

  return query
  with listed as (
    select t.*, public.error_ticket_muted(t.area, t.code) as is_muted
    from public.error_tickets t
    where (not coalesce(p_open_only, true) or t.resolved_at is null)
      and (p_level is null or t.level = p_level)
      and (p_source is null or t.source = p_source)
      and (p_area is null or t.area = p_area)
      and (p_origin = 'all' or t.origin = coalesce(p_origin, 'visitor'))
  )
  select l.id, l.level, l.source, l.area, l.code, l.message, l.page_path, l.occurrences,
    -- Distinct signed-in accounts among the events kept: a floor, since older events are dropped.
    (select count(distinct e.user_id)::integer from public.error_events e where e.ticket_id = l.id),
    l.first_seen_at, l.last_seen_at, l.recurrence_of, l.resolved_at, l.is_muted, l.origin,
    count(*) over () as total_count
  from listed l
  where case coalesce(p_muted, 'hide') when 'only' then l.is_muted when 'all' then true else not l.is_muted end
  order by case when v_by_count then l.occurrences end desc nulls last, l.last_seen_at desc, l.id desc
  offset v_offset
  limit v_limit;
end;
$$;

revoke execute on function public.admin_list_error_tickets(boolean, text, text, text, text, text, integer, integer, text) from public, anon;
grant execute on function public.admin_list_error_tickets(boolean, text, text, text, text, text, integer, integer, text) to authenticated, service_role;

-- === Our own tickets stay out of the badge, the alerts and the digest ===

-- As 20261204000700_error_triage.sql made it, with our own tickets left out of the errors count.
create or replace function public.admin_open_counts()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select case
    when public.is_platform_admin((select auth.uid()))
      then jsonb_build_object(
        'reports', (select count(*) from public.feedback_reports where resolved_at is null),
        'errors', (select count(*) from public.error_tickets t
                   where t.resolved_at is null and t.origin = 'visitor' and not public.error_ticket_muted(t.area, t.code))
      )
  end;
$$;

revoke execute on function public.admin_open_counts() from public, anon;
grant execute on function public.admin_open_counts() to authenticated, service_role;

-- As 20261205000100_admin_alerts_retry.sql made it, with our own tickets left out of the new-error alert.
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

-- As 20261204000700_error_triage.sql made it, with our own tickets left out of the open counts.
create or replace function public.admin_alerts_digest()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'newUsers', (select count(*) from auth.users u where u.deleted_at is null and u.created_at > now() - interval '24 hours'),
    'newDecks', (select count(*) from public.decks d where d.created_at > now() - interval '24 hours'),
    'journeys', (select coalesce(sum(j.starts), 0) from public.journey_starts_hourly j where j.hour > now() - interval '24 hours'),
    'openReports', (select count(*) from public.feedback_reports f where f.resolved_at is null),
    'openErrors', (select count(*) from public.error_tickets t
                   where t.resolved_at is null and t.origin = 'visitor' and not public.error_ticket_muted(t.area, t.code)),
    'openWarnings', (select count(*) from public.error_tickets t
                     where t.resolved_at is null and t.level = 'warning' and t.origin = 'visitor'
                       and not public.error_ticket_muted(t.area, t.code)),
    'failedRuns', (select count(*) from public.sync_runs r
                   where r.status in ('failed', 'failed_sanity', 'abandoned') and r.finished_at > now() - interval '24 hours'),
    'succeededRuns', (select count(*) from public.sync_runs r
                      where r.status = 'succeeded' and r.finished_at > now() - interval '24 hours'),
    'workerLastSeen', (select max(w.heartbeat_at) from public.worker_status w),
    'disabledSources', (select coalesce(jsonb_agg(s.source order by s.source), '[]'::jsonb) from crawl.state s where s.disabled)
  );
$$;

revoke all on function public.admin_alerts_digest() from public, anon, authenticated;
grant execute on function public.admin_alerts_digest() to service_role;
