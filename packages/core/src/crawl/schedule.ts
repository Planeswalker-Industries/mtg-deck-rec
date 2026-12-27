import type { CrawlClaim, CrawlRunOutcome } from './run-state';

/**
 * When the VPS worker starts a source's crawl (apps/worker/src/jobs/serve.ts `dailyCrawls`). The crawl's allowance is
 * the day's (UTC) total, shared by every run that day (supabase/migrations/20261127000400_crawl_daily_budget.sql): a
 * run that failed or was stopped is followed by another with what is left, a few times a day at most.
 */

/** The day's allowance when app_config.<source> has no runMinutes: the crawl's own fallback (policy.go fallbackRunDuration). */
export const DEFAULT_CRAWL_RUN_MINUTES = 360;
/** A failed run's process may still be closing its rows, or the source may be briefly down: wait before trying again. */
export const DEFAULT_CRAWL_RESUME_MINUTES = 10;
/** Three resumes: a source whose run failed four times in one day has a problem another start won't fix today. */
export const DEFAULT_CRAWL_RESUMES_PER_DAY = 3;

const MS_PER_MINUTE = 60_000;

/** One source's crawl today, as the worker reads it. Only runs that held the claim count (a `busy` one did not). */
export interface CrawlDay {
  /** The source's kill switch is on (a block); only a human turns it off. */
  disabled: boolean;
  claim: CrawlClaim;
  /** Seconds the source crawled today (crawl_used_today). */
  usedSeconds: number;
  /** Today's newest run, or null when none ran today. */
  newest: CrawlDayRun | null;
  /** How many of today's runs failed, whatever ended them. */
  failedToday: number;
}

export interface CrawlDayRun {
  outcome: CrawlRunOutcome;
  finishedAt: Date | null;
}

/** Today's runs, newest first, as the schedule reads them: a run that never held the claim is no run of the day's. */
export function crawlDayRuns(runs: readonly CrawlDayRun[]): Pick<CrawlDay, 'newest' | 'failedToday'> {
  const crawled = runs.filter((run) => run.outcome !== 'busy');
  return {
    newest: crawled[0] ?? null,
    failedToday: crawled.filter((run) => run.outcome !== 'open' && run.outcome !== 'succeeded').length,
  };
}

export interface CrawlSchedule {
  /** The first hour (UTC) the day's crawl may start. */
  crawlHourUtc: number;
  /** The day's allowance in seconds (app_config.<source>.runMinutes). */
  budgetSeconds: number;
  /** How long after a failed run ends the next may start. */
  resumeAfterMinutes: number;
  /** How many times a day a failed run is followed by another. */
  resumesPerDay: number;
}

/**
 * Whether to start the source's crawl now. Once the hour has come, with the source on and no live claim: the day's
 * first run, or a resume after today's newest run failed (not throttled), when time is left, it ended at least `resumeAfterMinutes`
 * ago, and fewer than `resumesPerDay` resumes happened (each failed run before the newest was followed by one).
 *
 * A run whose process was killed outright (no SIGTERM) never closes its row, so the newest run stays open. Once its claim
 * is stale it counts as one more failed run and is resumed too; the resume closes it. It has been quiet for the stale
 * limit by then, so it waits for nothing more.
 */
export function shouldStartCrawl(day: CrawlDay, schedule: CrawlSchedule, now: Date): boolean {
  if (now.getUTCHours() < schedule.crawlHourUtc) return false;
  if (day.disabled || day.claim === 'held') return false;
  if (day.newest === null) return true;
  const died = day.newest.outcome === 'open' && day.claim === 'stale';
  // Throttled: the source asked us to slow down, and a new run would start at the base pace. Tomorrow's starts fresh.
  if (!died && day.newest.outcome !== 'failed' && day.newest.outcome !== 'abandoned') return false;
  if (day.usedSeconds >= schedule.budgetSeconds) return false;
  if (died) return day.failedToday + 1 <= schedule.resumesPerDay;
  if (day.newest.finishedAt === null) return false;
  if (now.getTime() - day.newest.finishedAt.getTime() < schedule.resumeAfterMinutes * MS_PER_MINUTE) return false;
  return day.failedToday <= schedule.resumesPerDay;
}
