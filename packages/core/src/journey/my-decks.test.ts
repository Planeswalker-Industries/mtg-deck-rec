import { describe, expect, it } from 'vitest';
import type { DeckId, SavedDeckSummary } from '../contract';
import { myDeckList } from './my-decks';

const deck = (id: string, updatedAt: string, over: Partial<SavedDeckSummary> = {}): SavedDeckSummary => ({
  id: id as DeckId,
  code: `code${id}`,
  name: `Deck ${id}`,
  commanderKey: { id: null, slug: null, commanders: [], deckCount: 0, confidence: 'none' },
  isPublic: true,
  isBuilt: false,
  cardCount: 100,
  updatedAt,
  ...over,
});

describe('myDeckList', () => {
  it("lists another player's marked deck as built and shared, whatever its owner's switch says", () => {
    const list = myDeckList([deck('own', '2026-11-01T00:00:00Z')], [deck('theirs', '2026-11-02T00:00:00Z', { isBuilt: false })]);
    expect(list.map((d) => [d.id, d.isBuilt, d.shared])).toEqual([
      ['theirs', true, true],
      ['own', false, undefined],
    ]);
  });

  it("leaves the owner's list alone: their switch, no shared flag", () => {
    // A's list is built from A's rows only; B's mark on A's deck never reaches it.
    const owners = myDeckList([deck('a1', '2026-11-01T00:00:00Z', { isBuilt: false })], []);
    expect(owners).toEqual([deck('a1', '2026-11-01T00:00:00Z', { isBuilt: false })]);
  });

  it('keeps an own deck that also comes back as marked once, as its own', () => {
    const list = myDeckList([deck('x', '2026-11-01T00:00:00Z', { isBuilt: false })], [deck('x', '2026-11-01T00:00:00Z')]);
    expect(list).toHaveLength(1);
    expect(list[0]?.shared).toBeUndefined();
    expect(list[0]?.isBuilt).toBe(false);
  });

  it('orders by newest change first across both lists', () => {
    const list = myDeckList(
      [deck('old', '2026-10-01T00:00:00Z'), deck('new', '2026-11-03T00:00:00Z')],
      [deck('mid', '2026-11-02T00:00:00Z')],
    );
    expect(list.map((d) => d.id)).toEqual(['new', 'mid', 'old']);
  });
});
