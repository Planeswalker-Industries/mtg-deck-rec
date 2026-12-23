import { describe, expect, it } from 'vitest';
import {
  EASE_FIT_KEYS,
  LEARNED_ADD_FEATURES,
  LEARNED_ADD_FEATURES_V2,
  LEARNED_ADD_FEATURES_V4,
  LEARNED_ADD_FEATURES_V5,
  LEARNED_GRADE_FEATURES,
  easeFitMismatch,
  learnedAddBreakdown,
  learnedAddFeatures,
  learnedLinearScore,
  neutralRateLogits,
  parseLearnedRanker,
  rateLogits,
  monthOf,
  type EaseFitKey,
  type LearnedAddInput,
  type LearnedEaseParams,
  type LearnedGradeInput,
  type LearnedRanker,
  type LearnedV2Input,
  type LearnedV2Params,
} from './learned-adds';
import type { ScoreBreakdown } from '../contract';
import { parseScoringConfig } from './config';
import { byStaple } from './rank';
import { TEST_SCORING } from './test-config';

const n = LEARNED_ADD_FEATURES.length;
const at = (name: (typeof LEARNED_ADD_FEATURES)[number]) => LEARNED_ADD_FEATURES.indexOf(name);

type LearnedV1 = Extract<LearnedRanker, { version: 1 }>;

/** Weights on the commander rate and pair affinity only, standardised around 0 with spread 1. */
const ranker = (over: Partial<LearnedV1> = {}): LearnedV1 => {
  const weights = new Array<number>(n).fill(0);
  weights[at('commander rate (logit)')] = 1;
  weights[at('pair affinity')] = 0.5;
  return {
    version: 1,
    features: [...LEARNED_ADD_FEATURES],
    weights,
    mean: new Array<number>(n).fill(0),
    scale: new Array<number>(n).fill(1),
    calibration: { slope: 1, intercept: 0 },
    fittedOn: 'test',
    ...over,
  };
};

const input = (over: Partial<LearnedAddInput> = {}): LearnedAddInput => ({
  rates: { pop: 0, base: 0 },
  neutral: { pop: -1, base: -2 },
  effectiveDeckCount: 0,
  affinity: null,
  staple: 0,
  manaValue: 2,
  typeLine: 'Creature — Elf',
  ...over,
});

describe('parseLearnedRanker', () => {
  it('reads a missing row as no ranker', () => {
    expect(parseLearnedRanker(null)).toBeNull();
    expect(parseLearnedRanker(undefined)).toBeNull();
  });

  it('refuses weights fitted on another feature list', () => {
    expect(() => parseLearnedRanker({ ...ranker(), features: ['commander rate (logit)'] })).toThrow(/feature list/);
    expect(() => parseLearnedRanker({ ...ranker(), weights: [1] })).toThrow();
  });

  it('accepts a well-formed row', () => {
    expect(parseLearnedRanker(ranker())?.weights).toHaveLength(n);
  });
});

describe('rateLogits and neutralRateLogits', () => {
  it('leaves an unknown card to the neutral rates', () => {
    expect(rateLogits({ baseline: 0.5, commanderRate: null, evidence: { limited: true } })).toBeNull();
    const known = rateLogits({ baseline: 0.5, commanderRate: { inclusion: 0.5 }, evidence: { limited: false } });
    expect(known?.pop).toBeCloseTo(0);
    expect(
      neutralRateLogits([
        { pop: 1, base: 0 },
        { pop: 3, base: 2 },
        { pop: 2, base: 1 },
      ]),
    ).toEqual({ pop: 2, base: 1 });
  });
});

describe('learnedAddFeatures', () => {
  it('scores an unknown card at the neutral rates and flags it', () => {
    const x = learnedAddFeatures(input({ rates: null }));
    expect(x[at('commander rate (logit)')]).toBe(-1);
    expect(x[at('colour baseline (logit)')]).toBe(-2);
    expect(x[at('play rate unknown')]).toBe(1);
  });

  it('sets one card-type column, none for a creature', () => {
    expect(learnedAddFeatures(input({ typeLine: 'Instant' }))[at('instant')]).toBe(1);
    const creature = learnedAddFeatures(input());
    for (const t of ['instant', 'sorcery', 'artifact', 'enchantment', 'planeswalker', 'battle'] as const) expect(creature[at(t)]).toBe(0);
    // An artifact creature is a creature.
    expect(learnedAddFeatures(input({ typeLine: 'Artifact Creature — Golem' }))[at('artifact')]).toBe(0);
  });

  it('grows the pair affinity column without bound as the affinity nears 1', () => {
    const low = learnedAddFeatures(input({ affinity: 0.2 }))[at('pair affinity')] ?? 0;
    const high = learnedAddFeatures(input({ affinity: 0.9 }))[at('pair affinity')] ?? 0;
    expect(low).toBeCloseTo(-Math.log(0.8));
    expect(high).toBeGreaterThan(low);
  });
});

describe('learnedAddBreakdown', () => {
  it('ranks by the linear score and keeps total = Σ value × weight', () => {
    const strong = learnedAddFeatures(input({ rates: { pop: 2, base: 0 }, affinity: 0.5 }));
    const weak = learnedAddFeatures(input({ rates: { pop: -2, base: 0 } }));
    expect(learnedLinearScore(strong, ranker())).toBeGreaterThan(learnedLinearScore(weak, ranker()));
    const b = learnedAddBreakdown(strong, ranker(), null);
    const sum = Object.entries(b.effectiveWeights).reduce((s, [k, w]) => s + w * (b.components[k as keyof typeof b.components] ?? 0), 0);
    expect(sum).toBeCloseTo(b.total);
    expect(b.effectiveWeights.corpus).toBeGreaterThan(b.effectiveWeights.deck);
    expect(b.effectiveWeights.corpus + b.effectiveWeights.deck).toBeCloseTo(1);
  });

  it('calibrates monotonically onto 0–1', () => {
    const r = ranker({ calibration: { slope: 0.5, intercept: -1 } });
    const lo = learnedAddBreakdown(learnedAddFeatures(input({ rates: { pop: -3, base: 0 } })), r, null).total;
    const hi = learnedAddBreakdown(learnedAddFeatures(input({ rates: { pop: 3, base: 0 } })), r, null).total;
    expect(lo).toBeGreaterThan(0);
    expect(hi).toBeLessThan(1);
    expect(hi).toBeGreaterThan(lo);
    expect(learnedAddBreakdown(learnedAddFeatures(input()), r, null).total).toBeCloseTo(1 / (1 + Math.exp(1)));
  });

  it('gives no breakdown to a card nothing pushed above average', () => {
    const b = learnedAddBreakdown(learnedAddFeatures(input({ rates: { pop: -2, base: 0 } })), ranker(), null);
    expect(Object.values(b.effectiveWeights).every((w) => w === 0)).toBe(true);
  });

  // As fitted on both live rows: the staple weight is negative, so a card printed less than average is pushed up.
  const antiStaple = () => {
    const base = ranker();
    const weights = [...base.weights];
    weights[at('staple score')] = -1;
    const mean = [...base.mean];
    mean[at('staple score')] = 0.5;
    return ranker({ weights, mean });
  };
  const scored = (pop: number, staple: number) =>
    learnedAddBreakdown(learnedAddFeatures(input({ rates: { pop, base: 0 }, staple })), antiStaple(), staple);

  it('gives the staple score no row, and keeps the raw score at weight 0', () => {
    const b = scored(1, 0.1);
    expect(b.effectiveWeights.staple).toBe(0);
    expect(b.components.staple).toBe(0.1);
    expect(b.effectiveWeights.corpus).toBeCloseTo(1);
    expect(b.components.corpus).toBeCloseTo(b.total);
  });

  it('gives no breakdown when the staple score alone pushed the card up, without moving its total', () => {
    const b = scored(0, 0.1);
    expect(b.total).toBeCloseTo(1 / (1 + Math.exp(-0.4)));
    expect(Object.values(b.effectiveWeights).every((w) => w === 0)).toBe(true);
    expect(b.components.staple).toBe(0.1);
  });

  it('breaks an exact tie with the wider staple first', () => {
    // The staple weight is 0 here, so the two cards' totals are equal.
    const [narrow, wide] = [0.1, 0.9].map((staple) => learnedAddBreakdown(learnedAddFeatures(input({ staple })), ranker(), staple)) as [
      ScoreBreakdown,
      ScoreBreakdown,
    ];
    expect(wide.total).toBe(narrow.total);
    expect([narrow, wide].sort(byStaple)).toEqual([wide, narrow]);
  });
});

const n2 = LEARNED_ADD_FEATURES_V2.length;
const at2 = (name: (typeof LEARNED_ADD_FEATURES_V2)[number]) => LEARNED_ADD_FEATURES_V2.indexOf(name);
const PARAMS: LearnedV2Params = { tiltPriorDecks: 100, commanderBandPriorDecks: 20, newCardMonths: 6 };

/** A v2 row weighing the commander rate, the bracket tilt and Game Changers at the asked bracket. */
const rankerV2 = (over: Record<string, unknown> = {}): LearnedRanker => {
  const weights = new Array<number>(n2).fill(0);
  weights[at2('commander rate (logit)')] = 1;
  weights[at2('bracket tilt')] = 1;
  weights[at2('game changer × bracket')] = 1;
  return {
    version: 2,
    features: [...LEARNED_ADD_FEATURES_V2],
    weights,
    mean: new Array<number>(n2).fill(0),
    scale: new Array<number>(n2).fill(1),
    calibration: { slope: 1, intercept: 0 },
    params: PARAMS,
    fittedOn: 'test',
    ...over,
  } as LearnedRanker;
};

/** Even bands everywhere: 1,000 decks a band, the card in 10% of each; no tilt, no lift. */
const v2 = (over: Partial<LearnedV2Input> = {}): LearnedV2Input => ({
  bracket: 3,
  gameChanger: false,
  bandDecksWith: [10, 10, 10, 0],
  bandDeckCounts: [100, 100, 100, 0],
  globalBandDecksWith: [100, 100, 100, 0],
  globalBandDeckCounts: [1000, 1000, 1000, 0],
  releaseMonth: '2020-01',
  month: '2026-12',
  ...over,
});
const features2 = (over: Partial<LearnedV2Input> = {}, base: Partial<LearnedAddInput> = {}) =>
  learnedAddFeatures(input({ ...base, v2: v2(over) }), { version: 2, params: PARAMS });

describe('learned ranker v2', () => {
  it('keeps the v1 features as its first columns', () => {
    expect(LEARNED_ADD_FEATURES_V2.slice(0, n)).toEqual([...LEARNED_ADD_FEATURES]);
    const one = learnedAddFeatures(input({ affinity: 0.4 }));
    const two = features2({}, { affinity: 0.4 });
    expect(one).toHaveLength(n);
    expect(two).toHaveLength(n2);
    expect([...two.slice(0, n)]).toEqual([...one]);
  });

  it('parses a v2 row with its params, and refuses one without them or on the v1 list', () => {
    expect(parseLearnedRanker(rankerV2())?.version).toBe(2);
    const { params: _params, ...bare } = rankerV2() as LearnedRanker & { params: unknown };
    expect(() => parseLearnedRanker(bare)).toThrow();
    expect(() => parseLearnedRanker(rankerV2({ features: [...LEARNED_ADD_FEATURES] }))).toThrow(/feature list/);
    expect(() => parseLearnedRanker({ ...ranker(), version: 3 })).toThrow();
  });

  it('refuses to compute v2 features without the bracket inputs', () => {
    expect(() => learnedAddFeatures(input(), { version: 2, params: PARAMS })).toThrow(/v2/);
  });

  it('tilts a card toward the band its decks lean to, shrunk toward its overall rate', () => {
    // The card runs in 30% of high decks and 5% of the others: overall 40/300.
    const leaning = { globalBandDecksWith: [50, 50, 300, 0] as [number, number, number, number] };
    const high = features2({ ...leaning, bracket: 5 })[at2('bracket tilt')] ?? 0;
    const low = features2({ ...leaning, bracket: 1 })[at2('bracket tilt')] ?? 0;
    const p = 400 / 3000;
    expect(high).toBeCloseTo(Math.log((300 + 100 * p) / (1000 + 100) / p));
    expect(high).toBeGreaterThan(0);
    expect(low).toBeLessThan(0);
    expect(features2()[at2('bracket tilt')]).toBeCloseTo(0);
  });

  it('lifts a card the commander runs more at the asked band, relative to its own rate there', () => {
    const lift = (bracket: number) => features2({ bracket, bandDecksWith: [2, 10, 48, 0] })[at2('commander bracket lift')] ?? 0;
    expect(lift(4)).toBeGreaterThan(0);
    expect(lift(2)).toBeLessThan(0);
    const q = 60 / 300;
    const logit = (v: number) => Math.log(v / (1 - v));
    expect(lift(4)).toBeCloseTo(logit((48 + 20 * q) / (100 + 20)) - logit(q));
  });

  it('leaves every feature as it was whatever the cedh group holds (T139: rows without bandMatched score as before)', () => {
    for (const bracket of [2, 3, 4, 5]) {
      const without = features2({ bracket, bandDecksWith: [2, 10, 48, 0], globalBandDecksWith: [50, 50, 300, 0] });
      const withCedh = features2({
        bracket,
        bandDecksWith: [2, 10, 48, 40],
        bandDeckCounts: [100, 100, 100, 60],
        globalBandDecksWith: [50, 50, 300, 700],
        globalBandDeckCounts: [1000, 1000, 1000, 900],
      });
      expect([...withCedh]).toEqual([...without]);
    }
  });

  it('reads unknown bands as no tilt and no lift', () => {
    const x = features2({ bandDecksWith: null, bandDeckCounts: null, globalBandDecksWith: null, globalBandDeckCounts: null, bracket: 5 });
    expect(x[at2('bracket tilt')]).toBe(0);
    expect(x[at2('commander bracket lift')]).toBe(0);
    const empty = features2({ bandDeckCounts: [0, 0, 0, 0], globalBandDeckCounts: [0, 0, 0, 0], bracket: 5 });
    expect(empty[at2('bracket tilt')]).toBe(0);
    expect(empty[at2('commander bracket lift')]).toBe(0);
  });

  it('centres Game Changers on the middle bracket', () => {
    const gc = (bracket: number) => features2({ gameChanger: true, bracket });
    expect(gc(3)[at2('game changer')]).toBe(1);
    expect(gc(3)[at2('game changer × bracket')]).toBe(0);
    expect(gc(5)[at2('game changer × bracket')]).toBe(2);
    expect(gc(1)[at2('game changer × bracket')]).toBe(-2);
    expect(features2({ bracket: 5 })[at2('game changer × bracket')]).toBe(0);
  });

  it('ages a card from its first printing to the month passed in, and flags new ones', () => {
    const old = features2({ releaseMonth: '2024-12', month: '2026-12' });
    expect(old[at2('card age (log months)')]).toBeCloseTo(Math.log1p(24));
    expect(old[at2('new card')]).toBe(0);
    const fresh = features2({ releaseMonth: '2026-07', month: '2026-12' });
    expect(fresh[at2('card age (log months)')]).toBeCloseTo(Math.log1p(5));
    expect(fresh[at2('new card')]).toBe(1);
    // A preview (printed after the month asked) is new at age 0; an unknown printing is neither.
    const preview = features2({ releaseMonth: '2027-02' });
    expect(preview[at2('card age (log months)')]).toBe(0);
    expect(preview[at2('new card')]).toBe(1);
    const unknown = features2({ releaseMonth: null });
    expect(unknown[at2('card age (log months)')]).toBe(0);
    expect(unknown[at2('new card')]).toBe(0);
  });

  it('scores a Game Changer higher at bracket 5 than at bracket 2', () => {
    const r = rankerV2();
    const at = (bracket: number) => learnedLinearScore(features2({ gameChanger: true, bracket }), r);
    expect(at(5)).toBeGreaterThan(at(2));
    const b = learnedAddBreakdown(features2({ bracket: 5, globalBandDecksWith: [50, 50, 300, 0] }), r, null);
    const sum = Object.entries(b.effectiveWeights).reduce((s, [k, w]) => s + w * (b.components[k as keyof typeof b.components] ?? 0), 0);
    expect(sum).toBeCloseTo(b.total);
  });

  it('writes the month as YYYY-MM in UTC', () => {
    expect(monthOf(new Date('2026-12-31T23:59:00Z'))).toBe('2026-12');
    expect(monthOf(new Date('2027-01-01T00:00:00Z'))).toBe('2027-01');
  });
});

describe('scoring settings', () => {
  it('fold a learned ranker in, and treat it as optional', () => {
    const base = parseScoringConfig(structuredClone(TEST_SCORING));
    expect(base.learned).toBeUndefined();
    expect(parseScoringConfig({ ...structuredClone(TEST_SCORING), learned: ranker() }).learned?.version).toBe(1);
    expect(() => parseScoringConfig({ ...structuredClone(TEST_SCORING), learned: { ...ranker(), features: [] } })).toThrow();
  });
});

describe('learned ranker v4 (EASE, T125)', () => {
  const EASE_PARAMS = { ridgeShare: 0.25, maxItems: 1000, minSupport: 2, minDecks: 20 };
  const rankerV4 = (over: Record<string, unknown> = {}): LearnedRanker => {
    const dims = LEARNED_ADD_FEATURES_V4.length;
    return {
      version: 4,
      features: [...LEARNED_ADD_FEATURES_V4],
      weights: new Array<number>(dims).fill(0),
      mean: new Array<number>(dims).fill(0),
      scale: new Array<number>(dims).fill(1),
      calibration: { slope: 1, intercept: 0 },
      params: PARAMS,
      ease: EASE_PARAMS,
      fittedOn: 'test',
      ...over,
    } as LearnedRanker;
  };

  it("keeps v2's columns first, then the own and colour EASE scores", () => {
    expect(LEARNED_ADD_FEATURES_V4.slice(0, n2)).toEqual([...LEARNED_ADD_FEATURES_V2]);
    const four = learnedAddFeatures(input({ affinity: 0.4, v2: v2(), ease: { own: 0.7, colour: -0.2 } }), { version: 4, params: PARAMS });
    expect([...four.slice(0, n2)]).toEqual([...features2({}, { affinity: 0.4 })]);
    expect([...four.slice(n2)]).toEqual([0.7, -0.2]);
  });

  it('parses a v4 row with its EASE params, and refuses one without them or on the v2 list', () => {
    expect(parseLearnedRanker(rankerV4())?.version).toBe(4);
    const { ease: _ease, ...bare } = rankerV4() as LearnedRanker & { ease: unknown };
    expect(() => parseLearnedRanker(bare)).toThrow();
    expect(() => parseLearnedRanker(rankerV4({ features: [...LEARNED_ADD_FEATURES_V2] }))).toThrow(/feature list/);
  });

  it('refuses to compute v4 features without the EASE inputs', () => {
    expect(() => learnedAddFeatures(input({ v2: v2() }), { version: 4, params: PARAMS })).toThrow(/EASE/);
  });
});

describe('learned ranker v5 (the card grade, T131)', () => {
  const GRADE: LearnedGradeInput = {
    efficiencyBest: 1,
    efficiencyMean: 0.5,
    jobShare: 0.25,
    jobsAtOnce: Math.log1p(2),
    noJob: 0,
    logPrice: Math.log(3),
    noPrice: 0,
    commanderTagProfile: 0.3,
    commanderTagsCosine: 0.2,
    untagged: 0,
    commanderTribe: 1.5,
    namesCommanderTribe: 1,
    commanderKeywords: Math.log1p(1),
    similarRateLogit: -2,
    similarTags: 0.1,
  };
  const rankerV5 = (over: Record<string, unknown> = {}): LearnedRanker => {
    const dims = LEARNED_ADD_FEATURES_V5.length;
    return {
      version: 5,
      features: [...LEARNED_ADD_FEATURES_V5],
      weights: new Array<number>(dims).fill(0),
      mean: new Array<number>(dims).fill(0),
      scale: new Array<number>(dims).fill(1),
      calibration: { slope: 1, intercept: 0 },
      params: PARAMS,
      fittedOn: 'test',
      ...over,
    } as LearnedRanker;
  };

  it("keeps v2's columns first, then the grade's in their order", () => {
    expect(LEARNED_ADD_FEATURES_V5.slice(0, n2)).toEqual([...LEARNED_ADD_FEATURES_V2]);
    const five = learnedAddFeatures(input({ affinity: 0.4, v2: v2(), grade: GRADE }), { version: 5, params: PARAMS });
    expect(five).toHaveLength(n2 + LEARNED_GRADE_FEATURES.length);
    expect([...five.slice(0, n2)]).toEqual([...features2({}, { affinity: 0.4 })]);
    expect([...five.slice(n2)]).toEqual([1, 0.5, 0.25, Math.log1p(2), 0, Math.log(3), 0, 0.3, 0.2, 0, 1.5, 1, Math.log1p(1), -2, 0.1]);
  });

  it('parses a v5 row, and refuses it on any other list', () => {
    expect(parseLearnedRanker(rankerV5())?.version).toBe(5);
    expect(() => parseLearnedRanker(rankerV5({ features: [...LEARNED_ADD_FEATURES_V2] }))).toThrow(/feature list/);
    expect(() => parseLearnedRanker(rankerV5({ features: [...LEARNED_ADD_FEATURES_V4] }))).toThrow(/feature list/);
    const shuffled = [...LEARNED_ADD_FEATURES_V5];
    shuffled.reverse();
    expect(() => parseLearnedRanker(rankerV5({ features: shuffled }))).toThrow(/feature list/);
    const { params: _params, ...bare } = rankerV5() as LearnedRanker & { params: unknown };
    expect(() => parseLearnedRanker(bare)).toThrow();
  });

  it('refuses to compute v5 features without the grade inputs', () => {
    expect(() => learnedAddFeatures(input({ v2: v2() }), { version: 5, params: PARAMS })).toThrow(/grade/);
  });

  it('adds nothing to "Why this card": every grade column explains no component', () => {
    const dims = LEARNED_ADD_FEATURES_V5.length;
    const weights = new Array<number>(dims).fill(0);
    for (let j = n2; j < dims; j++) weights[j] = 1;
    const row = rankerV5({ weights });
    const breakdown = learnedAddBreakdown(learnedAddFeatures(input({ v2: v2(), grade: GRADE }), row), row, null);
    expect(Object.values(breakdown.effectiveWeights).every((w) => w === 0)).toBe(true);
  });
});

describe('easeFitMismatch', () => {
  const fitted: LearnedEaseParams = { ridgeShare: 0.25, maxItems: 1000, minSupport: 2, minDecks: 20, links: 50, neutralQuantile: 0.9 };
  const changed: Record<EaseFitKey, number> = {
    ridgeShare: 0.5,
    maxItems: 500,
    minSupport: 3,
    minDecks: 10,
    links: 25,
    neutralQuantile: 0.5,
  };

  it('finds no difference when every setting matches', () => {
    expect(easeFitMismatch(fitted, { ...fitted })).toBeNull();
  });

  it.each(EASE_FIT_KEYS)('names %s when it alone differs', (key) => {
    expect(easeFitMismatch(fitted, { ...fitted, [key]: changed[key] })).toBe(key);
  });

  it.each(EASE_FIT_KEYS)('names %s when the live settings lack it', (key) => {
    const live: Partial<Record<EaseFitKey, number>> = { ...fitted };
    delete live[key];
    expect(easeFitMismatch(fitted, live)).toBe(key);
  });

  it('names links or neutralQuantile when the row was fitted without it', () => {
    const { links: _links, ...noLinks } = fitted;
    expect(easeFitMismatch(noLinks, fitted)).toBe('links');
    const { neutralQuantile: _neutral, ...noNeutral } = fitted;
    expect(easeFitMismatch(noNeutral, fitted)).toBe('neutralQuantile');
  });
});
