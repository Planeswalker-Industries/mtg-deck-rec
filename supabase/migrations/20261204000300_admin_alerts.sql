-- Alerts for platform admins (email): something failed, stuck, switched itself off, or arrived in an inbox. Before
-- this, nothing told anyone; the admin area had to be opened to find out.
--
-- The web app sends the email (it holds the email provider's key); the worker asks it to on every pass and a daily
-- cron asks as a fallback, so a dead worker is itself noticed. Each thing alerts once: `admin_alerts_sent` keys it by
-- kind and reference, and `admin_alerts_collect` returns only the rows it inserted. Everything here is service_role
-- only: admins' addresses are read by the server, which emails them, and no API role reaches it.

insert into public.app_config (key, value, is_public)
values (
  'admin_alerts',
  jsonb_build_object(
    -- Off turns every alert and the digest off, without a deploy.
    'enabled', true,
    -- The daily digest goes out on the first pass after this hour (UTC): 13:00 is 8 AM US Eastern.
    'digestHourUtc', 13,
    -- A run still "running" with no heartbeat for this long has lost its worker (the worker heartbeats every few minutes).
    'stuckAfterMinutes', 45,
    -- The worker checks in every pass; this long without one means it is down.
    'workerSilentMinutes', 30,
    -- How far back a first collection looks, so turning alerts on doesn't mail out a month of history.
    'lookbackHours', 48
  ),
  false
)
on conflict (key) do nothing;

create table public.admin_alerts_sent (
  kind text not null,
  ref text not null,
  sent_at timestamptz not null default now(),
  primary key (kind, ref)
);

alter table public.admin_alerts_sent enable row level security;
revoke all on public.admin_alerts_sent from anon, authenticated;
grant all on public.admin_alerts_sent to service_role;

-- Every alertable thing that hasn't been alerted yet, recorded as sent in the same statement. Returns one row per new
-- alert: its kind, its reference, a one-line title and a few facts for the email.
create function public.admin_alerts_collect()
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
    -- A new kind of error (warnings wait for the digest).
    select 'error_ticket', t.id::text, format('New error: %s%s', t.area, coalesce(' · ' || t.code, '')),
           jsonb_build_object('ticketId', t.id, 'message', left(t.message, 300), 'source', t.source,
                              'recurrenceOf', t.recurrence_of, 'page', t.page_path),
           t.first_seen_at
    from public.error_tickets t
    where t.level = 'error' and t.first_seen_at > v_since and t.resolved_at is null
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

-- Claims today's digest: true on the first call after digestHourUtc each UTC day, false otherwise (and when alerts are
-- off), so two callers at once send one digest.
create function public.admin_alerts_claim_digest()
returns boolean
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_config jsonb := coalesce((select c.value from public.app_config c where c.key = 'admin_alerts'), '{}'::jsonb);
  v_hour integer := coalesce((v_config->>'digestHourUtc')::integer, 13);
  v_today text := to_char(now() at time zone 'UTC', 'YYYY-MM-DD');
begin
  if not coalesce((v_config->>'enabled')::boolean, true) or extract(hour from now() at time zone 'UTC') < v_hour then
    return false;
  end if;
  insert into public.admin_alerts_sent (kind, ref) values ('digest', v_today) on conflict do nothing;
  return found;
end;
$$;

-- The digest's numbers: the last 24 hours on the site, what is open in the inboxes, and the worker's health.
create function public.admin_alerts_digest()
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
    'openErrors', (select count(*) from public.error_tickets t where t.resolved_at is null),
    'openWarnings', (select count(*) from public.error_tickets t where t.resolved_at is null and t.level = 'warning'),
    'failedRuns', (select count(*) from public.sync_runs r
                   where r.status in ('failed', 'failed_sanity', 'abandoned') and r.finished_at > now() - interval '24 hours'),
    'succeededRuns', (select count(*) from public.sync_runs r
                      where r.status = 'succeeded' and r.finished_at > now() - interval '24 hours'),
    'workerLastSeen', (select max(w.heartbeat_at) from public.worker_status w),
    'disabledSources', (select coalesce(jsonb_agg(s.source order by s.source), '[]'::jsonb) from crawl.state s where s.disabled)
  );
$$;

-- Where alerts go: every platform admin with a confirmed address who isn't banned.
create function public.admin_alerts_recipients()
returns setof text
language sql
stable
security definer
set search_path = ''
as $$
  select u.email::text
  from public.platform_admins a
  join auth.users u on u.id = a.user_id
  where u.deleted_at is null
    and u.email is not null
    and u.email_confirmed_at is not null
    and (u.banned_until is null or u.banned_until < now())
  order by u.email;
$$;

revoke all on function public.admin_alerts_collect() from public, anon, authenticated;
revoke all on function public.admin_alerts_claim_digest() from public, anon, authenticated;
revoke all on function public.admin_alerts_digest() from public, anon, authenticated;
revoke all on function public.admin_alerts_recipients() from public, anon, authenticated;
grant execute on function public.admin_alerts_collect() to service_role;
grant execute on function public.admin_alerts_claim_digest() to service_role;
grant execute on function public.admin_alerts_digest() to service_role;
grant execute on function public.admin_alerts_recipients() to service_role;
