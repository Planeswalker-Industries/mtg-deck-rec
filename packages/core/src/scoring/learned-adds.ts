import { z } from 'zod';
import type { ScoreBreakdown, ScoreComponent } from '../contract';
import { cardCategory } from './add';

/**
 * The learned add score (v1): a conditional logit fitted on held-out decks (`cli eval:ranker`) over what the app
 * already serves for every candidate, in place of `weights.add`'s hand-set blend, for nonland cards. Lands keep the
 * blend: the fit never saw them.
 *
 * Its weights live in their own row, `app_config.learned_ranker`, which the scoring settings fold in as
 * `scoring.learned`. Without the row, adds and builds rank as before. The feature list is fixed here and repeated in the
 * row; a row fitted on another list is refused, so code and weights can't drift apart.
 *
 * Left out on purpose: the role and curve gaps (their fitted weights are negative, since a deck short of ramp is
 * usually one that runs little ramp, and the score would steer players away from filling gaps; builds fill roles
 * through their quotas), and a card's age (not served).
 */

/** The features, in the order the weights apply. */
export const LEARNED_ADD_FEATURES = [
  'commander rate (logit)',
  'colour baseline (logit)',
  'commander rate × decks',
  'baseline × decks',
  'play rate unknown',
  'pair affinity',
  'staple score',
  'mana value',
  'instant',
  'sorcery',
  'artifact',
  'enchantment',
  'planeswalker',
  'battle',
] as const;
export type LearnedAddFeature = (typeof LEARNED_ADD_FEATURES)[number];
const FEATURE_INDEX = Object.fromEntries(LEARNED_ADD_FEATURES.map((f, i) => [f, i])) as Record<LearnedAddFeature, number>;

/** The score component each feature counts toward in a suggestion's breakdown; null for those it doesn't explain. */
const FEATURE_COMPONENT: Record<LearnedAddFeature, ScoreComponent | null> = {
  'commander rate (logit)': 'corpus',
  'colour baseline (logit)': 'corpus',
  'commander rate × decks': 'corpus',
  'baseline × decks': 'corpus',
  'play rate unknown': 'corpus',
  'pair affinity': 'deck',
  'staple score': 'staple',
  'mana value': null,
  instant: null,
  sorcery: null,
  artifact: null,
  enchantment: null,
  planeswalker: null,
  battle: null,
};

/** The card types that get a column; creatures are the reference (no column), lands are never scored here. */
const CATEGORY_FEATURES: Partial<Record<string, LearnedAddFeature>> = {
  instant: 'instant',
  sorcery: 'sorcery',
  artifact: 'artifact',
  enchantment: 'enchantment',
  planeswalker: 'planeswalker',
  battle: 'battle',
};

/** Rates below one deck in ten thousand are below what the corpus can resolve; logits are taken above it. */
const PROB_FLOOR = 1e-4;

const finite = z.number().refine(Number.isFinite, 'must be finite');

/** `app_config.learned_ranker`: the fitted weights, the fit set's feature means and spreads, and the calibration. */
export const learnedRankerSchema = z
  .object({
    version: z.literal(1),
    features: z.array(z.string()),
    weights: z.array(finite),
    mean: z.array(finite),
    scale: z.array(finite.refine((n) => n > 0, 'must be positive')),
    /**
     * Maps the linear score onto the blend's 0–1 scale, total = σ(slope · score + intercept), fitted so the owned
     * boost, the buy list's margin and the build's floors keep their meaning. Monotone: the order is the model's.
     */
    calibration: z.object({ slope: finite.refine((n) => n > 0, 'must be positive'), intercept: finite }),
    /** Where and when it was fitted, for the record. */
    fittedOn: z.string(),
  })
  .refine(
    (c) =>
      c.features.length === LEARNED_ADD_FEATURES.length &&
      c.features.every((f, i) => f === LEARNED_ADD_FEATURES[i]) &&
      [c.weights, c.mean, c.scale].every((xs) => xs.length === LEARNED_ADD_FEATURES.length),
    `the feature list must be exactly: ${LEARNED_ADD_FEATURES.join(', ')}`,
  );

export type LearnedRanker = z.infer<typeof learnedRankerSchema>;

/** `app_config.learned_ranker`, validated; null for a missing row. Throws on a malformed one. */
export function parseLearnedRanker(value: unknown): LearnedRanker | null {
  if (value === null || value === undefined) return null;
  const parsed = learnedRankerSchema.safeParse(value);
  if (!parsed.success) throw new Error(`app_config.learned_ranker is malformed: ${parsed.error.message}`);
  return parsed.data;
}

export const logitOf = (p: number): number => {
  const q = Math.min(1 - PROB_FLOOR, Math.max(PROB_FLOOR, p));
  return Math.log(q / (1 - q));
};

/** A card's play rates as logits; null when too few decks could have run it to say (`evidence.limited`). */
export function rateLogits(rates: {
  baseline: number;
  commanderRate: { inclusion: number } | null;
  evidence: { limited: boolean };
}): { pop: number; base: number } | null {
  if (rates.evidence.limited) return null;
  return { pop: logitOf(rates.commanderRate?.inclusion ?? rates.baseline), base: logitOf(rates.baseline) };
}

/**
 * The rates an unknown card is scored at: the median of the other candidates', so a new card is neither buried nor
 * promoted (as `neutralCorpusValue` does for the blend).
 */
export function neutralRateLogits(known: readonly { pop: number; base: number }[]): { pop: number; base: number } {
  const median = (xs: number[]) => {
    if (xs.length === 0) return 0;
    const sorted = xs.sort((a, b) => a - b);
    const mid = Math.floor(sorted.length / 2);
    return sorted.length % 2 === 1 ? (sorted[mid] ?? 0) : ((sorted[mid - 1] ?? 0) + (sorted[mid] ?? 0)) / 2;
  };
  return { pop: median(known.map((k) => k.pop)), base: median(known.map((k) => k.base)) };
}

export interface LearnedAddInput {
  /** `rateLogits` of the card, or null when unknown. */
  rates: { pop: number; base: number } | null;
  /** `neutralRateLogits` over the deck's candidates. */
  neutral: { pop: number; base: number };
  /** The commanders' decks behind the rates (`RankCorpus.effectiveDeckCount`). */
  effectiveDeckCount: number;
  /** The card's deck affinity (`deckAffinity(...).value`, 0–1); null without pairs. */
  affinity: number | null;
  /** The card's global staple score, 0–1. */
  staple: number;
  manaValue: number;
  typeLine: string;
}

/** The feature vector, in `LEARNED_ADD_FEATURES` order. */
export function learnedAddFeatures(input: LearnedAddInput): Float64Array {
  const x = new Float64Array(LEARNED_ADD_FEATURES.length);
  const { pop, base } = input.rates ?? input.neutral;
  const decks = Math.log1p(input.effectiveDeckCount);
  x[FEATURE_INDEX['commander rate (logit)']] = pop;
  x[FEATURE_INDEX['colour baseline (logit)']] = base;
  x[FEATURE_INDEX['commander rate × decks']] = pop * decks;
  x[FEATURE_INDEX['baseline × decks']] = base * decks;
  x[FEATURE_INDEX['play rate unknown']] = input.rates === null ? 1 : 0;
  // −ln(1 − v) undoes the affinity's squash (raw / (raw + halfValue)) up to its scale: 0 with no pull, unbounded above.
  x[FEATURE_INDEX['pair affinity']] = input.affinity === null ? 0 : -Math.log(1 - Math.min(input.affinity, 1 - PROB_FLOOR));
  x[FEATURE_INDEX['staple score']] = input.staple;
  x[FEATURE_INDEX['mana value']] = input.manaValue;
  const category = CATEGORY_FEATURES[cardCategory(input.typeLine)];
  if (category) x[FEATURE_INDEX[category]] = 1;
  return x;
}

/** Each feature's contribution to the linear score, w · (x − mean) / scale. */
function contributions(x: Float64Array, ranker: LearnedRanker): Float64Array {
  const c = new Float64Array(x.length);
  for (let j = 0; j < x.length; j++) c[j] = ((ranker.weights[j] ?? 0) * ((x[j] ?? 0) - (ranker.mean[j] ?? 0))) / (ranker.scale[j] ?? 1);
  return c;
}

/** The linear score: higher ranks higher. Only differences between a deck's candidates mean anything. */
export function learnedLinearScore(x: Float64Array, ranker: LearnedRanker): number {
  return contributions(x, ranker).reduce((s, v) => s + v, 0);
}

const COMPONENTS: readonly ScoreComponent[] = ['tag', 'manaValue', 'staple', 'corpus', 'votes', 'role', 'curve', 'deck', 'mana'];

/**
 * A suggestion's score from the learned ranker, in the blend's shape. `total` is the calibrated score. The breakdown
 * shares it among the components that pushed the card above the fit set's average candidate, by how much each pushed:
 * each such component carries its share as its weight and the total as its value, so total = Σ value × weight still
 * holds and "Why this card" reads each share as before. A card nothing pushed above average has no breakdown.
 */
export function learnedAddBreakdown(x: Float64Array, ranker: LearnedRanker): ScoreBreakdown {
  const c = contributions(x, ranker);
  const linear = c.reduce((s, v) => s + v, 0);
  const total = 1 / (1 + Math.exp(-(ranker.calibration.slope * linear + ranker.calibration.intercept)));
  const pushed = new Map<ScoreComponent, number>();
  LEARNED_ADD_FEATURES.forEach((f, j) => {
    const component = FEATURE_COMPONENT[f];
    if (component) pushed.set(component, (pushed.get(component) ?? 0) + (c[j] ?? 0));
  });
  const positive = [...pushed].filter(([, v]) => v > 0);
  const sum = positive.reduce((s, [, v]) => s + v, 0);
  const components = Object.fromEntries(COMPONENTS.map((k) => [k, null])) as Record<ScoreComponent, number | null>;
  const effectiveWeights = Object.fromEntries(COMPONENTS.map((k) => [k, 0])) as Record<ScoreComponent, number>;
  for (const [component, v] of positive) {
    components[component] = total;
    effectiveWeights[component] = v / sum;
  }
  return { total, components, effectiveWeights };
}
