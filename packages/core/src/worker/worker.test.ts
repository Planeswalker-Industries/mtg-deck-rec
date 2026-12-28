import { describe, expect, it } from 'vitest';
import {
  crawlDuty,
  crawlDutySource,
  crawlLateSince,
  dailySyncLate,
  DEFAULT_WORKER_SCHEDULE,
  dutiesThatWait,
  lateSince,
  lookupTimedOut,
  nextDailyRun,
  nextIntervalRun,
  nextRunOnceOn,
  nextWorkerRuns,
  WORKER_DUTIES,
  WORKER_REQUEST_DUTY,
  workerQuietSince,
  workerSchedule,
  workerScheduleSchema,
  type WorkerScheduleFacts,
} from './index';

const NOW = Date.parse('2026-11-25T12:00:00Z');

describe('nextDailyRun', () => {
  it('waits for the hour when nothing started today', () => {
    expect(nextDailyRun(14, '2026-11-24T14:00:00Z', NOW)).toEqual({ kind: 'at', at: '2026-11-25T14:00:00.000Z' });
  });
  it('is due once the hour has passed without a start today', () => {
    expect(nextDailyRun(8, '2026-11-24T08:00:00Z', NOW)).toEqual({ kind: 'due', since: '2026-11-25T08:00:00.000Z' });
    expect(nextDailyRun(8, null, NOW)).toEqual({ kind: 'due', since: null });
  });
  it('is due since the first missed slot when days were missed', () => {
    expect(nextDailyRun(4, '2026-11-21T04:00:00Z', NOW)).toEqual({ kind: 'due', since: '2026-11-22T04:00:00.000Z' });
  });
  it('waits for the hour even after missed days, as the worker does', () => {
    expect(nextDailyRun(14, '2026-11-21T14:00:00Z', NOW)).toEqual({ kind: 'at', at: '2026-11-25T14:00:00.000Z' });
  });
  it('moves to tomorrow once a run started today, by hand or on time', () => {
    expect(nextDailyRun(8, '2026-11-25T08:00:05Z', NOW)).toEqual({ kind: 'at', at: '2026-11-26T08:00:00.000Z' });
    expect(nextDailyRun(14, '2026-11-25T01:00:00Z', NOW)).toEqual({ kind: 'at', at: '2026-11-26T14:00:00.000Z' });
  });
});

describe('nextIntervalRun', () => {
  it('runs every few days after the last success', () => {
    expect(nextIntervalRun(7, 6, '2026-11-20T00:00:00Z', '2026-11-20T00:00:00Z', NOW)).toEqual({
      kind: 'at',
      at: '2026-11-27T00:00:00.000Z',
    });
  });
  it('waits out the retry window after a failed start', () => {
    expect(nextIntervalRun(7, 6, '2026-11-01T00:00:00Z', '2026-11-25T10:00:00Z', NOW)).toEqual({
      kind: 'at',
      at: '2026-11-25T16:00:00.000Z',
    });
  });
  it('is due when it never ran', () => {
    expect(nextIntervalRun(7, 6, null, null, NOW)).toEqual({ kind: 'due', since: null });
  });
  it('is due since the week ran out', () => {
    expect(nextIntervalRun(7, 6, '2026-11-10T00:00:00Z', '2026-11-10T00:00:00Z', NOW)).toEqual({
      kind: 'due',
      since: '2026-11-17T00:00:00.000Z',
    });
  });
  it('after only failed runs, is due once the retry window passes', () => {
    expect(nextIntervalRun(7, 6, null, '2026-11-25T01:00:00Z', NOW)).toEqual({ kind: 'due', since: '2026-11-25T07:00:00.000Z' });
  });
});

describe('nextWorkerRuns', () => {
  it('fills missing settings with the defaults and switches off crawls outside the schedule', () => {
    const runs = nextWorkerRuns(
      {
        schedule: { crawlHourUtc: 14 },
        jobs: {},
        crawls: { archidekt: { disabled: false, lastStartedAt: null }, elsewhere: { disabled: false, lastStartedAt: null } },
      },
      NOW,
    );
    expect(runs.crawls.archidekt).toEqual({ kind: 'at', at: '2026-11-25T14:00:00.000Z' });
    expect(runs.crawls.elsewhere).toEqual({ kind: 'off' });
    expect(runs.duties.collate).toEqual({ kind: 'every', minutes: 30 });
    expect(runs.duties.scores).toEqual({ kind: 'onChange' });
    expect(runs.duties.edhrec).toEqual({ kind: 'due', since: null });
    expect(runs.duties.topdeck).toEqual({ kind: 'due', since: null });
  });
  it('runs the TopDeck sync every topdeckEveryDays after its last success', () => {
    const jobs = { topdeck_entries: { lastStartedAt: '2026-11-22T09:00:00Z', lastSucceededAt: '2026-11-22T09:00:00Z' } };
    expect(nextWorkerRuns({ schedule: {}, jobs, crawls: {} }, NOW).duties.topdeck).toEqual({
      kind: 'at',
      at: '2026-11-29T09:00:00.000Z',
    });
    expect(nextWorkerRuns({ schedule: { topdeckEveryDays: 2 }, jobs, crawls: {} }, NOW).duties.topdeck).toEqual({
      kind: 'due',
      since: '2026-11-24T09:00:00.000Z',
    });
  });
  it('never schedules the TopDeck sync while TopDeck is switched off', () => {
    const runs = nextWorkerRuns({ schedule: {}, jobs: {}, crawls: {}, topdeck: { disabled: true } }, NOW);
    expect(runs.duties.topdeck).toEqual({ kind: 'off' });
  });
  it('never schedules the EDHREC import while EDHREC is switched off', () => {
    const edhrec = (reason: string | null) => nextWorkerRuns({ ...BARE, switchedOff: { edhrec: reason } }, NOW).duties.edhrec;
    expect(edhrec('HTTP 403')).toEqual({ kind: 'off' });
    expect(edhrec(null)).toEqual({ kind: 'due', since: null });
  });
  it('counts a source switched back on after weeks as due since then, and late an hour later', () => {
    const weeksAgo = { lastStartedAt: '2026-11-02T08:00:00Z', lastSucceededAt: null };
    const facts: WorkerScheduleFacts = {
      schedule: {},
      jobs: { edhrec_pages: weeksAgo, topdeck_entries: weeksAgo },
      crawls: { archidekt: { disabled: false, lastStartedAt: weeksAgo.lastStartedAt } },
    };
    const switchedOnAt = { edhrec: '2026-11-25T11:58:00Z', topdeck: '2026-11-25T11:58:00Z', archidekt: '2026-11-25T11:58:00Z' };
    const on = nextWorkerRuns({ ...facts, switchedOnAt }, NOW);
    for (const next of [on.duties.edhrec, on.duties.topdeck, on.crawls.archidekt]) {
      expect(next).toEqual({ kind: 'due', since: '2026-11-25T11:58:00Z' });
      expect(lateSince(next, NOW)).toBeNull();
      expect(lateSince(next, NOW + 3_600_000)).toBe('2026-11-25T11:58:00Z');
    }
    // Without the switch-on, and with one from before the duty fell due, it is late since it fell due.
    expect(nextWorkerRuns(facts, NOW).duties.edhrec).toEqual({ kind: 'due', since: '2026-11-02T14:00:00.000Z' });
    expect(nextWorkerRuns({ ...facts, switchedOnAt: { edhrec: '2026-11-02T09:00:00Z' } }, NOW).duties.edhrec).toEqual({
      kind: 'due',
      since: '2026-11-02T14:00:00.000Z',
    });
  });
  it('switches off a disabled source', () => {
    const runs = nextWorkerRuns({ schedule: {}, jobs: {}, crawls: { archidekt: { disabled: true, lastStartedAt: null } } }, NOW);
    expect(runs.crawls.archidekt).toEqual({ kind: 'off' });
  });
});

const at = (iso: string) => Date.parse(iso);
/** What a database before the alarms' migration returns: none of their facts. */
const BARE: WorkerScheduleFacts = { schedule: {}, jobs: {}, crawls: { archidekt: { disabled: false, lastStartedAt: null } } };

describe('nextRunOnceOn', () => {
  const weeksAgo = '2026-11-02T08:00:00Z';
  const off = (crawl: Partial<NonNullable<WorkerScheduleFacts['crawls'][string]>> = {}, schedule = {}): WorkerScheduleFacts => ({
    // A crawl hour of 8:00 UTC, whatever the default is.
    schedule: { crawlHourUtc: 8, ...schedule },
    jobs: {
      edhrec_pages: { lastStartedAt: weeksAgo, lastSucceededAt: weeksAgo },
      topdeck_entries: { lastStartedAt: weeksAgo, lastSucceededAt: null },
    },
    crawls: { archidekt: { disabled: true, running: false, lastStartedAt: weeksAgo, disabledAt: weeksAgo, ...crawl } },
    topdeck: { disabled: true },
    switchedOff: { edhrec: 'HTTP 403', manapool: 'HTTP 403', cardkingdom: 'HTTP 401' },
  });
  it('is due at once for what fell due while it was off', () => {
    const due = { kind: 'due', since: '2026-11-25T12:00:00.000Z' };
    expect(nextRunOnceOn(off(), 'archidekt', NOW)).toEqual(due);
    expect(nextRunOnceOn(off(), 'edhrec', NOW)).toEqual(due);
    expect(nextRunOnceOn(off(), 'topdeck', NOW)).toEqual(due);
  });
  it('waits for the crawl’s hour, and for the week since the last import', () => {
    expect(nextRunOnceOn(off(), 'archidekt', at('2026-11-25T02:00:00Z'))).toEqual({ kind: 'at', at: '2026-11-25T08:00:00.000Z' });
    expect(nextRunOnceOn(off(), 'edhrec', at('2026-11-03T12:00:00Z'))).toEqual({ kind: 'at', at: '2026-11-09T08:00:00.000Z' });
  });
  it('gives a store its interval', () => {
    expect(nextRunOnceOn(off(), 'manapool', NOW)).toEqual({ kind: 'every', minutes: 60 });
    expect(nextRunOnceOn(off({}, { storePricesEveryMinutes: 120 }), 'cardkingdom', NOW)).toEqual({ kind: 'every', minutes: 120 });
  });
  it('says today for a crawl refused during today’s run, which the worker follows with another', () => {
    const refused = { lastStartedAt: '2026-11-25T08:00:00Z', disabledAt: '2026-11-25T11:55:00Z' };
    expect(nextRunOnceOn(off(refused), 'archidekt', NOW)).toEqual({ kind: 'at', at: '2026-11-25T12:05:00.000Z' });
    expect(nextRunOnceOn(off(refused), 'archidekt', at('2026-11-25T12:05:00Z'))).toMatchObject({ kind: 'due' });
    const tomorrow = { kind: 'at', at: '2026-11-26T08:00:00.000Z' };
    expect(nextRunOnceOn(off(refused, { crawlResumesPerDay: 0 }), 'archidekt', NOW)).toEqual(tomorrow);
    // Switched off by hand before a run that started since: that run wasn't refused.
    expect(nextRunOnceOn(off({ ...refused, disabledAt: weeksAgo }), 'archidekt', NOW)).toEqual(tomorrow);
  });
  it('is off for a crawl left out of the schedule', () => {
    expect(nextRunOnceOn(off({}, { crawlSources: [] }), 'archidekt', NOW)).toEqual({ kind: 'off' });
  });
});

describe('lateSince', () => {
  it('is late once a due duty is over an hour behind', () => {
    const due = { kind: 'due', since: '2026-11-25T11:00:00Z' } as const;
    expect(lateSince(due, at('2026-11-25T12:00:00Z'))).toBeNull();
    expect(lateSince(due, at('2026-11-25T12:00:01Z'))).toBe(due.since);
  });
  it('says nothing for a duty that never ran, or is not due', () => {
    expect(lateSince({ kind: 'due', since: null }, NOW)).toBeNull();
    expect(lateSince({ kind: 'every', minutes: 30 }, NOW)).toBeNull();
    expect(lateSince(undefined, NOW)).toBeNull();
  });
});

describe('workerQuietSince', () => {
  const quiet = (workerSeenAt: string | null, now: string) => workerQuietSince({ ...BARE, workerSeenAt, silentMinutes: 30 }, at(now));
  it('is quiet past the setting, since its last check-in', () => {
    expect(quiet('2026-12-26T12:00:00Z', '2026-12-26T12:30:01Z')).toBe('2026-12-26T12:00:00Z');
  });
  it('is up within the setting, so a redeploy says nothing', () => {
    expect(quiet('2026-12-26T12:00:00Z', '2026-12-26T12:02:00Z')).toBeNull();
    expect(quiet('2026-12-26T12:00:00Z', '2026-12-26T12:30:00Z')).toBeNull();
  });
  it('says nothing where no worker ever checked in, or before the migration', () => {
    expect(quiet(null, '2026-12-26T12:00:00Z')).toBeNull();
    expect(workerQuietSince(BARE, NOW)).toBeNull();
  });
});

describe('crawlLateSince', () => {
  type Crawl = Partial<NonNullable<WorkerScheduleFacts['crawls'][string]>>;
  // The crawl's hour is 8:00 UTC here, whatever the default is.
  const late = (lastStartedAt: string | null, now: string, crawl: Crawl = {}, schedule: WorkerScheduleFacts['schedule'] = {}) =>
    crawlLateSince(
      {
        ...BARE,
        schedule: { crawlHourUtc: 8, ...schedule },
        crawls: { archidekt: { disabled: false, running: false, lastStartedAt, ...crawl } },
      },
      'archidekt',
      at(now),
    );

  it('is late an hour past its time with no run that day', () => {
    expect(late('2026-12-25T08:00:08Z', '2026-12-26T09:00:00Z')).toBe('2026-12-26T08:00:00.000Z');
    expect(late('2026-12-25T08:00:08Z', '2026-12-26T21:00:00Z')).toBe('2026-12-26T08:00:00.000Z');
  });
  it('waits for the hour, and an hour past it, after a day that had its run', () => {
    expect(late('2026-12-25T08:00:08Z', '2026-12-26T02:00:00Z')).toBeNull();
    expect(late('2026-12-25T08:00:08Z', '2026-12-26T08:59:59Z')).toBeNull();
  });
  it('stays late past midnight after a missed day, until a run starts', () => {
    expect(late('2026-12-24T08:00:00Z', '2026-12-26T00:30:00Z')).toBe('2026-12-25T08:00:00.000Z');
    expect(late('2026-12-24T08:00:00Z', '2026-12-26T08:30:00Z')).toBe('2026-12-25T08:00:00.000Z');
    expect(late('2026-12-26T00:40:00Z', '2026-12-26T00:41:00Z')).toBeNull();
  });
  it('counts from the first of several missed days', () => {
    expect(late('2026-12-22T08:00:00Z', '2026-12-26T12:00:00Z')).toBe('2026-12-23T08:00:00.000Z');
  });
  it('takes a run by hand before the hour as the day’s', () => {
    expect(late('2026-12-26T01:15:00Z', '2026-12-26T12:00:00Z')).toBeNull();
  });
  it('is not late on a day whose run failed and a later one finished (2026-12-26 on hosted)', () => {
    // Between the failure at 13:51 and the next start at 14:01, and after it.
    expect(late('2026-12-26T08:00:06Z', '2026-12-26T13:55:00Z')).toBeNull();
    expect(late('2026-12-26T14:01:43Z', '2026-12-26T19:43:00Z')).toBeNull();
  });
  it('is not late while a crawl runs, whenever that one started', () => {
    expect(late('2026-12-25T23:30:00Z', '2026-12-26T09:30:00Z', { running: true })).toBeNull();
  });
  it('says nothing for a source switched off, left out of the schedule, never crawled or unknown', () => {
    expect(late('2026-12-20T08:00:00Z', '2026-12-26T12:00:00Z', { disabled: true })).toBeNull();
    expect(late('2026-12-20T08:00:00Z', '2026-12-26T12:00:00Z', {}, { crawlSources: [] })).toBeNull();
    expect(late(null, '2026-12-26T12:00:00Z')).toBeNull();
    expect(crawlLateSince(BARE, 'elsewhere', NOW)).toBeNull();
  });
  it('counts no slot from before the source was switched back on', () => {
    const on = (switchedOnAt: string, now: string) =>
      crawlLateSince(
        {
          ...BARE,
          schedule: { crawlHourUtc: 8 },
          crawls: { archidekt: { disabled: false, running: false, lastStartedAt: '2026-12-02T08:00:00Z' } },
          switchedOnAt: { archidekt: switchedOnAt },
        },
        'archidekt',
        at(now),
      );
    // On before the day's hour: nothing until an hour past it, then late since that slot, not since December 3.
    expect(on('2026-12-26T02:00:00Z', '2026-12-26T02:01:00Z')).toBeNull();
    expect(on('2026-12-26T02:00:00Z', '2026-12-26T08:59:59Z')).toBeNull();
    expect(on('2026-12-26T02:00:00Z', '2026-12-26T09:00:00Z')).toBe('2026-12-26T08:00:00.000Z');
    // On after it: the next day's is the first it can miss.
    expect(on('2026-12-26T08:00:01Z', '2026-12-27T08:59:59Z')).toBeNull();
    expect(on('2026-12-26T08:00:01Z', '2026-12-27T09:00:00Z')).toBe('2026-12-27T08:00:00.000Z');
    // A switch-on from before the last run changes nothing, nor does another source's.
    expect(on('2026-11-20T12:00:00Z', '2026-12-26T09:00:00Z')).toBe('2026-12-03T08:00:00.000Z');
    expect(late('2026-12-02T08:00:00Z', '2026-12-26T09:00:00Z')).toBe('2026-12-03T08:00:00.000Z');
  });
  it('says nothing before the migration, which is what says whether a crawl runs', () => {
    expect(late('2026-12-20T08:00:00Z', '2026-12-26T12:00:00Z', { running: undefined })).toBeNull();
  });
  it('follows the hour in the settings, up to the last of the day', () => {
    expect(late('2026-12-25T14:00:00Z', '2026-12-26T14:30:00Z', {}, { crawlHourUtc: 14 })).toBeNull();
    expect(late('2026-12-25T14:00:00Z', '2026-12-26T15:00:00Z', {}, { crawlHourUtc: 14 })).toBe('2026-12-26T14:00:00.000Z');
    expect(late('2026-12-24T23:00:00Z', '2026-12-26T00:00:00Z', {}, { crawlHourUtc: 23 })).toBe('2026-12-25T23:00:00.000Z');
  });
});

describe('dailySyncLate', () => {
  /** A day's sync as hosted ran it on 2026-12-25: four jobs in three minutes. */
  const RAN = {
    scryfall_catalog: '2026-12-25T17:16:26Z',
    scryfall_printings: '2026-12-25T17:17:15Z',
    oracle_tags: '2026-12-25T17:18:33Z',
    spellbook_combos: '2026-12-25T17:19:35Z',
  };
  const late = (dailySync: WorkerScheduleFacts['dailySync'], now: string) => dailySyncLate({ ...BARE, dailySync }, at(now));

  it('didn’t run once its last job is 42 hours old', () => {
    expect(late(RAN, '2026-12-27T11:19:35Z')).toEqual({
      since: RAN.spellbook_combos,
      jobs: ['scryfall_catalog', 'scryfall_printings', 'oracle_tags', 'spellbook_combos'],
      all: true,
    });
  });
  it('says nothing in the 33 hours between an early run and a late one', () => {
    // 2026-11-30 23:31 to 2026-12-02 08:08 on hosted, its longest in the 30 days measured.
    expect(late(RAN, '2026-12-27T02:19:35Z')).toBeNull();
  });
  it('waits for the whole run: its first job passing 42 hours is not a job left out', () => {
    expect(late(RAN, '2026-12-27T11:17:00Z')).toBeNull();
  });
  it('names the jobs a run left out', () => {
    const next = { ...RAN, scryfall_catalog: '2026-12-26T16:30:16Z', spellbook_combos: '2026-12-26T16:33:08Z' };
    expect(late(next, '2026-12-27T11:00:00Z')).toBeNull();
    expect(late(next, '2026-12-27T12:00:00Z')).toEqual({
      since: RAN.oracle_tags,
      jobs: ['scryfall_printings', 'oracle_tags'],
      all: false,
    });
  });
  it('waits for a run after a missed day to reach its other jobs', () => {
    const catching = { ...RAN, scryfall_catalog: '2026-12-27T16:30:00Z' };
    expect(late(catching, '2026-12-27T16:31:00Z')).toBeNull();
    expect(late(catching, '2026-12-27T18:30:00Z')?.jobs).toEqual(['scryfall_printings', 'oracle_tags', 'spellbook_combos']);
  });
  it('leaves out a job that never ran', () => {
    const { spellbook_combos: _, ...scryfall } = RAN;
    expect(late({ ...scryfall, spellbook_combos: null }, '2026-12-26T20:00:00Z')).toBeNull();
    expect(late({ ...scryfall, spellbook_combos: null }, '2026-12-27T12:00:00Z')).toMatchObject({ since: RAN.oracle_tags, all: true });
  });
  it('says nothing on a database no sync ever reached, or before the migration', () => {
    expect(
      late({ scryfall_catalog: null, scryfall_printings: null, oracle_tags: null, spellbook_combos: null }, '2026-12-27T12:00:00Z'),
    ).toBeNull();
    expect(late(undefined, '2026-12-27T12:00:00Z')).toBeNull();
  });
});

describe('duties', () => {
  it('names a crawl source as a duty and back', () => {
    expect(crawlDuty('archidekt')).toBe('crawl:archidekt');
    expect(crawlDutySource('crawl:archidekt')).toBe('archidekt');
    expect(crawlDutySource('collate')).toBeNull();
  });
  it('accepts every duty and refuses anything else, as the table does', () => {
    for (const duty of [...WORKER_DUTIES, crawlDuty('archidekt')]) expect(WORKER_REQUEST_DUTY.test(duty), duty).toBe(true);
    expect(WORKER_DUTIES).toContain('topdeck');
    for (const duty of ['', 'crawl:', 'Collate', 'topdecks', 'collate; drop table', 'crawl:Archidekt'])
      expect(WORKER_REQUEST_DUTY.test(duty), duty).toBe(false);
  });
});

describe('workerScheduleSchema', () => {
  // app_config.worker as the migrations leave it (supabase/migrations, through 20261228000100_crawl_new_decks.sql).
  const SEEDED = {
    retryHours: 6,
    pollSeconds: 5,
    crawlHourUtc: 5,
    crawlSources: ['archidekt'],
    baselineHourUtc: 4,
    edhrecEveryDays: 7,
    topdeckEveryDays: 7,
    crawlResumeMinutes: 10,
    crawlResumesPerDay: 3,
    collateEveryMinutes: 30,
    globalPairsEveryDays: 7,
    substitutesRebuildDays: 60,
  };

  it('accepts the seeded row, which is the defaults', () => {
    expect(workerScheduleSchema.safeParse(SEEDED).success).toBe(true);
    expect(workerSchedule(SEEDED)).toEqual(DEFAULT_WORKER_SCHEDULE);
    expect(workerScheduleSchema.safeParse(DEFAULT_WORKER_SCHEDULE).success).toBe(true);
  });
  it('accepts a partial row, and the worker fills the rest from the defaults', () => {
    expect(workerScheduleSchema.safeParse({ crawlHourUtc: 14 }).success).toBe(true);
    expect(workerScheduleSchema.safeParse({}).success).toBe(true);
    expect(workerSchedule({ crawlHourUtc: 14, substitutesRebuildDays: null })).toEqual({ ...DEFAULT_WORKER_SCHEDULE, crawlHourUtc: 14 });
    expect(workerSchedule(undefined)).toEqual(DEFAULT_WORKER_SCHEDULE);
  });
  it('does not refuse a key it does not name: the editor keeps it as it is', () => {
    const parsed = workerScheduleSchema.safeParse({ ...SEEDED, someLaterKey: 1 });
    expect(parsed.success).toBe(true);
  });
  it('refuses a value out of bounds, naming the key', () => {
    for (const [key, value] of [
      ['crawlHourUtc', 24],
      ['pollSeconds', 0],
      ['crawlResumesPerDay', 25],
      ['substitutesRebuildDays', 366],
      ['retryHours', 1.5],
      ['crawlSources', ['archidekt', 'archidekt']],
      ['crawlSources', ['Archidekt']],
    ] as const) {
      const parsed = workerScheduleSchema.safeParse({ ...SEEDED, [key]: value });
      expect(parsed.success, key).toBe(false);
      expect(parsed.error?.issues[0]?.path[0], key).toBe(key);
    }
    expect(workerScheduleSchema.safeParse({ ...SEEDED, crawlResumesPerDay: 0 }).success).toBe(true);
  });
});

describe('dutiesThatWait', () => {
  const idle = { edhrec: false, topdeck: false, globalPairs: false, ease: false };

  it('takes every ask while nothing runs beside the loop', () => {
    expect(dutiesThatWait(idle)).toEqual([]);
  });

  it('leaves an ask waiting while the same job runs', () => {
    expect(dutiesThatWait({ ...idle, edhrec: true })).toEqual(['edhrec']);
    expect(dutiesThatWait({ ...idle, topdeck: true })).toEqual(['topdeck']);
    expect(dutiesThatWait({ ...idle, globalPairs: true })).toEqual(['global_pairs']);
  });

  it('holds the card pairs back for the EASE models too, which share their slot', () => {
    expect(dutiesThatWait({ ...idle, ease: true })).toEqual(['global_pairs']);
    expect(dutiesThatWait({ edhrec: true, topdeck: true, globalPairs: false, ease: true })).toEqual(['edhrec', 'topdeck', 'global_pairs']);
  });
});

describe('lookupTimedOut', () => {
  const limits = { visitTimeoutMinutes: 90, rebuildTimeoutMinutes: 30 };
  const startedAgo = (minutes: number) => new Date(NOW - minutes * 60_000);

  it('gives the crawl its visit limit', () => {
    expect(lookupTimedOut('collecting', startedAgo(90), limits, NOW)).toBe(false);
    expect(lookupTimedOut('collecting', startedAgo(91), limits, NOW)).toBe(true);
  });

  it('gives the rebuild its own time after that', () => {
    expect(lookupTimedOut('aggregating', startedAgo(91), limits, NOW)).toBe(false);
    expect(lookupTimedOut('aggregating', startedAgo(120), limits, NOW)).toBe(false);
    expect(lookupTimedOut('aggregating', startedAgo(121), limits, NOW)).toBe(true);
  });
});
