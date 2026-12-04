-- Error triage: the Error tickets screen filters by level, source and area, sorts by last seen or by occurrences,
-- resolves many tickets at once, and mutes an area (or one code in it).
--
-- A mute is for a failure that is known and accepted (a third party's outage, a browser extension's noise): its
-- tickets keep recording every event, but they don't alert, don't count in the header's badge or the digest, and the
-- list hides them unless asked. A mute names an area, or an area and a code; it matches tickets present and future.

create table public.error_mutes (
  id bigint generated always as identity primary key,
  area text not null check (char_length(area) between 1 and 120),
  -- Null mutes the whole area.
  code text check (code is null or char_length(code) between 1 and 60),
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now()
);

create unique index error_mutes_key on public.error_mutes (area, coalesce(code, ''));

alter table public.error_mutes enable row level security;
revoke all on public.error_mutes from anon, authenticated;
grant all on public.error_mutes to service_role;

-- Whether a ticket's area and code are muted. Used by the functions below; no API role calls it.
create function public.error_ticket_muted(p_area text, p_code text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.error_mutes m
    where m.area = p_area and (m.code is null or m.code = p_code)
  );
$$;

revoke all on function public.error_ticket_muted(text, text) from public, anon, authenticated;

-- === The list: filters, sort, and whether each ticket is muted ===

drop function public.admin_list_error_tickets(boolean, integer, integer);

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
  p_limit integer default 25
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
  )
  select l.id, l.level, l.source, l.area, l.code, l.message, l.page_path, l.occurrences,
    -- Distinct signed-in accounts among the events kept: a floor, since older events are dropped.
    (select count(distinct e.user_id)::integer from public.error_events e where e.ticket_id = l.id),
    l.first_seen_at, l.last_seen_at, l.recurrence_of, l.resolved_at, l.is_muted,
    count(*) over () as total_count
  from listed l
  where case coalesce(p_muted, 'hide') when 'only' then l.is_muted when 'all' then true else not l.is_muted end
  order by case when v_by_count then l.occurrences end desc nulls last, l.last_seen_at desc, l.id desc
  offset v_offset
  limit v_limit;
end;
$$;

revoke execute on function public.admin_list_error_tickets(boolean, text, text, text, text, text, integer, integer) from public, anon;
grant execute on function public.admin_list_error_tickets(boolean, text, text, text, text, text, integer, integer) to authenticated, service_role;

-- The areas with open tickets, for the area filter and the mute controls: how many open, and whether the whole area
-- is muted.
create function public.admin_error_areas()
returns table (area text, open_count integer, muted boolean)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform public.require_platform_admin();
  return query
  select t.area, count(*)::integer,
         exists (select 1 from public.error_mutes m where m.area = t.area and m.code is null)
  from public.error_tickets t
  where t.resolved_at is null
  group by t.area
  order by count(*) desc, t.area;
end;
$$;

revoke execute on function public.admin_error_areas() from public, anon;
grant execute on function public.admin_error_areas() to authenticated, service_role;

-- === Mutes ===

create function public.admin_list_error_mutes()
returns table (id bigint, area text, code text, created_at timestamptz, created_by_email text, open_count integer)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform public.require_platform_admin();
  return query
  select m.id, m.area, m.code, m.created_at, u.email::text,
         (select count(*)::integer from public.error_tickets t
          where t.resolved_at is null and t.area = m.area and (m.code is null or t.code = m.code))
  from public.error_mutes m
  left join auth.users u on u.id = m.created_by
  order by m.area, m.code nulls first;
end;
$$;

revoke execute on function public.admin_list_error_mutes() from public, anon;
grant execute on function public.admin_list_error_mutes() to authenticated, service_role;

-- Mutes an area, or one code in it. Muting what is already muted changes nothing and writes no row. Returns the
-- mute's id.
create function public.admin_mute_errors(p_area text, p_code text default null)
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := public.require_platform_admin();
  v_area text := nullif(trim(coalesce(p_area, '')), '');
  v_code text := nullif(trim(coalesce(p_code, '')), '');
  v_id bigint;
begin
  if v_area is null or char_length(v_area) > 120 then
    raise exception 'Name the area to mute.' using errcode = 'check_violation';
  end if;
  if v_code is not null and char_length(v_code) > 60 then
    raise exception 'That code is too long.' using errcode = 'check_violation';
  end if;

  insert into public.error_mutes (area, code, created_by)
  values (v_area, v_code, v_actor)
  on conflict (area, coalesce(code, '')) do nothing
  returning id into v_id;

  if v_id is null then
    select m.id into v_id from public.error_mutes m where m.area = v_area and m.code is not distinct from v_code;
    return v_id;
  end if;

  insert into public.audit_log (actor, action, payload)
  values (v_actor, 'admin.error_mute', jsonb_build_object('mute_id', v_id, 'area', v_area, 'code', v_code));
  return v_id;
end;
$$;

revoke execute on function public.admin_mute_errors(text, text) from public, anon;
grant execute on function public.admin_mute_errors(text, text) to authenticated, service_role;

create function public.admin_unmute_errors(p_id bigint)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := public.require_platform_admin();
  v_mute public.error_mutes;
begin
  delete from public.error_mutes m where m.id = p_id returning m.* into v_mute;
  if v_mute.id is null then
    raise exception 'No such mute.' using errcode = 'no_data_found';
  end if;
  insert into public.audit_log (actor, action, payload)
  values (v_actor, 'admin.error_unmute', jsonb_build_object('mute_id', p_id, 'area', v_mute.area, 'code', v_mute.code));
end;
$$;

revoke execute on function public.admin_unmute_errors(bigint) from public, anon;
grant execute on function public.admin_unmute_errors(bigint) to authenticated, service_role;

-- === Bulk resolve ===

-- Resolves every open ticket among p_ids (at most 200) in one statement, one audit row per ticket it changed, as
-- admin_set_error_ticket_resolved writes for one. Returns how many it resolved.
create function public.admin_resolve_error_tickets(p_ids bigint[])
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  -- 200: the longest page the list returns, so "select all" on any page fits.
  c_max_ids constant integer := 200;
  v_actor uuid := public.require_platform_admin();
  v_count integer;
begin
  if coalesce(cardinality(p_ids), 0) = 0 then
    return 0;
  end if;
  if cardinality(p_ids) > c_max_ids then
    raise exception 'Resolve at most % tickets at once.', c_max_ids using errcode = 'check_violation';
  end if;

  with resolved as (
    update public.error_tickets t
    set resolved_at = now(), resolved_by = v_actor
    where t.id = any (p_ids) and t.resolved_at is null
    returning t.id
  ),
  logged as (
    insert into public.audit_log (actor, action, payload)
    select v_actor, 'admin.error_ticket_resolve', jsonb_build_object('ticket_id', r.id, 'bulk', true)
    from resolved r
    returning 1
  )
  select count(*)::integer into v_count from logged;
  return v_count;
end;
$$;

revoke execute on function public.admin_resolve_error_tickets(bigint[]) from public, anon;
grant execute on function public.admin_resolve_error_tickets(bigint[]) to authenticated, service_role;

-- === Muted tickets stay out of the badge, the alerts and the digest ===

-- As 20261125000100_error_tickets.sql made it, with muted tickets left out of the errors count.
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
        'errors', (select count(*) from public.error_tickets t where t.resolved_at is null and not public.error_ticket_muted(t.area, t.code))
      )
  end;
$$;

-- As 20261204000300_admin_alerts.sql made it, with muted tickets left out of the new-error alert.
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
    where r.status = 'running' and r.heartbeat_at < now() - v_stuck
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
    where w.heartbeat_at < now() - v_silent
    union all
    -- A new kind of error (warnings wait for the digest), unless its area or code is muted.
    select 'error_ticket', t.id::text, format('New error: %s%s', t.area, coalesce(' · ' || t.code, '')),
           jsonb_build_object('ticketId', t.id, 'message', left(t.message, 300), 'source', t.source,
                              'recurrenceOf', t.recurrence_of, 'page', t.page_path),
           t.first_seen_at
    from public.error_tickets t
    where t.level = 'error' and t.first_seen_at > v_since and t.resolved_at is null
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

-- As 20261204000300_admin_alerts.sql made it, with muted tickets left out of the open counts.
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
    'openErrors', (select count(*) from public.error_tickets t where t.resolved_at is null and not public.error_ticket_muted(t.area, t.code)),
    'openWarnings', (select count(*) from public.error_tickets t
                     where t.resolved_at is null and t.level = 'warning' and not public.error_ticket_muted(t.area, t.code)),
    'failedRuns', (select count(*) from public.sync_runs r
                   where r.status in ('failed', 'failed_sanity', 'abandoned') and r.finished_at > now() - interval '24 hours'),
    'succeededRuns', (select count(*) from public.sync_runs r
                      where r.status = 'succeeded' and r.finished_at > now() - interval '24 hours'),
    'workerLastSeen', (select max(w.heartbeat_at) from public.worker_status w),
    'disabledSources', (select coalesce(jsonb_agg(s.source order by s.source), '[]'::jsonb) from crawl.state s where s.disabled)
  );
$$;
