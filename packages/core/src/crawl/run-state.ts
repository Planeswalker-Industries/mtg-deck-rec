/**
 * What crawl.runs and crawl.state say in several columns, read as one state each. A run closed as `failed` may have
 * crawled nothing (another run held the claim), been told to slow down, or died, and only its error text tells which.
 * These are the only readers of that text outside the database's own functions.
 */

/** crawl.runs.state. */
export type CrawlRunState = 'queued' | 'running' | 'succeeded' | 'failed';

/**
 * How a run stands.
 * - `open`: no process has closed it. It is crawling, or its process died: the source's claim says which.
 * - `busy`: another run held the claim, so this one crawled nothing.
 * - `throttled`: it ended on 429s its backoff couldn't wait out.
 * - `abandoned`: its process died, and a later run closed it.
 */
export type CrawlRunOutcome = 'open' | 'succeeded' | 'busy' | 'throttled' | 'abandoned' | 'failed';

/** The error of a run that found the claim taken (run.go). */
const BUSY_ERROR = 'already running';
/** How a throttled run's error starts (run.go throttledErrorPrefix). */
const THROTTLED_ERROR_PREFIX = 'throttled: ';
/** How the error of a run closed for a dead process starts (crawl_claim, crawl_close_stale_runs). */
const ABANDONED_ERROR_PREFIX = 'abandoned: ';

export function crawlRunOutcome({ state, error }: { state: CrawlRunState; error: string | null }): CrawlRunOutcome {
  if (state === 'succeeded') return 'succeeded';
  if (state !== 'failed') return 'open';
  if (error === BUSY_ERROR) return 'busy';
  if (error?.startsWith(THROTTLED_ERROR_PREFIX)) return 'throttled';
  if (error?.startsWith(ABANDONED_ERROR_PREFIX)) return 'abandoned';
  return 'failed';
}

/**
 * A source's single-flight claim: `free`, `held` by a run that may be crawling, or `stale`, left by a process that died
 * without releasing it. The next run takes a stale claim over, so only a held one keeps a crawl from starting.
 */
export type CrawlClaim = 'free' | 'held' | 'stale';

/** The claim by the rule crawl_claim applies. `ageSeconds`: how long ago it was made; null when that isn't recorded. */
export function crawlClaim(runningRunId: string | number | null, ageSeconds: number | null, staleAfterSeconds: number): CrawlClaim {
  if (runningRunId === null) return 'free';
  return ageSeconds !== null && ageSeconds < staleAfterSeconds ? 'held' : 'stale';
}
