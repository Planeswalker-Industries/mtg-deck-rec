-- The daily admin email says when hosted is over a limit in docs/data/budgets.json. Until now somebody had to look.
-- As in 20261226000500_error_ticket_origin.sql, with `limits` added.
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
    -- Null: nothing to measure, never a pass. What docs/data/budgets.json limits and one look can tell, under the limits' own ids: the email compares them. The rates
    -- need two snapshots (scripts/data), and stay a check by hand; so does EDHREC's, whose breach fails a run and alerts anyway.
    'limits', (
      select jsonb_build_object(
        'stats-batch-seconds', (select round(avg(extract(epoch from r.finished_at - r.started_at) / ceil((r.metrics ->> 'commanders')::numeric / 50)))
                                from public.sync_runs r
                                where r.job = 'precompute_commanders' and r.status = 'succeeded' and r.started_at > now() - interval '24 hours'
                                  and (r.metrics ->> 'commanders')::numeric > 0),
        'db-size-gb', round(pg_database_size(current_database()) / 1e9, 2),
        'catalog-age-h', a.hours -> 'scryfall_catalog',
        'prices-age-h', a.hours -> 'manapool_prices',
        'scores-age-h', a.hours -> 'precompute_scores',
        'edhrec-age-h', a.hours -> 'edhrec_pages',
        'full-scores-age-h', (select round(extract(epoch from now() - max(r.finished_at)) / 3600, 1) from public.sync_runs r
                              where r.job = 'precompute_scores' and r.status = 'succeeded' and (r.metrics ->> 'full')::int = 1),
        'dirty-queue-age-h', (select coalesce(round(extract(epoch from now() - min(d.queued_at)) / 3600, 1), 0) from corpus.dirty_commanders d),
        'removals-age-h', (select case when bool_and(c.removals_checked_at is not null)
                                       then round(extract(epoch from now() - min(c.removals_checked_at)) / 3600, 1) end
                           from corpus.collate_state c where c.source in ('archidekt', 'topdeck')))
      from (select jsonb_object_agg(j.job, j.h) as hours
            from (select r.job, round(extract(epoch from now() - max(r.finished_at)) / 3600, 1) as h
                  from public.sync_runs r where r.status in ('succeeded', 'skipped_unchanged') group by r.job) j) a)
  );
$$;
