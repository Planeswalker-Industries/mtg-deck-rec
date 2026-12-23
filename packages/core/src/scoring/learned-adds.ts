import { z } from 'zod';
import type { ScoreBreakdown, ScoreComponent } from '../contract';
import { askedBandOf, BRACKET_BANDS, bandOf, MID_BAND_BRACKET } from '../formats/commander/bracket';
import { cardCategory } from './add';
import { bandMatchedRates, countedBandTotal, type BandMatchInput, type BracketBandCounts } from './corpus';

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
 * the shrink priors it was fitted with (`params`). A version 1 row keeps scoring on the v1 features alone. A v2 or v4 row
 * fitted with `params.bandMatched` (T139) reads its play-rate columns in the group the asked bracket reads
 * (`bandMatchedRates`); a row without it reads them over every deck, as before.
 *
 * Version 3 (T122's plan features) was measured and never served, so it was retired; its number isn't reused.
 *
 * Version 4 (T125, evaluation only: nothing serves EASE) adds the deck's EASE score (`ease.ts`): the commander's own
 * model, and for a commander under EASE's deck floor its colour identity's model in a column of its own. Its row names
 * the EASE fit (`ease`), since the caller fits the models. Like the affinity, the score moves as a build grows.
 *
 * Version 5 (T131, the card grade; evaluation only until Build passes its inputs) is v2's columns in the same places,
 * then what a card does against the commander: how efficiently it does its jobs against the other cards doing them, how
 * many separate jobs it does at once, its lowest price as a sign of strength, how well its tags, creature types and
 * keywords fit the commander's decks, and similar commanders' play and tags (`LearnedGradeInput`). No EASE column.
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
/** The v4 features: v2's, in the same columns, then the deck's EASE score (own model, colour-identity fallback). */
export const LEARNED_ADD_FEATURES_V4 = [...LEARNED_ADD_FEATURES_V2, 'ease', 'ease colour fallback'] as const;
/** The card grade's columns (T131), after v2's in a v5 row. */
export const LEARNED_GRADE_FEATURES = [
  'efficiency, best job',
  'efficiency, mean over jobs',
  'job share at its mana value',
  'separate jobs (log)',
  'no job',
  'price (log)',
  'no price',
  'commander tag profile',
  'commander tags cosine',
  'untagged',
  'commander tribe',
  'names commander tribe',
  'commander keywords',
  'similar commanders rate (logit)',
  'similar commanders tags',
] as const;
export type LearnedGradeFeature = (typeof LEARNED_GRADE_FEATURES)[number];
/** The v5 features: v2's, in the same columns, then the card grade's. */
export const LEARNED_ADD_FEATURES_V5 = [...LEARNED_ADD_FEATURES_V2, ...LEARNED_GRADE_FEATURES] as const;
export type LearnedAddFeature = (typeof LEARNED_ADD_FEATURES_V4)[number] | LearnedGradeFeature;
const FEATURE_INDEX = Object.fromEntries(LEARNED_ADD_FEATURES_V4.map((f, i) => [f, i])) as Record<
  (typeof LEARNED_ADD_FEATURES_V4)[number],
  number
>;
/** The v4 EASE columns, after v2's. */
export const EASE_OWN_COLUMN = LEARNED_ADD_FEATURES_V4.indexOf('ease');
export const EASE_COLOUR_COLUMN = LEARNED_ADD_FEATURES_V4.indexOf('ease colour fallback');
/** The feature list of each row version. */
const FEATURES_BY_VERSION = {
  1: LEARNED_ADD_FEATURES,
  2: LEARNED_ADD_FEATURES_V2,
  4: LEARNED_ADD_FEATURES_V4,
  5: LEARNED_ADD_FEATURES_V5,
} as const;

/** The score component each feature counts toward in a suggestion's breakdown; null for those it doesn't explain. */
const FEATURE_COMPONENT: Record<LearnedAddFeature, ScoreComponent | null> = {
  'commander rate (logit)': 'corpus',
  'colour baseline (logit)': 'corpus',
  'commander rate × decks': 'corpus',
  'baseline × decks': 'corpus',
  'play rate unknown': 'corpus',
  'pair affinity': 'deck',
  // Its fitted weight is negative, so a push from it means less printed than average: no row (T128).
  'staple score': null,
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
  ease: 'deck',
  'ease colour fallback': 'deck',
  // The grade's columns explain nothing in "Why this card" (T131): it shows the components it showed before.
  'efficiency, best job': null,
  'efficiency, mean over jobs': null,
  'job share at its mana value': null,
  'separate jobs (log)': null,
  'no job': null,
  'price (log)': null,
  'no price': null,
  'commander tag profile': null,
  'commander tags cosine': null,
  untagged: null,
  'commander tribe': null,
  'names commander tribe': null,
  'commander keywords': null,
  'similar commanders rate (logit)': null,
  'similar commanders tags': null,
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
  /**
   * The play-rate columns (the commander rate, the colour baseline and their `× decks` terms) read the asked bracket's
   * group, the commander's shrunk toward the colours' by `commanderBandPriorDecks` (`bandMatchedRates`, T139). Absent:
   * over every deck.
   */
  bandMatched: z.boolean().optional(),
});
export type LearnedV2Params = z.infer<typeof learnedV2ParamsSchema>;

/**
 * A v5 row's params: v2's, and the corpus settings its grade columns were fitted under (T131). Build serves the row only
 * while they equal the live settings; an evaluation's row file may leave them out.
 */
const learnedV5ParamsSchema = learnedV2ParamsSchema.extend({
  grade: z
    .object({
      /** `app_config.corpus.shrinkAlpha`: the similar commanders' rate shrinks toward the baseline by it. */
      shrinkAlpha: positive,
      /** `app_config.corpus.minDecks`: the colour baseline and the job stats read 0 under it. */
      minDecks: z.number().int().nonnegative(),
    })
    .optional(),
});

/** The EASE fit a v4 row's weights were fitted on (`EaseOptions` and the deck floor), so the caller fits the same. */
const learnedEaseParamsSchema = z.object({
  ridgeShare: positive,
  maxItems: z.number().int().positive(),
  minSupport: z.number().int().positive(),
  /** Commanders with fewer training decks than this read their colour identity's model. */
  minDecks: z.number().int().positive(),
  /** Stored own links per card and candidate quantile used by this fit. */
  links: z.number().int().positive().optional(),
  neutralQuantile: finite.min(0).max(1).optional(),
});
export type LearnedEaseParams = z.infer<typeof learnedEaseParamsSchema>;

/** Every EASE setting a v4 row's fit and `app_config.ease` both hold; the row serves only while all of them agree. */
export const EASE_FIT_KEYS = ['ridgeShare', 'maxItems', 'minSupport', 'minDecks', 'links', 'neutralQuantile'] as const;
export type EaseFitKey = (typeof EASE_FIT_KEYS)[number];

/**
 * The first EASE setting where the row's fit (`fitted`) and the live settings (`app_config.ease`) differ, or null when
 * they are the same fit. A key missing on either side differs from one that is set.
 */
export function easeFitMismatch(fitted: LearnedEaseParams, live: Readonly<Partial<Record<EaseFitKey, number>>>): EaseFitKey | null {
  return EASE_FIT_KEYS.find((key) => fitted[key] !== live[key]) ?? null;
}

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
    .object({ version: z.literal(4), ...rowShape, params: learnedV2ParamsSchema, ease: learnedEaseParamsSchema })
    .refine(matchesFeatures(LEARNED_ADD_FEATURES_V4), `the feature list must be exactly: ${LEARNED_ADD_FEATURES_V4.join(', ')}`),
  z
    .object({ version: z.literal(5), ...rowShape, params: learnedV5ParamsSchema })
    .refine(matchesFeatures(LEARNED_ADD_FEATURES_V5), `the feature list must be exactly: ${LEARNED_ADD_FEATURES_V5.join(', ')}`),
]);

export type LearnedRanker = z.infer<typeof learnedRankerSchema>;
/** How to compute a row's features: its version, and from v2 on its params. */
export type LearnedFeatureSpec = { version: 1 } | { version: 2 | 4 | 5; params: LearnedV2Params };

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
  /** The bracket and age inputs; required for v2 and v4 features. */
  v2?: LearnedV2Input;
  /** The deck's EASE inputs; required for v4 features. */
  ease?: LearnedEaseInput;
  /** The card grade's inputs; required for v5 features. */
  grade?: LearnedGradeInput;
}

/**
 * A card's grade inputs under a commander (T131), each a column of a v5 row in `LEARNED_GRADE_FEATURES` order. A job is a
 * functional Tagger tag; the efficiency, job and price inputs come from the worker's `grade-inputs.ts`, the commander
 * fit and similar commanders from `eval-ranker.ts`, which the fit and (once served) the request share.
 */
export interface LearnedGradeInput {
  /** The job's play-weighted median mana value minus the card's, at its best job: above 0 is lower than usual. */
  efficiencyBest: number;
  /** The same, averaged over the card's jobs. */
  efficiencyMean: number;
  /** The card's share of the play among cards doing the same job at the same mana value, at its best job. */
  jobShare: number;
  /** log(1 + separate jobs). */
  jobsAtOnce: number;
  /** 1 when the card does no job. */
  noJob: number;
  /** log of the lowest-priced regular printing in USD; 0 without a price. */
  logPrice: number;
  /** 1 when no printing has a price. */
  noPrice: number;
  /** The commander's decks' tag shares against the corpus's, over the card's tags. */
  commanderTagProfile: number;
  /** Cosine of the card's tags against the commanders' own. */
  commanderTagsCosine: number;
  /** 1 when the card has no tag. */
  untagged: number;
  /** The rarest creature type the card shares with the commanders' own or named types (inverse frequency). */
  commanderTribe: number;
  /** 1 when the card's text names one of those types. */
  namesCommanderTribe: number;
  /** log(1 + keywords of the card the commanders' text names). */
  commanderKeywords: number;
  /** Logit of similar commanders' rate for the card. */
  similarRateLogit: number;
  /** Similar commanders' decks' tag shares against the corpus's, over the card's tags. */
  similarTags: number;
}

/** Each grade column's input. */
const GRADE_INPUT_OF: Record<LearnedGradeFeature, keyof LearnedGradeInput> = {
  'efficiency, best job': 'efficiencyBest',
  'efficiency, mean over jobs': 'efficiencyMean',
  'job share at its mana value': 'jobShare',
  'separate jobs (log)': 'jobsAtOnce',
  'no job': 'noJob',
  'price (log)': 'logPrice',
  'no price': 'noPrice',
  'commander tag profile': 'commanderTagProfile',
  'commander tags cosine': 'commanderTagsCosine',
  untagged: 'untagged',
  'commander tribe': 'commanderTribe',
  'names commander tribe': 'namesCommanderTribe',
  'commander keywords': 'commanderKeywords',
  'similar commanders rate (logit)': 'similarRateLogit',
  'similar commanders tags': 'similarTags',
};
/** Where the grade's columns start in a v5 row: right after v2's. */
const GRADE_FIRST_COLUMN = LEARNED_ADD_FEATURES_V2.length;

/**
 * A card's EASE scores against the deck (`ease.ts`): from the commander's own model, else 0; and from its colour
 * identity's model when it has no own model, else 0. A card outside the model reads the model's neutral score.
 */
export interface LearnedEaseInput {
  own: number;
  colour: number;
}

/**
 * The v2 inputs, as served. Band counts are [low, mid, high, cedh] (`BRACKET_BANDS`); null where unknown (a derived pair, rows
 * the precompute hasn't filled), which reads as no tilt and no lift.
 */
export interface LearnedV2Input extends BandMatchInput {
  /** The bracket the player asked for (`RecContext.bracket`). */
  bracket: number;
  /** The Tournament (cEDH) switch (`RecContext.competitive`): at 5, the play-rate columns read the cedh group. */
  competitive?: boolean;
  gameChanger: boolean;
  /** The commanders' decks running the card per band, at their weights (`CardPlayRates.bandDecksWith`). */
  bandDecksWith: BracketBandCounts | null;
  /** The commanders' decks per band, at their weights (`RankCorpus.bandDeckCounts`). */
  bandDeckCounts: BracketBandCounts | null;
  /** Corpus decks running the card per band (`CardPlayRates.globalBandDecksWith`). */
  globalBandDecksWith: BracketBandCounts | null;
  /** Corpus decks per band (`RankCorpus.globalBandDeckCounts`). */
  globalBandDeckCounts: BracketBandCounts | null;
  /**
   * Corpus decks per band whose colours cover the card's (`coveringBandCounts` of `RankCorpus.identityBandDeckCounts`):
   * what a band-matched row's group rate is taken over. Absent or null: such a row reads the rates as served.
   */
  coveringBandDecks?: BracketBandCounts | null;
  /** The card's first-printing month, 'YYYY-MM'; null when unknown. */
  releaseMonth: string | null;
  /** The month the card's age is taken against, 'YYYY-MM': the server's current month (the deck's, in the evaluation). */
  month: string;
}

/**
 * How much more of the band's decks run the card than of all decks: ln(band rate / overall rate), the band rate shrunk
 * toward the overall rate by `priorDecks`. Both rates come from the same counts, so a card counted only since its
 * printing compares like with like. 0 when unknown or never run.
 */
function bandTilt(decksWith: BracketBandCounts | null, decks: BracketBandCounts | null, band: number, priorDecks: number): number {
  if (!decksWith || !decks) return 0;
  const total = countedBandTotal(decks);
  const p = total > 0 ? countedBandTotal(decksWith) / total : 0;
  if (p <= 0) return 0;
  return Math.log(((decksWith[band] ?? 0) + priorDecks * p) / ((decks[band] ?? 0) + priorDecks) / p);
}

/**
 * The commanders' own lean: logit of the card's rate in their decks of the asked band, shrunk toward its rate in all
 * their decks by `priorDecks`, less the logit of that overall rate. 0 when unknown (a derived pair) or empty.
 */
function commanderLift(decksWith: BracketBandCounts | null, decks: BracketBandCounts | null, band: number, priorDecks: number): number {
  if (!decksWith || !decks) return 0;
  const total = countedBandTotal(decks);
  if (total <= 0) return 0;
  const q = countedBandTotal(decksWith) / total;
  return logitOf(((decksWith[band] ?? 0) + priorDecks * q) / ((decks[band] ?? 0) + priorDecks)) - logitOf(q);
}

/**
 * The play-rate logits a row reads: as served, or for a band-matched row (T139) the asked group's, the commander's rate
 * kept as served when its band counts are unknown. An unknown card keeps the neutral logits, taken over the rates as
 * served, so the 'play rate unknown' column means what it meant.
 */
function rowRateLogits(input: LearnedAddInput, spec: LearnedFeatureSpec): { pop: number; base: number } {
  if (!input.rates) return input.neutral;
  if (spec.version === 1 || !spec.params.bandMatched || !input.v2) return input.rates;
  const matched = bandMatchedRates(input.v2, askedBandOf(input.v2.bracket, input.v2.competitive), spec.params.commanderBandPriorDecks);
  if (!matched) return input.rates;
  return { pop: matched.commander === null ? input.rates.pop : logitOf(matched.commander), base: logitOf(matched.group) };
}

/** The feature vector, in the order of the spec's version (`learnedFeatureList`); v1 without a spec. */
export function learnedAddFeatures(input: LearnedAddInput, spec: LearnedFeatureSpec = { version: 1 }): Float64Array {
  const x = new Float64Array(learnedFeatureList(spec.version).length);
  const { pop, base } = rowRateLogits(input, spec);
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
  if (spec.version === 5) {
    const grade = input.grade;
    if (!grade) throw new Error('learned ranker v5 features need the grade inputs');
    LEARNED_GRADE_FEATURES.forEach((f, i) => {
      x[GRADE_FIRST_COLUMN + i] = grade[GRADE_INPUT_OF[f]];
    });
    return x;
  }
  const ease = input.ease;
  if (!ease) throw new Error('learned ranker v4 features need the EASE inputs');
  x[EASE_OWN_COLUMN] = ease.own;
  x[EASE_COLOUR_COLUMN] = ease.colour;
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
 *
 * `staple` is the card's raw staple score (`stapleOf`), carried at weight 0 as the blend carries it, so it shows no row
 * and breaks ties (`byStaple`).
 */
export function learnedAddBreakdown(x: Float64Array, ranker: LearnedRanker, staple: number | null): ScoreBreakdown {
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
  components.staple = staple;
  return { total, components, effectiveWeights };
}
