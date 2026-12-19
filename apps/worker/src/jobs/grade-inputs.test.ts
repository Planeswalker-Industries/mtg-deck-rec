import { describe, expect, it } from 'vitest';
import { THEME_TAG_MAX_CARDS, THEME_TAG_MIN_CARDS } from './deck-health';
import {
  findJobs,
  gradeReader,
  NO_GRADE_INPUTS,
  playRates,
  PRICE_FLOOR_USD,
  priceInputs,
  pricedAboveRegular,
  separateJobs,
  weightedMedian,
  type GradeCard,
} from './grade-inputs';

const RED = 8;
const GREEN = 16;

const spell = (manaValue: number, identity = RED): GradeCard => ({ manaValue, identity, legal: true, isBasicLand: false, nonland: true });

/**
 * A catalog where tags 0 ('parent') and 1 ('child', below parent) and 2 ('other') are jobs, 3 ('rare') is on too few
 * spells and 4 ('broad') on too many. Filler cards 1000+ carry the tags so each reaches its count.
 */
function world() {
  const tagIds = ['parent', 'child', 'other', 'rare', 'broad', 'sibling'];
  const ancestors = { child: ['parent'], sibling: ['parent'] };
  const cards = new Map<number, GradeCard>();
  const cardTags = new Map<number, number[]>();
  let next = 1000;
  const fill = (tags: number[], n: number) => {
    for (let i = 0; i < n; i++) {
      cards.set(next, spell(2));
      cardTags.set(next++, tags);
    }
  };
  fill([0, 1], THEME_TAG_MIN_CARDS);
  fill([0, 5], THEME_TAG_MIN_CARDS);
  fill([2], THEME_TAG_MIN_CARDS);
  fill([3], THEME_TAG_MIN_CARDS - 1);
  fill([4], THEME_TAG_MAX_CARDS + 1);
  return { tagIds, ancestors, cards, cardTags };
}

describe('findJobs', () => {
  it('takes tags held by THEME_TAG_MIN_CARDS to THEME_TAG_MAX_CARDS spells', () => {
    const w = world();
    const jobs = findJobs(w, w.cards);
    expect([...jobs.isJob].sort()).toEqual([0, 1, 2, 5]);
  });

  it('drops a tag when the card holds a job below it', () => {
    const w = world();
    w.cards.set(1, spell(3));
    w.cardTags.set(1, [0, 1, 2]);
    w.cards.set(2, spell(3));
    w.cardTags.set(2, [0]);
    const jobs = findJobs(w, w.cards);
    expect(jobs.cardJobs.get(1)).toEqual([1, 2]);
    expect(jobs.cardJobs.get(2)).toEqual([0]);
  });

  it('counts only legal spells and gives lands no job', () => {
    const w = world();
    w.cards.set(1, { ...spell(0), nonland: false });
    w.cardTags.set(1, [2]);
    const jobs = findJobs(w, w.cards);
    expect(jobs.cardJobs.has(1)).toBe(false);
  });
});

describe('separateJobs', () => {
  it('counts jobs under a shared job once, and unrelated jobs apart', () => {
    const w = world();
    const jobs = findJobs(w, w.cards);
    expect(separateJobs([1, 5], jobs)).toBe(1);
    expect(separateJobs([1, 2], jobs)).toBe(2);
    expect(separateJobs([1, 5, 2], jobs)).toBe(2);
    expect(separateJobs([], jobs)).toBe(0);
  });
});

describe('weightedMedian', () => {
  it('counts each value by its weight', () => {
    expect(weightedMedian([1, 2, 3, 10], [0, 0, 1, 5])).toBe(10);
    expect(weightedMedian([1, 2, 3], [1, 1, 1])).toBe(2);
  });
  it('is the plain median when nothing has weight', () => {
    expect(weightedMedian([5, 1, 3], [0, 0, 0])).toBe(3);
  });
});

describe('gradeReader', () => {
  /** Job 2 ('other'): the fillers at mana value 2, then cards 1 to 4 at 3 and 5, and an off-colour one. */
  function graded() {
    const w = world();
    w.cards.set(1, spell(3));
    w.cards.set(2, spell(3));
    w.cards.set(3, spell(5));
    w.cards.set(4, spell(1, GREEN));
    w.cards.set(5, spell(3));
    for (const id of [1, 2, 3, 4]) w.cardTags.set(id, [2]);
    w.cardTags.set(5, [0, 1, 2]);
    const jobs = findJobs(w, w.cards);
    const play = new Map<number, number>([
      [1, 0.1],
      [2, 0.3],
      [3, 0.05],
      [4, 0.9],
    ]);
    for (const id of jobs.cardsByJob.get(2) ?? []) if (id >= 1000) play.set(id, 0.01);
    return { read: gradeReader({ cards: w.cards, jobs, play, prices: new Map([[1, 2.5]]) }), jobs };
  }

  it("reads efficiency against the job's play-weighted median in the commander's colours", () => {
    const { read } = graded();
    // Red cards of the job: 30 fillers at 2 (0.3 together), 1 and 2 at 3 (0.4), 3 at 5: the median is 3.
    expect(read(1, RED).efficiencyBest).toBe(0);
    expect(read(3, RED).efficiencyBest).toBe(-2);
    // Under red-green, card 4 (0.9 at 1) moves the median to 1.
    expect(read(1, RED | GREEN).efficiencyBest).toBe(-2);
  });

  it('reads the share of the job at the same mana value', () => {
    const { read } = graded();
    expect(read(1, RED).jobShare).toBeCloseTo(0.1 / 0.4);
    expect(read(2, RED).jobShare).toBeCloseTo(0.3 / 0.4);
  });

  it('reads separate jobs, best and mean efficiency over them', () => {
    const { read } = graded();
    const inputs = read(5, RED);
    expect(inputs.jobsAtOnce).toBeCloseTo(Math.log1p(2));
    expect(inputs.efficiencyBest).toBeGreaterThanOrEqual(inputs.efficiencyMean);
    expect(inputs.noJob).toBe(0);
  });

  it('gives a card without a job the no-job columns, its price kept', () => {
    const { read } = graded();
    expect(read(999, RED)).toEqual(NO_GRADE_INPUTS);
  });

  it('reads the price', () => {
    const { read } = graded();
    expect(read(1, RED).logPrice).toBeCloseTo(Math.log(2.5));
    expect(read(1, RED).noPrice).toBe(0);
    expect(read(2, RED).noPrice).toBe(1);
  });
});

describe('priceInputs', () => {
  it('logs the price with a floor, and says when there is none', () => {
    expect(priceInputs(4)).toEqual({ logPrice: Math.log(4), noPrice: 0 });
    expect(priceInputs(0)).toEqual({ logPrice: Math.log(PRICE_FLOOR_USD), noPrice: 0 });
    expect(priceInputs(null)).toEqual({ logPrice: 0, noPrice: 1 });
    expect(priceInputs(undefined)).toEqual({ logPrice: 0, noPrice: 1 });
  });
});

describe('pricedAboveRegular', () => {
  it('finds a card priced at a collector or foil printing above its regular one', () => {
    expect(
      pricedAboveRegular([
        { cardId: 1, cheapestUsd: 0.5, lowestNonfoilUsd: 0.5 },
        { cardId: 2, cheapestUsd: 40, lowestNonfoilUsd: 1 },
        { cardId: 3, cheapestUsd: 3, lowestNonfoilUsd: null },
        { cardId: 4, cheapestUsd: null, lowestNonfoilUsd: null },
      ]),
    ).toEqual([2]);
  });
});

describe('playRates', () => {
  const cards = new Map([
    [1, { identity: RED, releaseMonth: '2024-01' }],
    [2, { identity: RED | GREEN, releaseMonth: null }],
    [3, { identity: RED, releaseMonth: null }],
  ]);

  it("counts only the decks that could have run the card, and never the app's picks", () => {
    const decks = [
      { identity: RED, month: '2023-06', cardIds: [3] },
      { identity: RED, month: '2024-02', cardIds: [1, 3] },
      { identity: RED | GREEN, month: '2024-03', cardIds: [1, 2, 3], appPlacedIds: [3] },
      { identity: GREEN, month: '2024-03', cardIds: [] },
    ];
    const rates = playRates(decks, cards, 1);
    expect(rates.get(1)).toBe(1);
    expect(rates.get(2)).toBe(1);
    expect(rates.get(3)).toBeCloseTo(2 / 3);
  });

  it('reads 0 where fewer than minDecks could have run the card', () => {
    const rates = playRates([{ identity: RED | GREEN, month: '2024-03', cardIds: [2] }], cards, 2);
    expect(rates.has(2)).toBe(false);
  });
});
