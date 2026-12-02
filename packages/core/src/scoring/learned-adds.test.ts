import { describe, expect, it } from 'vitest';
import {
  LEARNED_ADD_FEATURES,
  learnedAddBreakdown,
  learnedAddFeatures,
  learnedLinearScore,
  neutralRateLogits,
  parseLearnedRanker,
  rateLogits,
  type LearnedAddInput,
  type LearnedRanker,
} from './learned-adds';
import { parseScoringConfig } from './config';
import { TEST_SCORING } from './test-config';

const n = LEARNED_ADD_FEATURES.length;
const at = (name: (typeof LEARNED_ADD_FEATURES)[number]) => LEARNED_ADD_FEATURES.indexOf(name);

/** Weights on the commander rate and pair affinity only, standardised around 0 with spread 1. */
const ranker = (over: Partial<LearnedRanker> = {}): LearnedRanker => {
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

describe('scoring settings', () => {
  it('fold a learned ranker in, and treat it as optional', () => {
    const base = parseScoringConfig(structuredClone(TEST_SCORING));
    expect(base.learned).toBeUndefined();
    expect(parseScoringConfig({ ...structuredClone(TEST_SCORING), learned: ranker() }).learned?.version).toBe(1);
    expect(() => parseScoringConfig({ ...structuredClone(TEST_SCORING), learned: { ...ranker(), features: [] } })).toThrow();
  });
});
