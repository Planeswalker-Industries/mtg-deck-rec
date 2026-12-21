/**
 * The worker's schedule (`app_config.worker`), shared by the worker that keeps it, the substitutes job, the admin
 * Settings screen that edits it and the admin home that shows when each duty runs next, and the duties an admin may ask
 * it to run now (`public.worker_requests`).
 */

import { z } from 'zod';
import { DEFAULT_CRAWL_RESUME_MINUTES, DEFAULT_CRAWL_RESUMES_PER_DAY } from '../crawl/schedule';

const HOURS_PER_DAY = 24;
const MINUTES_PER_HOUR = 60;
const LAST_HOUR_UTC = HOURS_PER_DAY - 1;
/** A day in seconds: the longest pause between passes worth allowing. */
const MAX_POLL_SECONDS = 86_400;
/** A month in hours: the slowest worker cadence worth naming in hours. */
const MAX_HOURS = 720;
/** A year in days: no duty waits longer between runs. */
const MAX_DAYS = 365;
/** Card Kingdom asks that its price list be downloaded at most once an hour, so no setting syncs store prices faster. */
export const MIN_STORE_PRICES_MINUTES = 60;
/**
 * Scryfall's set type for printings no deck plays: Collectors' Edition, 30th Anniversary, World Championship decks and
 * other gold-bordered or not-tournament-legal copies. A card's cheapest price never comes from one (owner, 2026-12-20).
 */
export const MEMORABILIA_SET_TYPE = 'memorabilia';

const int = (min: number, max: number) => z.int().min(min).max(max);
const hourUtc = int(0, LAST_HOUR_UTC);
const days = int(1, MAX_DAYS);

const workerScheduleFields = z.object({
  /** Seconds between passes while there is nothing to do. */
  pollSeconds: int(1, MAX_POLL_SECONDS),
  crawlHourUtc: hourUtc,
  crawlSources: z
    .array(z.string().regex(/^[a-z]+$/, 'A source is its lower-case name, like archidekt.'))
    .refine((list) => new Set(list).size === list.length, 'Name each source once.'),
  collateEveryMinutes: int(1, MAX_HOURS * MINUTES_PER_HOUR),
  baselineHourUtc: hourUtc,
  edhrecEveryDays: days,
  topdeckEveryDays: days,
  /** Minutes between store price syncs (Mana Pool, Card Kingdom), each store timed from its own last run. */
  storePricesEveryMinutes: int(MIN_STORE_PRICES_MINUTES, MAX_HOURS * MINUTES_PER_HOUR),
  globalPairsEveryDays: days,
  retryHours: int(1, MAX_HOURS),
  /** After a failed crawl run, wait this long before starting another with what is left of the day. */
  crawlResumeMinutes: int(1, HOURS_PER_DAY * MINUTES_PER_HOUR),
  /** Follow a failed crawl run with another at most this many times a day. */
  crawlResumesPerDay: int(0, HOURS_PER_DAY),
  /** Days before an unchanged substitute list is rebuilt anyway (apps/worker precompute-substitutes.ts). */
  substitutesRebuildDays: days,
});

/**
 * What a stored `app_config.worker` value must pass (the admin Settings screen checks an edit against it). Every key is
 * optional, since each has a default; a key it doesn't name is kept by the editor and ignored by the worker.
 */
export const workerScheduleSchema = workerScheduleFields.partial();

/** app_config.worker with every default filled in; every value has one, so a missing key never stops the worker. */
export type WorkerSchedule = z.infer<typeof workerScheduleFields>;

/** A stored app_config.worker value as the worker reads it: any key may be missing, or null. */
export type StoredWorkerSchedule = { [K in keyof WorkerSchedule]?: WorkerSchedule[K] | null };

export const DEFAULT_WORKER_SCHEDULE: WorkerSchedule = {
  pollSeconds: 5,
  // 3 AM EST (owner, 2026-11-23): the 6-hour run ends before the working day, when merges redeploy the crawl host.
  crawlHourUtc: 8,
  crawlSources: ['archidekt'],
  collateEveryMinutes: 30,
  baselineHourUtc: 4,
  edhrecEveryDays: 7,
  // Weekly (owner, 2026-12-02): each run re-reads TopDeck's last `resyncDays`, and Run now covers an urgent event.
  topdeckEveryDays: 7,
  // Hourly: as often as Card Kingdom allows, and Mana Pool's export is usually under an hour old.
  storePricesEveryMinutes: 60,
  globalPairsEveryDays: 7,
  retryHours: 6,
  crawlResumeMinutes: DEFAULT_CRAWL_RESUME_MINUTES,
  crawlResumesPerDay: DEFAULT_CRAWL_RESUMES_PER_DAY,
  // What a rebuild of an unchanged list catches moves little (owner, 2026-11-19; migration 20261119000100).
  substitutesRebuildDays: 60,
};

/**
 * The schedule a stored app_config.worker value gives: each value it sets, and the default for each key it leaves out
 * or sets to null. It doesn't check bounds: the admin Settings screen refuses a value `workerScheduleSchema` refuses.
 */
export function workerSchedule(stored: StoredWorkerSchedule | null | undefined): WorkerSchedule {
  const schedule: Record<string, unknown> = { ...DEFAULT_WORKER_SCHEDULE };
  for (const [key, value] of Object.entries(stored ?? {})) {
    if (value !== null && value !== undefined) schedule[key] = value;
  }
  return schedule as WorkerSchedule;
}

/** The worker's own duties an admin can ask for; a crawl source's run is `crawl:<source>` (crawlDuty). */
export const WORKER_DUTIES = ['collate', 'baseline', 'scores', 'global_pairs', 'edhrec', 'topdeck'] as const;
export type WorkerDuty = (typeof WORKER_DUTIES)[number];

const CRAWL_DUTY_PREFIX = 'crawl:';
/** Matching worker_requests.duty's check. */
export const WORKER_REQUEST_DUTY = /^(collate|baseline|scores|global_pairs|edhrec|topdeck|crawl:[a-z]+)$/;

export const crawlDuty = (source: string): string => `${CRAWL_DUTY_PREFIX}${source}`;

/** The source a `crawl:<source>` duty names, or null for any other duty. */
export function crawlDutySource(duty: string): string | null {
  return duty.startsWith(CRAWL_DUTY_PREFIX) ? duty.slice(CRAWL_DUTY_PREFIX.length) : null;
}

/**
 * When a duty runs next on its own: at a time, already due (the worker takes it on its next pass), every few minutes,
 * whenever the scoring settings change, or never (a crawl source switched off or left out of the schedule). A due
 * duty says since when, so a duty the worker hasn't reached for days reads as late rather than as "now"; `since` is
 * null for a duty that has never run.
 */
export type NextRun =
  | { kind: 'at'; at: string }
  | { kind: 'due'; since: string | null }
  | { kind: 'every'; minutes: number }
  | { kind: 'onChange' }
  | { kind: 'off' };

/** The facts `admin_worker_schedule()` returns, which the next runs are worked out from. */
export interface WorkerScheduleFacts {
  schedule: Partial<WorkerSchedule>;
  /** By sync job: the newest run's start and the newest successful run's start. */
  jobs: Partial<Record<string, { lastStartedAt: string | null; lastSucceededAt: string | null }>>;
  crawls: Partial<Record<string, { disabled: boolean; lastStartedAt: string | null }>>;
  /** TopDeck is switched off while `app_config.topdeck.disabledReason` is set; absent reads as on. */
  topdeck?: { disabled: boolean };
}

const MS_PER_HOUR = 3_600_000;
const MS_PER_DAY = 24 * MS_PER_HOUR;

function at(ms: number, now: number): NextRun {
  const iso = new Date(ms).toISOString();
  return ms <= now ? { kind: 'due', since: iso } : { kind: 'at', at: iso };
}

const startOfUtcDay = (ms: number) => {
  const day = new Date(ms);
  return Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate());
};

/**
 * A once-a-day duty (the crawl, the baseline): it starts at `hourUtc` unless a run already started that UTC day. As
 * the worker decides it, so a run started by hand earlier in the day counts as the day's. Once the hour has passed,
 * missed days make it due since the first slot after the last start, not since today's.
 */
export function nextDailyRun(hourUtc: number, lastStartedAt: string | null, now: number): NextRun {
  const startOfDay = startOfUtcDay(now);
  const todayAt = startOfDay + hourUtc * MS_PER_HOUR;
  if (lastStartedAt === null) return todayAt <= now ? { kind: 'due', since: null } : at(todayAt, now);
  const lastStarted = Date.parse(lastStartedAt);
  if (lastStarted >= startOfDay) return at(todayAt + MS_PER_DAY, now);
  // The worker waits for the hour every day, so before it the duty is not yet due, however many days were missed.
  if (todayAt > now) return at(todayAt, now);
  return at(startOfUtcDay(lastStarted) + MS_PER_DAY + hourUtc * MS_PER_HOUR, now);
}

/**
 * A duty every few days (EDHREC, TopDeck, the corpus's card pairs): due once none succeeded within `everyDays` and none started
 * within `retryHours`, so a failed run is tried again after the retry window.
 */
export function nextIntervalRun(
  everyDays: number,
  retryHours: number,
  lastSucceededAt: string | null,
  lastStartedAt: string | null,
  now: number,
): NextRun {
  if (lastSucceededAt === null && lastStartedAt === null) return { kind: 'due', since: null };
  const afterSuccess = lastSucceededAt === null ? -Infinity : Date.parse(lastSucceededAt) + everyDays * MS_PER_DAY;
  const afterStart = lastStartedAt === null ? -Infinity : Date.parse(lastStartedAt) + retryHours * MS_PER_HOUR;
  return at(Math.max(afterSuccess, afterStart), now);
}

/** When each worker duty, and each crawl source, runs next on its own. */
export function nextWorkerRuns(
  facts: WorkerScheduleFacts,
  now: number,
): { duties: Record<WorkerDuty, NextRun>; crawls: Record<string, NextRun> } {
  const schedule = workerSchedule(facts.schedule);
  const job = (name: string) => facts.jobs[name] ?? { lastStartedAt: null, lastSucceededAt: null };
  const crawls: Record<string, NextRun> = {};
  for (const [source, crawl] of Object.entries(facts.crawls)) {
    if (!crawl) continue;
    crawls[source] =
      crawl.disabled || !schedule.crawlSources.includes(source)
        ? { kind: 'off' }
        : nextDailyRun(schedule.crawlHourUtc, crawl.lastStartedAt, now);
  }
  return {
    duties: {
      // The worker counts the half hour from its own last pass, which a restart resets: "every 30 min" is the honest
      // answer, not a time.
      collate: { kind: 'every', minutes: schedule.collateEveryMinutes },
      baseline: nextDailyRun(schedule.baselineHourUtc, job('precompute_baseline').lastStartedAt, now),
      scores: { kind: 'onChange' },
      global_pairs: nextIntervalRun(
        schedule.globalPairsEveryDays,
        schedule.retryHours,
        job('precompute_global_pairs').lastSucceededAt,
        job('precompute_global_pairs').lastStartedAt,
        now,
      ),
      edhrec: nextIntervalRun(
        schedule.edhrecEveryDays,
        schedule.retryHours,
        job('edhrec_pages').lastSucceededAt,
        job('edhrec_pages').lastStartedAt,
        now,
      ),
      topdeck: facts.topdeck?.disabled
        ? { kind: 'off' }
        : nextIntervalRun(
            schedule.topdeckEveryDays,
            schedule.retryHours,
            job('topdeck_entries').lastSucceededAt,
            job('topdeck_entries').lastStartedAt,
            now,
          ),
    },
    crawls,
  };
}
