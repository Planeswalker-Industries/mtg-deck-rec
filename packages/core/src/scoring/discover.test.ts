import { describe, expect, it } from 'vitest';
import {
  averageDeckOwned,
  collectionMatchPercent,
  cardsCovered,
  chanceOfOwning,
  commandersKey,
  fitScore,
  listMatches,
  pickMatches,
  rankCommanderFits,
  type CollectionFit,
  type OwnedPool,
  type RankedFit,
} from './discover';

const RED = 8;
const GREEN = 16;

/** One band: 100 colourless, 100 red and 100 green cards, a tenth of the first two owned and none of the green. */
const POOL: OwnedPool[] = [
  { identity: 0, band: 0, cards: 100, owned: 10 },
  { identity: RED, band: 0, cards: 100, owned: 10 },
  { identity: GREEN, band: 0, cards: 100, owned: 0 },
];

/** A commander with 50 signature cards of weight 0.2, `owned` of them in the collection. */
const fit = (keyId: number, owned: number, over: Partial<CollectionFit> = {}): CollectionFit => ({
  keyId,
  commanders: [keyId],
  identity: RED,
  deckCount: 100,
  signature: [10],
  ownedSignature: [owned * 0.2],
  signatureSquares: [2],
  plays: 6400,
  ownedPlays: 3700,
  ...over,
});

describe('chanceOfOwning', () => {
  it('reads only the cards the identity may play', () => {
    expect(chanceOfOwning(POOL, RED, 1)).toEqual([0.1]);
    expect(chanceOfOwning(POOL, RED | GREEN, 1)[0]).toBeCloseTo(20 / 300);
    expect(chanceOfOwning(POOL, GREEN, 1)).toEqual([0.05]);
  });

  it('is 0 for a band with no cards', () => {
    expect(chanceOfOwning(POOL, RED, 2)).toEqual([0.1, 0]);
  });
});

describe('fitScore', () => {
  it('is 0 when the collection holds what chance would give it', () => {
    expect(fitScore(fit(1, 5), [0.1])).toBeCloseTo(0);
  });

  it('counts standard deviations above chance', () => {
    // 5 of 50 expected; the spread is sqrt(50 × 0.1 × 0.9) cards.
    expect(fitScore(fit(1, 20), [0.1])).toBeCloseTo(15 / Math.sqrt(4.5));
  });

  it('asks more of a larger collection for the same signature', () => {
    expect(fitScore(fit(1, 20), [0.3])).toBeLessThan(fitScore(fit(1, 20), [0.1]));
  });

  it('trusts a broad signature over a narrow one at the same share owned', () => {
    const narrow = fit(2, 0, { signature: [1], ownedSignature: [0.4], signatureSquares: [0.2] });
    expect(fitScore(fit(1, 20), [0.1])).toBeGreaterThan(fitScore(narrow, [0.1]));
  });

  it('is 0 without a signature, or when chance is certain', () => {
    expect(fitScore(fit(1, 0, { signature: [0], signatureSquares: [0] }), [0.1])).toBe(0);
    expect(fitScore(fit(1, 50), [1])).toBe(0);
  });
});

describe('rankCommanderFits', () => {
  it('orders by fit, marks what stands out and leaves nobody out', () => {
    const ranked = rankCommanderFits([fit(1, 6), fit(2, 20), fit(3, 30), fit(4, 5), fit(5, 1)], POOL, { floor: 3.5, minShare: 0 });
    expect(ranked.map((r) => [r.fit.keyId, r.standsOut])).toEqual([
      [3, true],
      [2, true],
      [1, false],
      [4, false],
      [5, false],
    ]);
  });

  it('needs a fair share of an average deck too, without moving the order', () => {
    const fits = [fit(1, 30, { ownedPlays: 640 }), fit(2, 20)];
    const ranked = rankCommanderFits(fits, POOL, { floor: 3.5, minShare: 0.3 });
    expect(ranked.map((r) => [r.fit.keyId, r.standsOut])).toEqual([
      [1, false],
      [2, true],
    ]);
  });

  it('breaks ties by deck count, then key', () => {
    const fits = [fit(3, 20), fit(2, 20), fit(1, 20, { deckCount: 50 })];
    expect(rankCommanderFits(fits, POOL, { floor: 0, minShare: 0 }).map((r) => r.fit.keyId)).toEqual([2, 3, 1]);
  });

  it('returns nothing for no commanders, and marks none for an empty collection', () => {
    expect(rankCommanderFits([], POOL, { floor: 0, minShare: 0 })).toEqual([]);
    expect(rankCommanderFits([fit(1, 0)], [], { floor: 3.5, minShare: 0 }).map((r) => r.standsOut)).toEqual([false]);
  });
});

describe('listMatches', () => {
  const pairs = [
    fit(1, 30, { commanders: [10, 20] }),
    fit(2, 28, { commanders: [20, 30] }),
    fit(3, 26, { commanders: [5, 10] }),
    fit(4, 24, { commanders: [30] }),
  ];
  const keys = (ranked: readonly RankedFit[]) => ranked.map((r) => r.fit.keyId);

  it('shows a commander card once, on either side of a pair', () => {
    expect(keys(listMatches(rankCommanderFits(pairs, POOL, { floor: 0, minShare: 0 }), 12))).toEqual([1, 4]);
  });

  it('puts those that stand out first, but lets the score alone decide who is listed', () => {
    const fits = [fit(1, 30, { ownedPlays: 640 }), fit(2, 20), fit(3, 18)];
    const ranked = rankCommanderFits(fits, POOL, { floor: 3.5, minShare: 0.3 });
    expect(keys(listMatches(ranked, 2))).toEqual([2, 1]);
    expect(keys(listMatches(ranked, 1))).toEqual([1]);
  });
});

describe('pickMatches', () => {
  // A + B scores highest and is built; A + C is a new deck with the same commander.
  const [A, B, C] = [10, 20, 30];
  const ranked = rankCommanderFits([fit(1, 30, { commanders: [A, B] }), fit(2, 28, { commanders: [A, C] })], POOL, {
    floor: 0,
    minShare: 0,
  });
  const keys = ({ fresh, built }: ReturnType<typeof pickMatches>) => [fresh.map((r) => r.fit.keyId), built.map((r) => r.fit.keyId)];

  it('keeps a new pairing whose commander is in a deck already built', () => {
    expect(keys(pickMatches(ranked, new Set([commandersKey([A, B])])))).toEqual([[2], [1]]);
  });

  it('knows a built pair whichever way round it was saved', () => {
    expect(keys(pickMatches(ranked, new Set([commandersKey([B, A])])))).toEqual([[2], [1]]);
  });

  it('shows one pairing per commander while none is built', () => {
    expect(keys(pickMatches(ranked, new Set()))).toEqual([[1], []]);
  });
});

describe('averageDeckOwned', () => {
  it('gives whole cards of an average deck', () => {
    expect(averageDeckOwned(fit(1, 20))).toEqual({ owned: 37, cards: 64 });
    expect(averageDeckOwned({ plays: 0, ownedPlays: 0, deckCount: 0 })).toEqual({ owned: 0, cards: 0 });
  });
});

describe('collectionMatchPercent', () => {
  it('counts every slot but the nonland cards as filled', () => {
    expect(collectionMatchPercent({ owned: 26, cards: 62 })).toBe(64);
    expect(collectionMatchPercent({ owned: 62, cards: 62 })).toBe(100);
  });
});

describe('cardsCovered', () => {
  const twins = new Map([
    [1, 1],
    [2, 1],
    [3, 1],
  ]);

  it('lets a spare copy stand in for one twin, and a single copy for none', () => {
    expect(cardsCovered(new Map([[2, 1]]), twins)).toEqual([2]);
    expect(cardsCovered(new Map([[2, 2]]), twins)).toEqual([1, 2]);
    expect(cardsCovered(new Map([[2, 9]]), twins)).toEqual([1, 2, 3]);
  });

  it('never invents a twin already owned, and ignores empty rows', () => {
    expect(
      cardsCovered(
        new Map([
          [1, 2],
          [2, 1],
          [7, 4],
          [8, 0],
        ]),
        twins,
      ),
    ).toEqual([1, 2, 3, 7]);
  });
});
