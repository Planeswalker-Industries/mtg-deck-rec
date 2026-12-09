import { describe, expect, it } from 'vitest';
import {
  LEARNED_ADD_FEATURES,
  LEARNED_ADD_FEATURES_V2,
  LEARNED_ADD_FEATURES_V3,
  LEARNED_ADD_FEATURES_V4,
  learnedAddBreakdown,
  learnedAddFeatures,
  learnedLinearScore,
  neutralRateLogits,
  parseLearnedRanker,
  PLAN_LIFT_FLOOR,
  rateLogits,
  monthOf,
  type LearnedAddInput,
  type LearnedPlanInput,
  type LearnedPlanParams,
  type LearnedRanker,
  type LearnedV2Input,
  type LearnedV2Params,
} from './learned-adds';
import { buildPlanModel, colourRate, mixtureCards, mixtureLift } from './plans';
import { parseScoringConfig } from './config';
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
    const b = learnedAddBreakdown(strong, ranker());
    const sum = Object.entries(b.effectiveWeights).reduce((s, [k, w]) => s + w * (b.components[k as keyof typeof b.components] ?? 0), 0);
    expect(sum).toBeCloseTo(b.total);
    expect(b.effectiveWeights.corpus).toBeGreaterThan(b.effectiveWeights.deck);
    expect(b.effectiveWeights.corpus + b.effectiveWeights.deck).toBeCloseTo(1);
  });

  it('calibrates monotonically onto 0–1', () => {
    const r = ranker({ calibration: { slope: 0.5, intercept: -1 } });
    const lo = learnedAddBreakdown(learnedAddFeatures(input({ rates: { pop: -3, base: 0 } })), r).total;
    const hi = learnedAddBreakdown(learnedAddFeatures(input({ rates: { pop: 3, base: 0 } })), r).total;
    expect(lo).toBeGreaterThan(0);
    expect(hi).toBeLessThan(1);
    expect(hi).toBeGreaterThan(lo);
    expect(learnedAddBreakdown(learnedAddFeatures(input()), r).total).toBeCloseTo(1 / (1 + Math.exp(1)));
  });

  it('gives no breakdown to a card nothing pushed above average', () => {
    const b = learnedAddBreakdown(learnedAddFeatures(input({ rates: { pop: -2, base: 0 } })), ranker());
    expect(Object.values(b.effectiveWeights).every((w) => w === 0)).toBe(true);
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
  bandDecksWith: [10, 10, 10],
  bandDeckCounts: [100, 100, 100],
  globalBandDecksWith: [100, 100, 100],
  globalBandDeckCounts: [1000, 1000, 1000],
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
    const leaning = { globalBandDecksWith: [50, 50, 300] as [number, number, number] };
    const high = features2({ ...leaning, bracket: 5 })[at2('bracket tilt')] ?? 0;
    const low = features2({ ...leaning, bracket: 1 })[at2('bracket tilt')] ?? 0;
    const p = 400 / 3000;
    expect(high).toBeCloseTo(Math.log((300 + 100 * p) / (1000 + 100) / p));
    expect(high).toBeGreaterThan(0);
    expect(low).toBeLessThan(0);
    expect(features2()[at2('bracket tilt')]).toBeCloseTo(0);
  });

  it('lifts a card the commander runs more at the asked band, relative to its own rate there', () => {
    const lift = (bracket: number) => features2({ bracket, bandDecksWith: [2, 10, 48] })[at2('commander bracket lift')] ?? 0;
    expect(lift(4)).toBeGreaterThan(0);
    expect(lift(2)).toBeLessThan(0);
    const q = 60 / 300;
    const logit = (v: number) => Math.log(v / (1 - v));
    expect(lift(4)).toBeCloseTo(logit((48 + 20 * q) / (100 + 20)) - logit(q));
  });

  it('reads unknown bands as no tilt and no lift', () => {
    const x = features2({ bandDecksWith: null, bandDeckCounts: null, globalBandDecksWith: null, globalBandDeckCounts: null, bracket: 5 });
    expect(x[at2('bracket tilt')]).toBe(0);
    expect(x[at2('commander bracket lift')]).toBe(0);
    const empty = features2({ bandDeckCounts: [0, 0, 0], globalBandDeckCounts: [0, 0, 0], bracket: 5 });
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
    const b = learnedAddBreakdown(features2({ bracket: 5, globalBandDecksWith: [50, 50, 300] }), r);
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

const n3 = LEARNED_ADD_FEATURES_V3.length;
const at3 = (name: (typeof LEARNED_ADD_FEATURES_V3)[number]) => LEARNED_ADD_FEATURES_V3.indexOf(name);
const PLAN_PARAMS: LearnedPlanParams = { model: 'test plans', priorWeight: 0.5 };

/** A v3 row weighing the plan lift alone. */
const rankerV3 = (over: Record<string, unknown> = {}): LearnedRanker => {
  const weights = new Array<number>(n3).fill(0);
  weights[at3('plan lift (log)')] = 1;
  return {
    version: 3,
    features: [...LEARNED_ADD_FEATURES_V3],
    weights,
    mean: new Array<number>(n3).fill(0),
    scale: new Array<number>(n3).fill(1),
    calibration: { slope: 1, intercept: 0 },
    params: PARAMS,
    plans: PLAN_PARAMS,
    fittedOn: 'test',
    ...over,
  } as LearnedRanker;
};

// A hand-made plan model over one colour identity: plan 0 is a sacrifice plan (cards 11 and 12 at lift 8), plan 1 a
// spellslinger plan (cards 21 and 22 at lift 8); both keep the staple, card 1, at lift 1. Colour rates: the staple 0.6,
// the plan cards 0.05.
const PLAN_IDENTITY = 3;
const planModel = (() => {
  const vocab = Int32Array.of(1, 11, 12, 21, 22);
  const rates = Float32Array.of(0.6, 0.05, 0.05, 0.05, 0.05);
  const planNorm = 0.6 * 1 + 2 * 0.05 * 8;
  return buildPlanModel(
    2,
    Int32Array.of(0, 3, 6),
    Int32Array.of(11, 12, 1, 21, 22, 1),
    Float32Array.of(8, 8, 1, 8, 8, 1),
    vocab,
    Int32Array.of(PLAN_IDENTITY),
    rates,
    Float32Array.of(planNorm, planNorm),
  );
})();
const planInput = (theta: Float32Array, cardId: number): LearnedPlanInput => ({
  lift: mixtureLift(planModel, theta, cardId),
  colourRate: colourRate(planModel, PLAN_IDENTITY, cardId),
  expectedCards: mixtureCards(planModel, theta, PLAN_IDENTITY),
});
const features3 = (plan: LearnedPlanInput, base: Partial<LearnedAddInput> = {}) =>
  learnedAddFeatures(input({ ...base, v2: v2(), plan }), { version: 3, params: PARAMS });
const SACRIFICE = Float32Array.of(0.9, 0.1);

describe('learned ranker v3', () => {
  it('keeps the v2 features as its first columns, and a v2 row scores as before', () => {
    expect(LEARNED_ADD_FEATURES_V3.slice(0, n2)).toEqual([...LEARNED_ADD_FEATURES_V2]);
    const two = features2({}, { affinity: 0.4 });
    const three = features3(planInput(SACRIFICE, 11), { affinity: 0.4 });
    expect(three).toHaveLength(n3);
    expect([...three.slice(0, n2)]).toEqual([...two]);
    // The v2 row ignores the plan inputs entirely: same vector, same score, with or without them.
    const withPlan = learnedAddFeatures(input({ affinity: 0.4, v2: v2(), plan: planInput(SACRIFICE, 11) }), { version: 2, params: PARAMS });
    expect([...withPlan]).toEqual([...two]);
    expect(learnedLinearScore(withPlan, rankerV2())).toBe(learnedLinearScore(two, rankerV2()));
    expect(parseLearnedRanker(rankerV2())?.version).toBe(2);
  });

  it('parses a v3 row with its plan params, and refuses one without them or on the v2 list', () => {
    expect(parseLearnedRanker(rankerV3())?.version).toBe(3);
    const { plans: _plans, ...bare } = rankerV3() as LearnedRanker & { plans: unknown };
    expect(() => parseLearnedRanker(bare)).toThrow();
    expect(() => parseLearnedRanker(rankerV3({ features: [...LEARNED_ADD_FEATURES_V2] }))).toThrow(/feature list/);
    expect(() => parseLearnedRanker(rankerV3({ plans: { model: 'x', priorWeight: 2 } }))).toThrow();
  });

  it('refuses to compute v3 features without the plan inputs or a mixture', () => {
    expect(() => learnedAddFeatures(input({ v2: v2() }), { version: 3, params: PARAMS })).toThrow(/plan inputs/);
    expect(() => features3({ lift: 1, colourRate: 0.1, expectedCards: 0 })).toThrow(/mixture/);
  });

  it("lifts the deck's plan cards above the other plan's, with the staple at lift 1", () => {
    const lift = (cardId: number) => features3(planInput(SACRIFICE, cardId))[at3('plan lift (log)')] ?? 0;
    expect(lift(11)).toBeCloseTo(Math.log(0.9 * 8 + 0.1 * 0));
    expect(lift(21)).toBeCloseTo(Math.log(0.1 * 8));
    expect(lift(1)).toBeCloseTo(0);
    expect(lift(11)).toBeGreaterThan(lift(21));
    const r = rankerV3();
    const score = (cardId: number) => learnedLinearScore(features3(planInput(SACRIFICE, cardId)), r);
    expect(score(11)).toBeGreaterThan(score(1));
    expect(score(1)).toBeGreaterThan(score(21));
  });

  it("gives the card's probability under the mixture: colour rate × lift over the expected cards", () => {
    const x = features3(planInput(SACRIFICE, 11));
    const expected = mixtureCards(planModel, SACRIFICE, PLAN_IDENTITY);
    expect(x[at3('plan probability (log)')]).toBeCloseTo(Math.log((0.05 * 7.2) / expected));
    // The staple is more probable than the deck's own plan card though its lift is lower: the colours' rate counts.
    expect(features3(planInput(SACRIFICE, 1))[at3('plan probability (log)')]).toBeGreaterThan(x[at3('plan probability (log)')] ?? 0);
  });

  it('floors a card no plan keeps', () => {
    const x = features3(planInput(SACRIFICE, 999));
    expect(x[at3('plan lift (log)')]).toBeCloseTo(Math.log(PLAN_LIFT_FLOOR));
    expect(Number.isFinite(x[at3('plan probability (log)')])).toBe(true);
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
