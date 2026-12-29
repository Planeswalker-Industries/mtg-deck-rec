import { describe, expect, it } from 'vitest';
import { removalsDue } from './collate';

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
