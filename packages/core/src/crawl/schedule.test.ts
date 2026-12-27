import { describe, expect, it } from 'vitest';
import { crawlDayRuns, shouldStartCrawl, type CrawlDay, type CrawlSchedule } from './schedule';

const SCHEDULE: CrawlSchedule = { crawlHourUtc: 8, budgetSeconds: 6 * 3600, resumeAfterMinutes: 10, resumesPerDay: 3 };
const NOON = new Date('2026-11-25T12:00:00Z');
const minutesBefore = (date: Date, minutes: number) => new Date(date.getTime() - minutes * 60_000);

const FRESH_DAY: CrawlDay = { disabled: false, claim: 'free', usedSeconds: 0, newest: null, failedToday: 0 };
/** Today's run failed an hour in, 30 minutes ago. */
const FAILED_ONCE: CrawlDay = {
  ...FRESH_DAY,
  usedSeconds: 3600,
  newest: { outcome: 'failed', finishedAt: minutesBefore(NOON, 30) },
  failedToday: 1,
};

describe('shouldStartCrawl', () => {
  it('starts the day’s first run once its hour has come', () => {
    expect(shouldStartCrawl(FRESH_DAY, SCHEDULE, NOON)).toBe(true);
    expect(shouldStartCrawl(FRESH_DAY, SCHEDULE, new Date('2026-11-25T07:59:00Z'))).toBe(false);
  });

  it('never starts a disabled source or beside a live claim', () => {
    expect(shouldStartCrawl({ ...FRESH_DAY, disabled: true }, SCHEDULE, NOON)).toBe(false);
    expect(shouldStartCrawl({ ...FRESH_DAY, claim: 'held' }, SCHEDULE, NOON)).toBe(false);
    expect(shouldStartCrawl({ ...FAILED_ONCE, claim: 'held' }, SCHEDULE, NOON)).toBe(false);
  });

  it('resumes a failed run with time left', () => {
    expect(shouldStartCrawl(FAILED_ONCE, SCHEDULE, NOON)).toBe(true);
  });

  it('leaves a day whose run succeeded, or is still open', () => {
    expect(
      shouldStartCrawl({ ...FAILED_ONCE, newest: { outcome: 'succeeded', finishedAt: minutesBefore(NOON, 30) } }, SCHEDULE, NOON),
    ).toBe(false);
    expect(shouldStartCrawl({ ...FAILED_ONCE, newest: { outcome: 'open', finishedAt: null } }, SCHEDULE, NOON)).toBe(false);
  });

  it('does not resume a run the source throttled', () => {
    const throttled: CrawlDay = { ...FAILED_ONCE, newest: { outcome: 'throttled', finishedAt: minutesBefore(NOON, 30) } };
    expect(shouldStartCrawl(throttled, SCHEDULE, NOON)).toBe(false);
  });

  it('does not resume once the day’s allowance is spent', () => {
    expect(shouldStartCrawl({ ...FAILED_ONCE, usedSeconds: SCHEDULE.budgetSeconds }, SCHEDULE, NOON)).toBe(false);
  });

  it('waits resumeAfterMinutes after the failure', () => {
    const justFailed: CrawlDay = { ...FAILED_ONCE, newest: { outcome: 'failed', finishedAt: minutesBefore(NOON, 9) } };
    expect(shouldStartCrawl(justFailed, SCHEDULE, NOON)).toBe(false);
    expect(shouldStartCrawl(justFailed, SCHEDULE, new Date(NOON.getTime() + 60_000))).toBe(true);
  });

  it('stops after resumesPerDay resumes', () => {
    // The third failure was followed by two resumes; a third is allowed, a fourth is not.
    expect(shouldStartCrawl({ ...FAILED_ONCE, failedToday: 3 }, SCHEDULE, NOON)).toBe(true);
    expect(shouldStartCrawl({ ...FAILED_ONCE, failedToday: 4 }, SCHEDULE, NOON)).toBe(false);
  });

  it('resumes a run whose process died once a later one closed it', () => {
    const abandoned: CrawlDay = { ...FAILED_ONCE, newest: { outcome: 'abandoned', finishedAt: minutesBefore(NOON, 30) } };
    expect(shouldStartCrawl(abandoned, SCHEDULE, NOON)).toBe(true);
  });

  it('resumes a run whose process was killed, once its claim is stale', () => {
    const killed: CrawlDay = { ...FRESH_DAY, claim: 'stale', usedSeconds: 3600, newest: { outcome: 'open', finishedAt: null } };
    expect(shouldStartCrawl(killed, SCHEDULE, NOON)).toBe(true);
    expect(shouldStartCrawl({ ...killed, claim: 'held' }, SCHEDULE, NOON)).toBe(false);
    expect(shouldStartCrawl({ ...killed, disabled: true }, SCHEDULE, NOON)).toBe(false);
    expect(shouldStartCrawl({ ...killed, usedSeconds: SCHEDULE.budgetSeconds }, SCHEDULE, NOON)).toBe(false);
    // The killed run is a failure of its own: with two before it a third resume is allowed, with three no more.
    expect(shouldStartCrawl({ ...killed, failedToday: 2 }, SCHEDULE, NOON)).toBe(true);
    expect(shouldStartCrawl({ ...killed, failedToday: 3 }, SCHEDULE, NOON)).toBe(false);
  });

  it('starts the day’s first run over a stale claim', () => {
    expect(shouldStartCrawl({ ...FRESH_DAY, claim: 'stale' }, SCHEDULE, NOON)).toBe(true);
  });
});

describe('crawlDayRuns', () => {
  it('leaves out runs that found the claim taken', () => {
    const failed = { outcome: 'failed', finishedAt: NOON } as const;
    expect(crawlDayRuns([{ outcome: 'busy', finishedAt: NOON }, failed])).toEqual({ newest: failed, failedToday: 1 });
    expect(crawlDayRuns([{ outcome: 'busy', finishedAt: NOON }])).toEqual({ newest: null, failedToday: 0 });
  });

  it('counts every way of failing, not an open or a finished run', () => {
    const runs = (['open', 'succeeded', 'failed', 'throttled', 'abandoned'] as const).map((outcome) => ({ outcome, finishedAt: null }));
    expect(crawlDayRuns(runs).failedToday).toBe(3);
  });
});
