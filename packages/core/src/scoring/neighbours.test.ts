import { describe, expect, it } from 'vitest';
import { fuseRanks, nearestDecks, neighbourIndex, neighbourVotes } from './neighbours';

describe('nearestDecks', () => {
  const index = neighbourIndex([
    [1, 2, 3, 4],
    [1, 2, 9],
    [7, 8],
    [1, 2, 3, 4, 5],
  ]);

  it('ranks decks by cosine similarity over card sets and skips decks sharing nothing', () => {
    const found = nearestDecks(index, [1, 2, 3], 10);
    expect(found.map((n) => n.deck)).toEqual([0, 3, 1]);
    expect(found[0]?.similarity).toBeCloseTo(3 / Math.sqrt(3 * 4));
    expect(found[2]?.similarity).toBeCloseTo(2 / Math.sqrt(3 * 3));
  });

  it('stops at the limit', () => {
    expect(nearestDecks(index, [1, 2, 3], 1).map((n) => n.deck)).toEqual([0]);
  });

  it('skips near-duplicates of the full deck', () => {
    // Deck 0 is the full deck exactly (Jaccard 1); deck 3 is 4/5 = 0.8.
    const found = nearestDecks(index, [1, 2, 3], 10, { cards: [1, 2, 3, 4], jaccard: 0.8 });
    expect(found.map((n) => n.deck)).toEqual([1]);
  });

  it('returns nothing for an empty query', () => {
    expect(nearestDecks(index, [], 10)).toEqual([]);
  });

  it('counts a card once however often a deck or the query lists it', () => {
    const dup = neighbourIndex([[1, 1, 2]]);
    expect(nearestDecks(dup, [1, 1], 10)[0]?.similarity).toBeCloseTo(1 / Math.sqrt(2));
  });
});

describe('neighbourVotes', () => {
  it('sums the neighbours’ similarities per card, leaving out taken cards', () => {
    const index = neighbourIndex([
      [1, 5, 6],
      [1, 6],
    ]);
    const votes = neighbourVotes(
      index,
      [
        { deck: 0, similarity: 0.5 },
        { deck: 1, similarity: 0.4 },
      ],
      new Set([1]),
    );
    expect(votes).toEqual([6, 5]);
  });
});

describe('fuseRanks', () => {
  it('rewards agreement between lists over one list’s top', () => {
    expect(
      fuseRanks([
        [1, 2, 3],
        [4, 2, 3],
      ]),
    ).toEqual([2, 3, 1, 4]);
  });
});
