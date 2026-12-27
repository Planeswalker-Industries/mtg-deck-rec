import { describe, expect, it } from 'vitest';
import { crawlRunOutcome } from './run-state';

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
    ['abandoned: no progress for 10 min', 'abandoned'],
    ['interrupted', 'failed'],
    ['1 blocked response(s)', 'failed'],
    [null, 'failed'],
  ] as const)('tells a failed run apart by its error: %s', (error, outcome) => {
    expect(crawlRunOutcome({ state: 'failed', error })).toBe(outcome);
  });
});
