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
  // Midnight EST (owner, 2026-12-28): the 6-hour run ends before the working day, when merges redeploy the crawl host.
  crawlHourUtc: 5,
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

/** The jobs the worker runs beside its loop, true while one can't be started: a pass can find them still going. */
export interface BackgroundJobs {
  edhrec: boolean;
  topdeck: boolean;
  globalPairs: boolean;
  ease: boolean;
}

/**
 * The duties whose Run now stays waiting this pass, because the worker couldn't start them: an ask taken while its job
 * runs would be lost. The corpus's card pairs share one slot with the EASE models, so they wait for either.
 */
export function dutiesThatWait(busy: BackgroundJobs): WorkerDuty[] {
  const waits: WorkerDuty[] = [];
  if (busy.edhrec) waits.push('edhrec');
  if (busy.topdeck) waits.push('topdeck');
  if (busy.globalPairs || busy.ease) waits.push('global_pairs');
  return waits;
}

const CRAWL_DUTY_PREFIX = 'crawl:';
/** Matching worker_requests.duty's check. */
export const WORKER_REQUEST_DUTY = /^(collate|baseline|scores|global_pairs|edhrec|topdeck|crawl:[a-z]+)$/;

export const crawlDuty = (source: string): string => `${CRAWL_DUTY_PREFIX}${source}`;

/** The source a `crawl:<source>` duty names, or null for any other duty. */
export function crawlDutySource(duty: string): string | null {
  return duty.startsWith(CRAWL_DUTY_PREFIX) ? duty.slice(CRAWL_DUTY_PREFIX.length) : null;
}

/**
 * The outside sources a refusal switches off and an admin switches back on (`admin_enable_source`, which holds the same
 * list). Moxfield isn't one: it stays off.
 */
export const SWITCHABLE_SOURCES = ['archidekt', 'topdeck', 'edhrec', 'manapool', 'cardkingdom'] as const;
export type SwitchableSource = (typeof SWITCHABLE_SOURCES)[number];

/**
 * When a duty runs next on its own: at a time, already due (the worker takes it on its next pass), every few minutes,
 * whenever the scoring settings change, or never (a source switched off, or a crawl left out of the schedule). A due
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
  /** `lastStartedAt` leaves out a run refused as "already running", as the worker does. `running`: a live claim is held. */
  crawls: Partial<Record<string, { disabled: boolean; lastStartedAt: string | null; running?: boolean; disabledAt?: string | null }>>;
  /** TopDeck is switched off while `app_config.topdeck.disabledReason` is set; absent reads as on. */
  topdeck?: { disabled: boolean };
  // Absent from a database without 20261226000700_admin_alarms.sql, as `running` is: the alarms then raise nothing.
  /** The serving worker's last check-in; null when none ever checked in. */
  workerSeenAt?: string | null;
  /** `app_config.admin_alerts.workerSilentMinutes`: past this without a check-in the worker counts as down. */
  silentMinutes?: number;
  /** By daily card sync job: its newest run's start, whatever came of it; null when it never ran. */
  dailySync?: Partial<Record<string, string | null>>;
  /** Why a refusal switched off each of `edhrec`, `manapool` and `cardkingdom`; null while it is on. */
  switchedOff?: Partial<Record<string, string | null>>;
  // Absent from a database without 20261226000800_admin_enable_source.sql, as a crawl's `disabledAt` is.
  /** When a person last switched each source back on: what fell due before that was not missed. */
  switchedOnAt?: Partial<Record<string, string>>;
}

const MS_PER_MINUTE = 60_000;
const MS_PER_HOUR = MINUTES_PER_HOUR * MS_PER_MINUTE;
const MS_PER_DAY = 24 * MS_PER_HOUR;

/**
 * How long a duty the worker's loop waits on may go without progress before the worker counts it stuck and restarts. Only
 * the full scores report progress (they passed 30 min on 2026-12-29); for the rest it is their whole run. On hosted, the
 * longest that finished in the 30 days to 2026-11-20 was a card pairs pass at 11 min (commander stats 8 min 40 s, scores
 * 7 min 15 s), while a stuck card pairs pass held the loop for 7 h 38 min. Nearly three times the longest leaves room for
 * a bigger corpus. EDHREC and the corpus's card pairs run beside the loop and are not held to it.
 */
export const STUCK_DUTY_MINUTES = 30;

/** How long a deck lookup may take, counted from its start (`app_config.commander_requests`). */
export interface LookupLimits {
  /** For the crawl to reach its commander. */
  visitTimeoutMinutes: number;
  /** After that, for the stats to be rebuilt from its decks; a rebuild that fails is tried again until then. */
  rebuildTimeoutMinutes: number;
}

/** Whether a deck lookup has waited too long for what it waits on: the crawl's visit, or the rebuild after it. */
export function lookupTimedOut(status: 'collecting' | 'aggregating', startedAt: Date, limits: LookupLimits, now: number): boolean {
  const minutes = limits.visitTimeoutMinutes + (status === 'aggregating' ? limits.rebuildTimeoutMinutes : 0);
  return now - startedAt.getTime() > minutes * MS_PER_MINUTE;
}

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

/** A source's next run counted from its switch-on: what fell due while it was off is due since then, not late by weeks. */
function sinceSwitchedOn(next: NextRun, switchedOnAt: string | undefined): NextRun {
  if (next.kind !== 'due' || next.since === null || switchedOnAt === undefined) return next;
  return Date.parse(switchedOnAt) > Date.parse(next.since) ? { kind: 'due', since: switchedOnAt } : next;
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
        : sinceSwitchedOn(nextDailyRun(schedule.crawlHourUtc, crawl.lastStartedAt, now), facts.switchedOnAt?.[source]);
  }
  const everyFewDays = (source: SwitchableSource, name: string, everyDays: number, off: boolean): NextRun =>
    off
      ? { kind: 'off' }
      : sinceSwitchedOn(
          nextIntervalRun(everyDays, schedule.retryHours, job(name).lastSucceededAt, job(name).lastStartedAt, now),
          facts.switchedOnAt?.[source],
        );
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
      edhrec: everyFewDays('edhrec', 'edhrec_pages', schedule.edhrecEveryDays, Boolean(facts.switchedOff?.edhrec)),
      topdeck: everyFewDays('topdeck', 'topdeck_entries', schedule.topdeckEveryDays, Boolean(facts.topdeck?.disabled)),
    },
    crawls,
  };
}

/** When a switched-off source would run next were it switched on at `now`, for the question before the switch. */
export function nextRunOnceOn(facts: WorkerScheduleFacts, source: SwitchableSource, now: number): NextRun {
  const schedule = workerSchedule(facts.schedule);
  if (source === 'manapool' || source === 'cardkingdom') return { kind: 'every', minutes: schedule.storePricesEveryMinutes };
  const crawl = facts.crawls[source];
  const next = nextWorkerRuns(
    {
      ...facts,
      crawls: crawl ? { ...facts.crawls, [source]: { ...crawl, disabled: false } } : facts.crawls,
      ...(facts.topdeck ? { topdeck: { disabled: false } } : {}),
      switchedOff: { ...facts.switchedOff, edhrec: null },
      switchedOnAt: { ...facts.switchedOnAt, [source]: new Date(now).toISOString() },
    },
    now,
  );
  if (source === 'edhrec' || source === 'topdeck') return next.duties[source];
  const scheduled = next.crawls[source] ?? { kind: 'off' };
  // Refused during a run of today's, which failed: the worker follows it with another the same day (shouldStartCrawl).
  if (scheduled.kind === 'at' && crawl?.disabledAt && crawl.lastStartedAt && schedule.crawlResumesPerDay > 0) {
    const refused = Date.parse(crawl.disabledAt);
    const started = Date.parse(crawl.lastStartedAt);
    if (started >= startOfUtcDay(now) && refused >= started) {
      const hour = startOfUtcDay(now) + schedule.crawlHourUtc * MS_PER_HOUR;
      return at(Math.max(hour, refused + schedule.crawlResumeMinutes * MS_PER_MINUTE), now);
    }
  }
  return scheduled;
}

/**
 * What stopped. The panel shows these, and `admin_alerts_collect` decides the late crawl's and the late sync's emails by
 * the same rules in SQL (scripts/check-rules.mjs holds the numbers and the job list equal). All judge what was read at
 * `now`, and none raises anything for what this database can't tell.
 */

/**
 * How long past its time a duty may start before it reads as late. The worker takes one duty at a time, and a collation
 * or a baseline ahead of it takes minutes; an hour behind means the worker isn't reaching it.
 */
export const LATE_AFTER_HOURS = 1;
/**
 * How long a daily card sync may go without starting. GitHub starts it hours after its cron and never at the same time:
 * hosted's longest gap in the 30 days to 2026-12-26 was 32 h 37 min, with nothing wrong. 42 is nine hours over that, and
 * still short of two days.
 */
export const DAILY_SYNC_LATE_HOURS = 42;
/** One daily sync's jobs start within this of each other: its workflow is cut off after two hours. */
export const DAILY_SYNC_RUN_HOURS = 2;
/** The jobs of the daily card sync (.github/workflows/sync.yml), in the order it runs them. */
export const DAILY_SYNC_JOBS = ['scryfall_catalog', 'scryfall_printings', 'oracle_tags', 'spellbook_combos'] as const;
export type DailySyncJob = (typeof DAILY_SYNC_JOBS)[number];

/** Since when a due duty is late, or null while it is within the grace (or has never run, so has no slot). */
export function lateSince(next: NextRun | undefined, now: number): string | null {
  if (next?.kind !== 'due' || next.since === null) return null;
  return now - Date.parse(next.since) > LATE_AFTER_HOURS * MS_PER_HOUR ? next.since : null;
}

/** The worker's last check-in once it has been quiet for too long, or null while it is up (or never checked in here). */
export function workerQuietSince(facts: WorkerScheduleFacts, now: number): string | null {
  const { workerSeenAt, silentMinutes } = facts;
  if (!workerSeenAt || silentMinutes === undefined) return null;
  return now - Date.parse(workerSeenAt) > silentMinutes * MS_PER_MINUTE ? workerSeenAt : null;
}

/**
 * Since when a source's daily crawl is late: the first slot missed since its last run, or null. The newest slot over an
 * hour old decides. A run on that UTC day or since, by hand or failed, is that day's; without one the day was missed, and
 * stays so past midnight until a run starts. A source that is off, not scheduled, crawling now or never crawled isn't late,
 * and a slot from before it was switched back on wasn't missed.
 */
export function crawlLateSince(facts: WorkerScheduleFacts, source: string, now: number): string | null {
  const { crawlHourUtc, crawlSources } = workerSchedule(facts.schedule);
  const crawl = facts.crawls[source];
  if (!crawl || crawl.disabled || crawl.running !== false || crawl.lastStartedAt === null) return null;
  if (!crawlSources.includes(source)) return null;
  const slotDay = startOfUtcDay(now - (crawlHourUtc + LATE_AFTER_HOURS) * MS_PER_HOUR);
  const lastStarted = Date.parse(crawl.lastStartedAt);
  if (lastStarted >= slotDay) return null;
  const hourMs = crawlHourUtc * MS_PER_HOUR;
  const firstMissed = startOfUtcDay(lastStarted) + MS_PER_DAY + hourMs;
  const switchedOnAt = facts.switchedOnAt?.[source];
  if (switchedOnAt === undefined) return new Date(firstMissed).toISOString();
  const switchedOn = Date.parse(switchedOnAt);
  if (switchedOn > slotDay + hourMs) return null;
  // The first slot at or after the switch-on.
  const switchedOnDaySlot = startOfUtcDay(switchedOn) + hourMs;
  const firstOn = switchedOnDaySlot >= switchedOn ? switchedOnDaySlot : switchedOnDaySlot + MS_PER_DAY;
  return new Date(Math.max(firstMissed, firstOn)).toISOString();
}

/** Daily card sync jobs that didn't start in time. `all`: every one that runs here, so the sync itself didn't run. */
export interface DailySyncLate {
  /** The newest start among them. */
  since: string;
  jobs: DailySyncJob[];
  all: boolean;
}

/**
 * The daily card sync's late jobs, or null. With no job started for DAILY_SYNC_LATE_HOURS the sync didn't run. When some
 * did start, the jobs their run left out are late, once that run is over: until then the rest may still be on their way. A
 * job that never ran here (Spellbook, where it is off) is left out.
 */
export function dailySyncLate(facts: WorkerScheduleFacts, now: number): DailySyncLate | null {
  const ran = DAILY_SYNC_JOBS.flatMap((job) => {
    const startedAt = facts.dailySync?.[job];
    return startedAt ? [{ job, startedAt, ms: Date.parse(startedAt) }] : [];
  });
  const overdue = now - DAILY_SYNC_LATE_HOURS * MS_PER_HOUR;
  const runMs = DAILY_SYNC_RUN_HOURS * MS_PER_HOUR;
  const newest = Math.max(...ran.map((r) => r.ms));
  const late = newest <= overdue ? ran : ran.filter((r) => newest <= now - runMs && r.ms <= overdue && r.ms < newest - runMs);
  if (late.length === 0) return null;
  const since = late.reduce((latest, r) => (r.ms > latest.ms ? r : latest)).startedAt;
  return { since, jobs: late.map((r) => r.job), all: late.length === ran.length };
}
