import { describe, expect, it } from 'vitest';
import {
  THEME_TAG_MAX_CARDS,
  THEME_TAG_MIN_CARDS,
  commanderFit,
  commanderTagVector,
  commanderTribes,
  creatureSubtypes,
  creatureTypes,
  EMPTY_TAG_PROFILE,
  keywordNamer,
  namedTypesOf,
  similarKeys,
  similarRate,
  singleTypePatterns,
  TAG_PRIOR_SLOTS,
  tagLift,
  typePattern,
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
} from './grade';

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

describe('the commander fit', () => {
  const stats = { idf: (t: number) => [1, 2, 0.5][t] ?? 0, share: (t: number) => [0.1, 0.01, 0][t] ?? 0 };

  it("tagLift reads a profile's shares against the corpus's, smoothed by TAG_PRIOR_SLOTS", () => {
    const profile = { slots: 1000, counts: [300, 10] };
    const lift0 = Math.log((300 + TAG_PRIOR_SLOTS * 0.1) / (1000 + TAG_PRIOR_SLOTS) / 0.1);
    const lift1 = Math.log((10 + TAG_PRIOR_SLOTS * 0.01) / (1000 + TAG_PRIOR_SLOTS) / 0.01);
    expect(tagLift([0, 1], profile, stats)).toBeCloseTo((1 * lift0 + 2 * lift1) / 3);
    // A tag no deck runs (share 0) counts nothing; no tags reads 0; an empty profile reads the corpus, lift 0.
    expect(tagLift([2], profile, stats)).toBe(0);
    expect(tagLift([], profile, stats)).toBe(0);
    expect(tagLift([0, 1], EMPTY_TAG_PROFILE, stats)).toBeCloseTo(0);
  });

  it('reads creature types from any face, multi-word types whole', () => {
    expect(creatureSubtypes('Legendary Creature — Elf Druid')).toEqual(['elf', 'druid']);
    expect(creatureSubtypes('Creature — Time Lord Doctor')).toEqual(['time lord', 'doctor']);
    expect(creatureSubtypes('Instant — Adventure // Creature — Human Knight')).toEqual(['human', 'knight']);
    expect(creatureSubtypes('Artifact — Equipment')).toEqual([]);
  });

  it('a card names a set of types exactly when it names one of them alone', () => {
    const types = ['elf', 'wolf', 'faerie', 'fox', 'time lord'];
    const patterns = singleTypePatterns(types);
    for (const text of [
      'other elves you control',
      'create a 2/2 wolf',
      'wolves and foxes',
      'a self-reliant elfin',
      'time lords travel',
      'faeries',
    ]) {
      const named = namedTypesOf(text, patterns);
      for (const subset of [['elf'], ['wolf', 'fox'], ['faerie'], ['time lord', 'elf']])
        expect(typePattern(subset)!.test(text)).toBe(subset.some((t) => named.includes(t)));
    }
    expect(namedTypesOf('wolves and foxes', patterns)).toEqual(['wolf', 'fox']);
  });

  it("finds the commanders' own and named tribes, plurals as their type", () => {
    const types = creatureTypes([
      ['elf', 2],
      ['wolf', 3],
      ['faerie', 4],
    ]);
    const tribes = commanderTribes([{ typeLine: 'Legendary Creature — Elf Warrior', text: 'other wolves and faeries you control' }], types);
    expect([...tribes.own]).toEqual(['elf', 'warrior']);
    expect([...tribes.named].sort()).toEqual(['faerie', 'wolf']);
  });

  it('similarKeys leaves out the set itself, ranks by cosine and breaks ties by key', () => {
    const v = (entries: [string, number][]) => new Map(entries);
    const mine = v([['t1', 1]]);
    const keys: [string, Map<string, number>][] = [
      ['5', v([['t1', 1]])],
      ['3', v([['t1', 1]])],
      ['9', v([['t2', 1]])],
      [
        '7',
        v([
          ['t1', 1],
          ['t2', 1],
        ]),
      ],
    ];
    expect(similarKeys(mine, keys, '5').map((s) => s.key)).toEqual(['3', '7']);
    expect(similarKeys(mine, keys, null).map((s) => s.key)).toEqual(['3', '5', '7']);
  });

  it('similarRate shrinks each key toward the baseline and skips keys whose colours forbid the card', () => {
    const keys = [
      { weight: 0.5, decks: 80, identity: RED, decksWith: () => 40 },
      { weight: 0.5, decks: 30, identity: GREEN, decksWith: () => 30 },
    ];
    expect(similarRate(1, RED, 0.1, keys, 20)).toBeCloseTo((0.5 * (40 + 20 * 0.1)) / (80 + 20) / 0.5);
    expect(similarRate(1, RED | GREEN, 0.1, keys, 20)).toBe(0.1);
  });

  it('commanderFit reads the cosine, tribe, keywords and an untagged card', () => {
    const commander = commanderTagVector([[0, 1]], stats);
    const ctx = {
      stats,
      types: { idf: new Map([['elf', 2.5]]) },
      ownTags: EMPTY_TAG_PROFILE,
      similarTags: EMPTY_TAG_PROFILE,
      commanderTags: commander.vector,
      commanderNorm: commander.norm,
      tribes: { own: new Set(['elf']), named: new Set<string>() },
      namesKeyword: keywordNamer('creatures you control have flying'),
      similarRate: () => 0.5,
    };
    const fit = commanderFit(1, { tags: [1], subtypes: ['elf'], namesTribe: true, keywords: ['flying', 'flash'] }, ctx);
    expect(fit.commanderTagsCosine).toBeCloseTo(2 / Math.sqrt(5));
    expect(fit.commanderTribe).toBe(2.5);
    expect(fit.namesCommanderTribe).toBe(1);
    expect(fit.commanderKeywords).toBeCloseTo(Math.log(2));
    expect(fit.similarRateLogit).toBeCloseTo(0);
    expect(commanderFit(2, { tags: [], subtypes: [], namesTribe: false, keywords: [] }, ctx).untagged).toBe(1);
  });
});
