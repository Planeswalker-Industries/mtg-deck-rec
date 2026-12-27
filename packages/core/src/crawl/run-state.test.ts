import { describe, expect, it } from 'vitest';
import { crawlClaim, crawlRunOutcome } from './run-state';

describe('crawlRunOutcome', () => {
  it('reads a run nobody closed as open', () => {
    expect(crawlRunOutcome({ state: 'queued', error: null })).toBe('open');
    expect(crawlRunOutcome({ state: 'running', error: null })).toBe('open');
  });

  it('reads a run that succeeded', () => {
    expect(crawlRunOutcome({ state: 'succeeded', error: null })).toBe('succeeded');
  });

  // The texts are the ones run.go, crawl_claim and crawl_close_stale_runs write.
  it.each([
    ['already running', 'busy'],
    ['throttled: HTTP 429 for https://archidekt.com/api/decks/v3/', 'throttled'],
    ['abandoned: the claim went stale and was taken over', 'abandoned'],
    ['abandoned: no progress for 480 min', 'abandoned'],
    ['interrupted', 'failed'],
    ['1 blocked response(s)', 'failed'],
    [null, 'failed'],
  ] as const)('tells a failed run apart by its error: %s', (error, outcome) => {
    expect(crawlRunOutcome({ state: 'failed', error })).toBe(outcome);
  });
});

describe('crawlClaim', () => {
  const STALE_AFTER = 8 * 3600;

  it('is free when no run holds it', () => {
    expect(crawlClaim(null, null, STALE_AFTER)).toBe('free');
  });

  it('is held until the stale window has passed', () => {
    expect(crawlClaim('12', 0, STALE_AFTER)).toBe('held');
    expect(crawlClaim('12', STALE_AFTER - 1, STALE_AFTER)).toBe('held');
    expect(crawlClaim('12', STALE_AFTER, STALE_AFTER)).toBe('stale');
  });

  it('is stale when nothing says when it was made, as crawl_claim takes it over', () => {
    expect(crawlClaim(12, null, STALE_AFTER)).toBe('stale');
  });
});
