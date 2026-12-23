import { describe, expect, it } from 'vitest';
import {
  bandsOf,
  bucketLabel,
  bucketOf,
  fitFromRows,
  leaveOutsFor,
  percentile,
  recoveryOf,
  sizeGroups,
  type KeyRows,
  type RemovedDeck,
} from './eval-discover';

/** Card ids 1-3, in bands 0, 9 and 9. */
const bandOf = [-1, 0, 9, 9];
const key: KeyRows = {
  keyId: 5,
  commanders: [100],
  identity: 1,
  deckCount: 20,
  card: Int32Array.from([1, 2, 3]),
  decks: Int32Array.from([10, 5, 1]),
  eligible: Int32Array.from([20, 20, 20]),
  synergy: Float32Array.from([0.5, -0.25, 0.25]),
};
const owned = Uint8Array.from([0, 1, 1, 0]);

describe('fitFromRows', () => {
  it('sums by band as the database function does: weights above 0 only, plays of every card', () => {
    const fit = fitFromRows(key, bandOf, owned);
    expect([fit.signature[0], fit.signature[9]]).toEqual([0.5, 0.25]);
    expect([fit.ownedSignature[0], fit.ownedSignature[9]]).toEqual([0.5, 0]);
    expect(fit.signatureSquares[0]).toBe(0.25);
    expect([fit.plays, fit.ownedPlays, fit.deckCount]).toEqual([16, 15, 20]);
  });

  it('takes removed decks out of the counts, recomputes synergy, and drops a card no deck runs any more', () => {
    const fit = fitFromRows(key, bandOf, owned, {
      decks: 2,
      runBy: (card) => (card === 1 ? 2 : card === 3 ? 1 : 0),
      eligibleLost: () => 2,
      prior: () => 0.1,
      shrinkAlpha: 2,
    });
    expect(fit.deckCount).toBe(18);
    // Card 3 was only in the removed decks. Card 1: (8 + 2 × 0.1) / (18 + 2) − 0.1.
    expect(fit.plays).toBe(13);
    expect(fit.signature[0]).toBeCloseTo(8.2 / 20 - 0.1);
  });
});

describe('leaveOutsFor', () => {
  const catalog = {
    // Card 1 is white, card 2 blue; card 2 came out after the removed deck was last updated.
    identity: Uint8Array.from([0, 1, 2]),
    release: [null, '2020-01', '2026-06'],
    globalDecks: Int32Array.from([0, 30, 10]),
    globalEligible: Int32Array.from([0, 100, 50]),
  };
  const deck: RemovedDeck = { id: 'a', identity: 1, month: '2026-01', cardIds: [1, 2] };

  it('counts a removed deck only toward cards out when it was last updated, and lowers the global rate', () => {
    const out = leaveOutsFor([{ keyIndex: 0, removed: [deck] }], catalog, 20).get(0)!;
    expect([out.decks, out.runBy(1), out.runBy(2)]).toEqual([1, 1, 0]);
    expect([out.eligibleLost(1), out.eligibleLost(2)]).toEqual([1, 0]);
    expect(out.prior(1)).toBeCloseTo(29 / 99);
    // Outside the deck's colours, or not yet out: the rate keeps its deck.
    expect(out.prior(2)).toBeCloseTo(10 / 50);
  });

  it('takes every commander’s removed decks out of the global rate, each deck once', () => {
    const other: RemovedDeck = { ...deck, id: 'b' };
    const outs = leaveOutsFor(
      [
        { keyIndex: 0, removed: [deck] },
        { keyIndex: 1, removed: [deck, other] },
      ],
      catalog,
      20,
    );
    expect(outs.get(0)!.runBy(1)).toBe(1);
    expect(outs.get(0)!.prior(1)).toBeCloseTo(28 / 98);
  });
});

describe('bandsOf', () => {
  it('cuts cards by their running share of all plays, the most played in the top band', () => {
    const bands = bandsOf([
      { id: 3, decksWith: 80 },
      { id: 1, decksWith: 5 },
      { id: 2, decksWith: 15 },
    ]);
    expect([bands.get(1), bands.get(2), bands.get(3)]).toEqual([0, 2, 9]);
  });
});

describe('buckets and summaries', () => {
  it('puts a deck count in its bucket', () => {
    expect([20, 49, 50, 99, 100, 499, 500, 9000].map(bucketOf)).toEqual([0, 0, 1, 1, 2, 2, 3, 3]);
    expect([bucketLabel(0), bucketLabel(3)]).toEqual(['20-49', '500+']);
  });

  it('reads a percentile from unsorted values', () => {
    expect([percentile([3, 1, 2, 4], 0.5), percentile([3, 1, 2, 4], 0.95), percentile([], 0.5)]).toEqual([3, 4, 0]);
  });

  it('joins size groups until none holds fewer collections than the minimum', () => {
    const sizes = [100, 200, 1200, 1300, 1400, 2500, 2600, 5000];
    expect(sizeGroups(sizes, [1000, 2000, 4000], 3).map((g) => g.label)).toEqual(['0-1999', '2000+']);
    expect(sizeGroups(sizes, [1000, 2000], 9).map((g) => g.label)).toEqual(['0+']);
  });
});

describe('recoveryOf', () => {
  const place = (raw: number, displayed: number, overlap: number) => ({
    'score, raw': raw,
    displayed,
    'average overlap': overlap,
    popularity: Infinity,
  });
  const results = [
    { trial: 0, bucket: 1, place: place(0, 0, 20) },
    { trial: 0, bucket: 3, place: place(20, 0, 0) },
  ];

  it('reports each ranking per group, and weights buckets when asked to', () => {
    const groups = [
      { label: 'all', buckets: [1, 3] },
      { label: 'by decks', buckets: [1, 3], weights: [0, 0.1, 0, 0.9] },
    ];
    const [all, byDecks] = recoveryOf(results, 1, groups, 1);
    expect([all!['score, raw'], all!.displayed, all!.popularity]).toEqual([0.5, 1, 0]);
    expect([byDecks!['score, raw'], byDecks!['average overlap']]).toEqual([0.1, 0.9]);
    expect(all!['displayed - raw']).toBe('0.5 [0.5, 0.5]');
  });
});
