-- A copy outside Supabase of what nothing could rebuild (apps/worker/src/jobs/backup.ts, deploy/RECOVERY.md).
--
-- Nothing is sent anywhere until app_config.backup says enabled, which is the owner's to set.

alter type public.sync_job add value if not exists 'player_backup';

insert into public.app_config (key, value, is_public)
values ('backup', '{"enabled": false, "hourUtc": 3, "lateAfterHours": 30}', false)
on conflict (key) do nothing;

-- Every account deleted, by its owner or by an admin. A restore brings back accounts deleted since its copy was taken, so
-- the worker stores each of these outside within minutes, and the restore deletes them again. An id and a time, nothing
-- that says who it was, for 40 days: no copy is kept longer than 35.
create table public.account_deletions (
  user_id uuid primary key,
  deleted_at timestamptz not null default now(),
  stored_at timestamptz
);
comment on table public.account_deletions is
  'Accounts deleted, for a restore to delete again. Written by handle_deleted_user.';
comment on column public.account_deletions.stored_at is 'When the worker stored it outside Supabase; null while it waits.';
create index account_deletions_waiting on public.account_deletions (deleted_at) where stored_at is null;
alter table public.account_deletions enable row level security;
revoke all on public.account_deletions from public, anon, authenticated;
grant select, insert, update on public.account_deletions to service_role;

insert into public.account_deletions (user_id, deleted_at)
select (a.payload ->> 'user_id')::uuid, max(a.created_at)
from public.audit_log a
where a.action in ('account.delete_self', 'admin.delete_user') and a.created_at > now() - interval '40 days' and a.payload ->> 'user_id' is not null
  and not exists (select 1 from auth.users u where u.id = (a.payload ->> 'user_id')::uuid)
group by 1
on conflict (user_id) do nothing;

-- As in 20261007000100_review_fixes.sql, and the deletion is written down.
create or replace function public.handle_deleted_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_key text := 'x:' || gen_random_uuid()::text;
begin
  insert into public.account_deletions (user_id) values (old.id) on conflict (user_id) do nothing;
  update public.swap_votes
  set voter_key = v_key, user_id = null
  where voter_key = 'u:' || old.id::text or user_id = old.id;
  update public.rec_events
  set voter_key = v_key, user_id = null
  where user_id = old.id;
  return old;
end;
$$;

-- As in 20261228000100_crawl_new_decks.sql, with one more kind: backup_late.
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
  -- The backup outside Supabase (apps/worker/src/jobs/backup.ts): off until its row says enabled.
  v_backup constant jsonb := coalesce((select c.value from public.app_config c where c.key = 'backup' and (c.value->>'enabled')::boolean), 'null'::jsonb);
  v_backup_late constant interval := make_interval(hours => coalesce((v_backup->>'lateAfterHours')::integer, 30));
  v_worker constant jsonb := coalesce((select c.value from public.app_config c where c.key = 'worker'), '{}'::jsonb);
  v_crawl_hour constant interval := make_interval(hours => coalesce((v_worker->>'crawlHourUtc')::integer, 5));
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
    -- No copy of the players' data has been stored for lateAfterHours, or an account deletion has waited as long as six
    -- hours to be: a restore would bring that account back. Keyed by the day, so it repeats daily until it is put right.
    select 'backup_late', format('%s:%s', b.what, to_char(now() at time zone 'utc', 'YYYY-MM-DD')), b.title,
           jsonb_build_object('since', b.since), now()
    from (
      select 'copy' as what, 'No backup of player data in ' || floor(extract(epoch from now() - x.since) / 3600) || ' hours' as title, x.since
      from (
        select coalesce(
          (select max(r.finished_at) from public.sync_runs r where r.job::text = 'player_backup' and r.metrics ? 'bytes'),
          (select c.updated_at from public.app_config c where c.key = 'backup')) as since
      ) x
      where x.since < now() - v_backup_late
      union all
      select 'deletions', 'Account deletions not stored outside: ' || count(*), min(d.deleted_at)
      from public.account_deletions d where d.stored_at is null
      having min(d.deleted_at) < now() - interval '6 hours'
    ) b
    where v_backup <> 'null'::jsonb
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

-- As in 20261226000500_error_ticket_origin.sql, with the receipt of each copy stored since the last digest. The email is then a
-- record of what the copies are, kept apart from the database, the worker and Backblaze: a restore checks a copy against it.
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
    'disabledSources', (select coalesce(jsonb_agg(s.source order by s.source), '[]'::jsonb) from crawl.state s where s.disabled),
    'backups', (select jsonb_agg(r.metrics ->> 'receipt' order by r.id) from public.sync_runs r
                where r.job::text = 'player_backup' and r.metrics ? 'receipt' and r.finished_at > now() - interval '25 hours')
  );
$$;
