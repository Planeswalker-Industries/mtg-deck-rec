import { describe, expect, it } from 'vitest';
import {
  crawlDuty,
  crawlDutySource,
  DEFAULT_WORKER_SCHEDULE,
  nextDailyRun,
  nextIntervalRun,
  nextWorkerRuns,
  WORKER_DUTIES,
  WORKER_REQUEST_DUTY,
  workerSchedule,
  workerScheduleSchema,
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
  it('switches off a disabled source', () => {
    const runs = nextWorkerRuns({ schedule: {}, jobs: {}, crawls: { archidekt: { disabled: true, lastStartedAt: null } } }, NOW);
    expect(runs.crawls.archidekt).toEqual({ kind: 'off' });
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
  // app_config.worker as the migrations leave it (supabase/migrations, through 20261218000200_crawl_hour_seed.sql).
  const SEEDED = {
    retryHours: 6,
    pollSeconds: 5,
    crawlHourUtc: 8,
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
