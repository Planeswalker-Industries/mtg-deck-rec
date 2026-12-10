import { z } from 'zod';
import type { ScoreBreakdown, ScoreComponent } from '../contract';
import { BRACKET_BANDS, bandOf, MID_BAND_BRACKET } from '../formats/commander/bracket';
import { cardCategory } from './add';
import type { BracketBandCounts } from './corpus';

/**
 * The learned add score: a conditional logit fitted on held-out decks (`cli eval:ranker`) over what the app
 * already serves for every candidate, in place of `weights.add`'s hand-set blend, for nonland cards. Lands keep the
 * blend: the fit never saw them.
 *
 * Its weights live in their own row, `app_config.learned_ranker`, which the scoring settings fold in as
 * `scoring.learned`. Without the row, adds and builds rank as before. The feature list is fixed here and repeated in the
 * row; a row fitted on another list is refused, so code and weights can't drift apart.
 *
 * Version 2 (T114) adds the bracket the player asked for and the card's age (`LEARNED_ADD_FEATURES_V2`); its row carries
 * the shrink priors it was fitted with (`params`). A version 1 row keeps scoring on the v1 features alone.
 *
 * Version 3 (T122, evaluation only: nothing serves plans) adds the deck's plan (`plans.ts`): the card's lift under the
 * deck's plan mixture θ, and its probability under it. The probability is the colours' rate times the lift over a
 * per-deck constant, so beside v2's colour baseline one of the two may add nothing; the fit decides. Its row names the
 * plan fit and the prior weight θ was mixed with (`plans`), since the caller computes θ.
 *
 * Version 4 (T125, evaluation only: nothing serves EASE) adds the deck's EASE score (`ease.ts`): the commander's own
 * model, and for a commander under EASE's deck floor its colour identity's model in a column of its own. Its row names
 * the EASE fit (`ease`), since the caller fits the models. Like the affinity, the score moves as a build grows.
 *
 * Left out on purpose: the role and curve gaps (their fitted weights are negative, since a deck short of ramp is
 * usually one that runs little ramp, and the score would steer players away from filling gaps; builds fill roles
 * through their quotas).
 */

/** The v1 features, in the order the weights apply. */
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
/** The v2 features: v1's, in the same columns, then the bracket asked for and the card's age. */
export const LEARNED_ADD_FEATURES_V2 = [
  ...LEARNED_ADD_FEATURES,
  'bracket tilt',
  'game changer',
  'game changer × bracket',
  'commander bracket lift',
  'card age (log months)',
  'new card',
] as const;
/** The v3 features: v2's, in the same columns, then the deck's plan. */
export const LEARNED_ADD_FEATURES_V3 = [...LEARNED_ADD_FEATURES_V2, 'plan lift (log)', 'plan probability (log)'] as const;
/** The v4 features: v2's, in the same columns, then the deck's EASE score (own model, colour-identity fallback). */
export const LEARNED_ADD_FEATURES_V4 = [...LEARNED_ADD_FEATURES_V2, 'ease', 'ease colour fallback'] as const;
export type LearnedAddFeature = (typeof LEARNED_ADD_FEATURES_V3)[number] | (typeof LEARNED_ADD_FEATURES_V4)[number];
const FEATURE_INDEX = Object.fromEntries(LEARNED_ADD_FEATURES_V3.map((f, i) => [f, i])) as Record<
  (typeof LEARNED_ADD_FEATURES_V3)[number],
  number
>;
/** The v4 EASE columns, after v2's. */
export const EASE_OWN_COLUMN = LEARNED_ADD_FEATURES_V4.indexOf('ease');
export const EASE_COLOUR_COLUMN = LEARNED_ADD_FEATURES_V4.indexOf('ease colour fallback');
/** The feature list of each row version. */
const FEATURES_BY_VERSION = {
  1: LEARNED_ADD_FEATURES,
  2: LEARNED_ADD_FEATURES_V2,
  3: LEARNED_ADD_FEATURES_V3,
  4: LEARNED_ADD_FEATURES_V4,
} as const;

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
  'bracket tilt': 'corpus',
  'game changer': null,
  'game changer × bracket': null,
  'commander bracket lift': 'corpus',
  'card age (log months)': null,
  'new card': null,
  'plan lift (log)': 'deck',
  'plan probability (log)': 'deck',
  ease: 'deck',
  'ease colour fallback': 'deck',
};

/** The card types that get a column; creatures are the reference (no column), lands are never scored here. */
const CATEGORY_FEATURES: Partial<Record<string, (typeof LEARNED_ADD_FEATURES)[number]>> = {
  instant: 'instant',
  sorcery: 'sorcery',
  artifact: 'artifact',
  enchantment: 'enchantment',
  planeswalker: 'planeswalker',
  battle: 'battle',
};

/** Rates below one deck in ten thousand are below what the corpus can resolve; logits are taken above it. */
const PROB_FLOOR = 1e-4;
/** Plan lifts are taken as logs above this, a thousandth of the colours' rate: a card no plan in the mixture keeps (or
 * one the plan fit never saw) has lift 0, and on the K 100 fit 1% of kept lifts already sit below it. */
export const PLAN_LIFT_FLOOR = 1e-3;
/** 'YYYY-MM': four year digits, a dash, two month digits. */
const YEAR_LENGTH = 4;
const MONTH_LENGTH = 7;
const MONTHS_PER_YEAR = 12;

const finite = z.number().refine(Number.isFinite, 'must be finite');
const positive = finite.refine((n) => n > 0, 'must be positive');

/** The v2 features' fitted constants, kept in the row so the app computes them as the fit did. */
const learnedV2ParamsSchema = z.object({
  /** Corpus decks of prior toward the card's overall rate when tilting it toward a band. */
  tiltPriorDecks: positive,
  /** The commanders' decks of prior toward the card's rate under them when lifting it toward a band. */
  commanderBandPriorDecks: positive,
  /** A card this many months old or younger is new: the corpus has barely caught up with it. */
  newCardMonths: z.number().int().nonnegative(),
});
export type LearnedV2Params = z.infer<typeof learnedV2ParamsSchema>;

/** What the caller needs to compute a v3 row's plan inputs as the fit did. */
const learnedPlanParamsSchema = z.object({
  /** The plan fit θ comes from: K, background, seed, snapshot and split, as the eval names it. */
  model: z.string().min(1),
  /** θ = (1 − w) · the deck's fold-in + w · its commander's plan mix. */
  priorWeight: finite.refine((n) => n >= 0 && n <= 1, 'must be within 0–1'),
});
export type LearnedPlanParams = z.infer<typeof learnedPlanParamsSchema>;

/** The EASE fit a v4 row's weights were fitted on (`EaseOptions` and the deck floor), so the caller fits the same. */
const learnedEaseParamsSchema = z.object({
  ridgeShare: positive,
  maxItems: z.number().int().positive(),
  minSupport: z.number().int().positive(),
  /** Commanders with fewer training decks than this read their colour identity's model. */
  minDecks: z.number().int().positive(),
});
export type LearnedEaseParams = z.infer<typeof learnedEaseParamsSchema>;

/** What every row version holds. */
const rowShape = {
  features: z.array(z.string()),
  weights: z.array(finite),
  mean: z.array(finite),
  scale: z.array(finite.refine((n) => n > 0, 'must be positive')),
  /**
   * Maps the linear score onto the blend's 0–1 scale, total = σ(slope · score + intercept), fitted so the owned
   * boost, the buy list's margin and the build's floors keep their meaning. Monotone: the order is the model's.
   */
  calibration: z.object({ slope: positive, intercept: finite }),
  /** Where and when it was fitted, for the record. */
  fittedOn: z.string(),
};

/** A row's lists match its version's features exactly, so code and weights can't drift apart. */
const matchesFeatures = (list: readonly string[]) => (c: { features: string[]; weights: number[]; mean: number[]; scale: number[] }) =>
  c.features.length === list.length &&
  c.features.every((f, i) => f === list[i]) &&
  [c.weights, c.mean, c.scale].every((xs) => xs.length === list.length);

/**
 * `app_config.learned_ranker`: the fitted weights, the fit set's feature means and spreads, and the calibration; v2 adds
 * its params.
 */
export const learnedRankerSchema = z.discriminatedUnion('version', [
  z
    .object({ version: z.literal(1), ...rowShape })
    .refine(matchesFeatures(LEARNED_ADD_FEATURES), `the feature list must be exactly: ${LEARNED_ADD_FEATURES.join(', ')}`),
  z
    .object({ version: z.literal(2), ...rowShape, params: learnedV2ParamsSchema })
    .refine(matchesFeatures(LEARNED_ADD_FEATURES_V2), `the feature list must be exactly: ${LEARNED_ADD_FEATURES_V2.join(', ')}`),
  z
    .object({ version: z.literal(3), ...rowShape, params: learnedV2ParamsSchema, plans: learnedPlanParamsSchema })
    .refine(matchesFeatures(LEARNED_ADD_FEATURES_V3), `the feature list must be exactly: ${LEARNED_ADD_FEATURES_V3.join(', ')}`),
  z
    .object({ version: z.literal(4), ...rowShape, params: learnedV2ParamsSchema, ease: learnedEaseParamsSchema })
    .refine(matchesFeatures(LEARNED_ADD_FEATURES_V4), `the feature list must be exactly: ${LEARNED_ADD_FEATURES_V4.join(', ')}`),
]);

export type LearnedRanker = z.infer<typeof learnedRankerSchema>;
/** How to compute a row's features: its version, and from v2 on its params. */
export type LearnedFeatureSpec = { version: 1 } | { version: 2 | 3 | 4; params: LearnedV2Params };

/** The feature list a row version's weights apply to. */
export const learnedFeatureList = (version: LearnedRanker['version']): readonly LearnedAddFeature[] => FEATURES_BY_VERSION[version];

/** A date's month as 'YYYY-MM', in UTC: the month a card's age is taken against. */
export const monthOf = (date: Date): string => date.toISOString().slice(0, MONTH_LENGTH);

/** Months since year 0 for a 'YYYY-MM' month, so two months subtract. */
export const monthIndex = (month: string): number =>
  Number(month.slice(0, YEAR_LENGTH)) * MONTHS_PER_YEAR + Number(month.slice(YEAR_LENGTH + 1, MONTH_LENGTH)) - 1;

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
  /** The bracket and age inputs; required for v2 and v3 features. */
  v2?: LearnedV2Input;
  /** The deck's plan inputs; required for v3 features. */
  plan?: LearnedPlanInput;
  /** The deck's EASE inputs; required for v4 features. */
  ease?: LearnedEaseInput;
}

/**
 * A card's EASE scores against the deck (`ease.ts`): from the commander's own model, else 0; and from its colour
 * identity's model when it has no own model, else 0. A card outside the model reads the model's neutral score.
 */
export interface LearnedEaseInput {
  own: number;
  colour: number;
}

/** A card under the deck's plan mixture θ (`plans.ts`). */
export interface LearnedPlanInput {
  /** Σ_k θ_k · H_kc (`mixtureLift`): the card's lift over its colours' rate; 0 when no plan in θ keeps it. */
  lift: number;
  /** B_gc (`colourRate`): the colours' rate of the card in the plan fit; 0 for a card the fit never saw. */
  colourRate: number;
  /** Σ_k θ_k · Σ_c B_gc · H_kc (`mixtureCards`): the deck's expected cards under θ, the same for every candidate. */
  expectedCards: number;
}

/**
 * The v2 inputs, as served. Band counts are [low, mid, high] (`BRACKET_BANDS`); null where unknown (a derived pair, rows
 * the precompute hasn't filled), which reads as no tilt and no lift.
 */
export interface LearnedV2Input {
  /** The bracket the player asked for (`RecContext.bracket`). */
  bracket: number;
  gameChanger: boolean;
  /** The commanders' decks running the card per band, at their weights (`CardPlayRates.bandDecksWith`). */
  bandDecksWith: BracketBandCounts | null;
  /** The commanders' decks per band, at their weights (`RankCorpus.bandDeckCounts`). */
  bandDeckCounts: BracketBandCounts | null;
  /** Corpus decks running the card per band (`CardPlayRates.globalBandDecksWith`). */
  globalBandDecksWith: BracketBandCounts | null;
  /** Corpus decks per band (`RankCorpus.globalBandDeckCounts`). */
  globalBandDeckCounts: BracketBandCounts | null;
  /** The card's first-printing month, 'YYYY-MM'; null when unknown. */
  releaseMonth: string | null;
  /** The month the card's age is taken against, 'YYYY-MM': the server's current month (the deck's, in the evaluation). */
  month: string;
}

const sum = (xs: readonly number[]) => xs.reduce((s, v) => s + v, 0);

/**
 * How much more of the band's decks run the card than of all decks: ln(band rate / overall rate), the band rate shrunk
 * toward the overall rate by `priorDecks`. Both rates come from the same counts, so a card counted only since its
 * printing compares like with like. 0 when unknown or never run.
 */
function bandTilt(decksWith: BracketBandCounts | null, decks: BracketBandCounts | null, band: number, priorDecks: number): number {
  if (!decksWith || !decks) return 0;
  const total = sum(decks);
  const p = total > 0 ? sum(decksWith) / total : 0;
  if (p <= 0) return 0;
  return Math.log(((decksWith[band] ?? 0) + priorDecks * p) / ((decks[band] ?? 0) + priorDecks) / p);
}

/**
 * The commanders' own lean: logit of the card's rate in their decks of the asked band, shrunk toward its rate in all
 * their decks by `priorDecks`, less the logit of that overall rate. 0 when unknown (a derived pair) or empty.
 */
function commanderLift(decksWith: BracketBandCounts | null, decks: BracketBandCounts | null, band: number, priorDecks: number): number {
  if (!decksWith || !decks) return 0;
  const total = sum(decks);
  if (total <= 0) return 0;
  const q = sum(decksWith) / total;
  return logitOf(((decksWith[band] ?? 0) + priorDecks * q) / ((decks[band] ?? 0) + priorDecks)) - logitOf(q);
}

/** The feature vector, in the order of the spec's version (`learnedFeatureList`); v1 without a spec. */
export function learnedAddFeatures(input: LearnedAddInput, spec: LearnedFeatureSpec = { version: 1 }): Float64Array {
  const x = new Float64Array(learnedFeatureList(spec.version).length);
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
  if (spec.version === 1) return x;

  const v2 = input.v2;
  if (!v2) throw new Error('learned ranker v2 features need the bracket and age inputs');
  const { params } = spec;
  const band = BRACKET_BANDS.indexOf(bandOf(v2.bracket));
  const gc = v2.gameChanger ? 1 : 0;
  x[FEATURE_INDEX['bracket tilt']] = bandTilt(v2.globalBandDecksWith, v2.globalBandDeckCounts, band, params.tiltPriorDecks);
  x[FEATURE_INDEX['game changer']] = gc;
  x[FEATURE_INDEX['game changer × bracket']] = gc * (v2.bracket - MID_BAND_BRACKET);
  x[FEATURE_INDEX['commander bracket lift']] = commanderLift(v2.bandDecksWith, v2.bandDeckCounts, band, params.commanderBandPriorDecks);
  // A card printed after the month asked (a preview) is age 0; an unknown printing is age 0 and not new.
  const age = v2.releaseMonth === null ? 0 : Math.max(0, monthIndex(v2.month) - monthIndex(v2.releaseMonth));
  x[FEATURE_INDEX['card age (log months)']] = Math.log1p(age);
  x[FEATURE_INDEX['new card']] = v2.releaseMonth !== null && age <= params.newCardMonths ? 1 : 0;
  if (spec.version === 2) return x;
  if (spec.version === 4) {
    const ease = input.ease;
    if (!ease) throw new Error('learned ranker v4 features need the EASE inputs');
    x[EASE_OWN_COLUMN] = ease.own;
    x[EASE_COLOUR_COLUMN] = ease.colour;
    return x;
  }

  const plan = input.plan;
  if (!plan) throw new Error('learned ranker v3 features need the plan inputs');
  if (!(plan.expectedCards > 0)) throw new Error('learned ranker v3 features need a plan mixture with expected cards');
  const lift = Math.log(Math.max(plan.lift, PLAN_LIFT_FLOOR));
  x[FEATURE_INDEX['plan lift (log)']] = lift;
  x[FEATURE_INDEX['plan probability (log)']] = Math.log(Math.max(plan.colourRate, PROB_FLOOR)) + lift - Math.log(plan.expectedCards);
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
  learnedFeatureList(ranker.version).forEach((f, j) => {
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
