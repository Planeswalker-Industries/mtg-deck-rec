import { describe, expect, it } from 'vitest';
import { rawEdhrecGap, removalsDue } from './collate';

const now = new Date('2026-12-29T12:00:00Z');
const hoursAgo = (hours: number) => new Date(now.getTime() - hours * 3_600_000);

describe('removalsDue', () => {
  it('is due once a day has passed, or when it was never done', () => {
    expect(removalsDue('archidekt', hoursAgo(24), now)).toBe(true);
    expect(removalsDue('archidekt', hoursAgo(23.9), now)).toBe(false);
    expect(removalsDue('topdeck', null, now)).toBe(true);
    expect(removalsDue('topdeck', undefined, now)).toBe(true);
  });

  it("never looks for a player's decks, which leave with the deck", () => {
    expect(removalsDue('user', null, now)).toBe(false);
  });
});

describe('rawEdhrecGap', () => {
  const whole = { fetch: { runId: 9, pages: 100 }, written: { during: 100, after: 0 } };

  it('takes raw that is what the last whole fetch wrote', () => expect(rawEdhrecGap(whole)).toBeNull());

  it('refuses pages written since, pages that went missing, and a fetch that proves nothing', () => {
    expect(rawEdhrecGap({ ...whole, written: { during: 99, after: 1 } })).toMatch(/1 pages were written after fetch 9/);
    expect(rawEdhrecGap({ ...whole, written: { during: 99, after: 0 } })).toMatch(/99 of the 100 pages/);
    expect(rawEdhrecGap({ ...whole, fetch: { runId: 9, pages: null } })).toMatch(/no page count/);
    expect(rawEdhrecGap({ fetch: null, written: { during: 0, after: 0 } })).toMatch(/no fetch/);
  });
});
