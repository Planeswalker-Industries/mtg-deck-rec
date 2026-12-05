-- Admin alerts that didn't go out are sent again on the next pass. `admin_alerts_collect` and
-- `admin_alerts_claim_digest` record an alert as sent when they return it, before the email is tried; when no admin
-- could be emailed, the server hands the alerts back with `admin_alerts_release`, so they are new again.
--
-- The stuck-run and silent-worker alerts also keep to `lookbackHours` now, as the other kinds already did, so turning
-- alerts on doesn't mail out a run that died a month ago. The lookback (48 hours) stays longer than the daily cron's
-- gap, which is what notices a worker that is down.

-- As 20261204000700_error_triage.sql made it, with lookbackHours applied to stuck runs and silent workers.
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

-- Hands alerts back as unsent, so the next collection returns them again. The server calls it when an email reached
-- no admin; pass ('digest', the UTC date) to release a claimed digest.
create function public.admin_alerts_release(p_kinds text[], p_refs text[])
returns integer
language sql
volatile
security definer
set search_path = ''
as $$
  with released as (
    delete from public.admin_alerts_sent s
    using unnest(p_kinds, p_refs) as x(kind, ref)
    where s.kind = x.kind and s.ref = x.ref
    returning 1
  )
  select count(*)::integer from released;
$$;

revoke all on function public.admin_alerts_release(text[], text[]) from public, anon, authenticated;
grant execute on function public.admin_alerts_release(text[], text[]) to service_role;
