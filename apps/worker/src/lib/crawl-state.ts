import { crawlClaim, DEFAULT_CRAWL_STALE_CLAIM_SECONDS, type CrawlClaim } from '@mtg/core/crawl';
import type { Sql } from './db';

/** A source's crawl.state row as the worker's duties read it. */
export interface CrawlSourceState {
  /** The kill switch's reason, '' when none was recorded; null while the source is on. */
  disabledReason: string | null;
  runningRunId: string | null;
  claim: CrawlClaim;
}

/** The source's switch and claim, or null when the crawl has no row for it. */
export async function crawlSourceState(sql: Sql, source: string): Promise<CrawlSourceState | null> {
  // The claim's age by the database's clock, which wrote it.
  const [row] = await sql<
    { disabled: boolean; disabled_reason: string | null; running_run_id: string | null; claim_age: number | null; stale_after: number }[]
  >`
    select s.disabled, s.disabled_reason, s.running_run_id::text,
           extract(epoch from now() - s.claimed_at)::float8 as claim_age,
           coalesce((select (c.value ->> 'staleClaimSeconds')::int from public.app_config c where c.key = s.source),
                    ${DEFAULT_CRAWL_STALE_CLAIM_SECONDS}) as stale_after
    from crawl.state s where s.source = ${source}
  `;
  if (!row) return null;
  return {
    disabledReason: row.disabled ? (row.disabled_reason ?? '') : null,
    runningRunId: row.running_run_id,
    claim: crawlClaim(row.running_run_id, row.claim_age, row.stale_after),
  };
}
