-- Rollback: make public.crawl_finish_run again from 20261127000300_crawl_skip_malformed.sql. No data changes.
--
-- A crawl run's end is written once. A run the stale sweep closed as abandoned stays closed when its process turns out
-- to be alive and finishes later: the summary it sends then changes nothing.

-- As in 20261127000300_crawl_skip_malformed.sql, but only an open run changes.
create or replace function public.crawl_finish_run(p_run_id bigint, p_summary jsonb)
returns void
language sql
security definer
set search_path = ''
as $$
  update crawl.runs set
    state = case when p_summary->>'state' in ('queued', 'running', 'succeeded', 'failed')
                 then p_summary->>'state' else 'failed' end,
    finished_at = now(),
    pages_seen = coalesce((p_summary->>'pages_seen')::int, 0),
    decks_listed = coalesce((p_summary->>'decks_listed')::int, 0),
    decks_fetched = coalesce((p_summary->>'decks_fetched')::int, 0),
    decks_written = coalesce((p_summary->>'decks_written')::int, 0),
    skipped_unchanged = coalesce((p_summary->>'skipped_unchanged')::int, 0),
    skipped_unqualified = coalesce((p_summary->>'skipped_unqualified')::int, 0),
    skipped_missing = coalesce((p_summary->>'skipped_missing')::int, 0),
    skipped_unresolved = coalesce((p_summary->>'skipped_unresolved')::int, 0),
    skipped_malformed = coalesce((p_summary->>'skipped_malformed')::int, 0),
    commanders_visited = coalesce((p_summary->>'commanders_visited')::int, 0),
    throttles = coalesce((p_summary->>'throttles')::int, 0),
    throttled_position = nullif(p_summary->>'throttled_position', ''),
    blocks = coalesce((p_summary->>'blocks')::int, 0),
    error = nullif(p_summary->>'error', '')
  where id = p_run_id
    and state in ('queued', 'running')
    and finished_at is null;
$$;

revoke execute on function public.crawl_finish_run(bigint, jsonb) from public, anon, authenticated;
grant execute on function public.crawl_finish_run(bigint, jsonb) to service_role;
