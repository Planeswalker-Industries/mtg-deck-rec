import { z } from 'zod';
import { learnedRankerSchema } from './learned-adds';

/**
 * Every scoring weight and threshold, read from the database (T057). The repo is public, so none of these live in code:
 * `app_config.scoring` (private) holds the weights and thresholds below, and `app_config.corpus` the deck-count
 * settings. Both are required: a missing or malformed value is an error, never a silent default, so a typo in the
 * config can't quietly change every recommendation.
 */

const share = z.number().min(0).max(1);
const positive = z.number().positive();
/** A colour identity holds 0 to 5 colours: one entry per count. */
const COLOUR_COUNTS = 6;

/** One weight per score component (`blendScore` renormalises over the components that have data). */
const componentWeightsSchema = z.object({
  tag: share,
  manaValue: share,
  staple: share,
  corpus: share,
  votes: share,
  role: share,
  curve: share,
  deck: share,
  /** How much a land fixes the deck's short colours (null for nonlands). */
  mana: share,
});

/** Build's score per mode (`build.scorer`). */
const buildScorerSchema = z.enum(['learned', 'blend']);

/** Whether a result class compiles, so a typo fails when the config loads rather than on the first request. */
function isRegExp(source: string): boolean {
  try {
    new RegExp(source, 'i');
    return true;
  } catch {
    return false;
  }
}

export const scoringConfigSchema = z.object({
  weights: z.object({
    /** Cards to add (and commander pages): play rates and role gaps. */
    add: componentWeightsSchema,
    swap: z.object({
      /** Swaps with no collection, or with one in 'first' mode. Their tag, staple and mana value weights also order the stored swap pool. */
      collection_less: componentWeightsSchema,
      /** Swaps limited to owned cards: an owned replacement has to do the same job. */
      collection_aware: componentWeightsSchema,
    }),
  }),
  corpus: z.object({
    /** Synergy this far above the colour baseline scores as fully commander-specific. */
    synergyScale: positive,
    /** The commander score's share from synergy; the rest is √inclusion, so proven staples still score. */
    synergyShare: share,
    /** The corpus component's weight earned from baseline play rates alone. */
    baselineWeight: share,
    /** A card too new to judge scores as the candidates' median, or this when none has a score. */
    neutralValue: share,
    /**
     * The blend's play rates read the asked bracket's group (`blendPlayRates`, T139): bracket 5 the tournament decks'.
     * Absent or false: over every deck, as before.
     */
    bandMatched: z.boolean().optional(),
    /**
     * Deck stats, Fix, Add's band check, the buying lines and Build aim at the asked bracket group's targets
     * (`commander_band_stats`, T143); ranking keeps the overall profile. Absent or false: nothing reads the groups.
     */
    bandTargets: z.boolean().optional(),
  }),
  swap: z.object({
    /** Candidates below this tag similarity don't do the same job. */
    tagSimilarityFloor: share,
    /** A pair's votes reach half their weight at this many votes. */
    voteHalfWeightCount: positive,
    /** Mana value proximity is exp(−|difference| / this). */
    manaValueFalloff: positive,
    /** A lower rung of the swap ladder is read only when the rungs above give fewer suggestions than this. */
    ladderMinSuggestions: positive,
    /** The slot rung takes cards whose mana value is within this of the target's. */
    slotManaValueRange: positive,
  }),
  cuts: z.object({
    /** A role is overloaded once the deck runs this many times its target. */
    roleOverloadRatio: positive,
    /** Nonland cards at or above this mana value are flagged as expensive. */
    highManaValue: positive,
    /** Below this play-rate score a card is low synergy. */
    lowSynergyScore: share,
    /** At or above this play-rate score the commander's decks clearly run the card. */
    wellPlayedScore: share,
    /** Optional cuts stay below rule problems, which score 1. */
    optionalCutCap: share,
    /** An optional cut's score with play rates: (1 − play rate), role overload and relative mana value. */
    withCorpus: z.object({ corpus: share, role: share, manaValue: share }),
    /** Without play rates: overloaded-role cards first, then expensive cards, each lifted by relative mana value. */
    withoutCorpus: z.object({ redundantBase: share, redundantManaValue: share, base: share, manaValue: share }),
  }),
  /** Collection mode (T059): the buy list beside suggestions limited to what the collection supplies. */
  collection: z.object({
    /** An unowned card joins the buy list when it scores this much above the best card the collection supplies for the slot. */
    buyMargin: share,
    /** The buy list ranks by gain per dollar with prices under this counted as this, so bulk cards don't divide by almost nothing. */
    priceFloorUsd: positive,
    /** How many cards a buy list holds. */
    buyListSize: z.int().min(0),
  }),
  /** The learned skeleton (T062): each new piece off until the evaluation passes it. */
  skeleton: z.object({
    /** Role targets (and the curve) move toward EDHREC's profile for a commander with a page, by its decks. */
    edhrecPrior: z.boolean(),
    /** HIGH_MANA_VALUE from the commander's curve (the card's bucket over it) instead of `cuts.highManaValue`. */
    curveCuts: z.boolean(),
    /** A curve bucket is over the commander's curve once the deck runs this many times its target there. */
    curveOverloadRatio: positive,
    /**
     * Nonland cards a Commander deck runs: EDHREC's trimmed lists sum to well under it, so its profiles are scaled to
     * this total (`scaledPrior`).
     */
    typicalNonlandCards: positive,
  }),
  /** Deck affinity from card pairs (T064). */
  affinity: z.object({
    /** β in the backoff from a commander's own pairs to the corpus's: w = decks / (decks + β). */
    backoffBeta: positive,
    /** The raw affinity that scores 0.5: score = raw / (raw + halfValue). */
    halfValue: positive,
    /** LOW_AFFINITY marks a cut whose affinity to the rest of the deck is under this… */
    lowAffinityScore: share,
    /** …once switched on. */
    lowAffinityCuts: z.boolean(),
    /** Cards the deck's strongest pairs point to, added to the add pool. */
    neighbours: z.int().min(0),
    /**
     * Add pair gate (T146): both cards in an own or global pair must reach this played rate in the asked band
     * or higher. Uses the Build pair gate's fallbacks for thin or missing data. Absent: no Add gate.
     */
    addPairGatePlayedMin: share.optional(),
  }),
  /** Building a deck from a commander and a bracket (T063). Builds rank by `weights.add`, the one marginal-value function. */
  build: z.object({
    /** A build from a collection stops picking nonbasic lands once the best one left scores under this; the value fill picks by score above it per dollar. */
    qualityFloor: share,
    /** Lands per deck by the commanders' colour count (index 0–5), for commanders whose own decks don't say yet. */
    landCounts: z.array(positive).length(COLOUR_COUNTS),
    /** Basic lands per deck by colour count (index 0–5: Wastes for colourless), likewise. */
    basicLandCounts: z.array(z.number().min(0)).length(COLOUR_COUNTS),
    /**
     * The most sources Deck stats' colour rows ask for, by colour count (index 0–5); null for no cap. Karsten's numbers
     * suit one and two colours; three or more can't reach them, so their rows cap at what typical decks reach.
     */
    colourSourceCaps: z.array(positive.nullable()).length(COLOUR_COUNTS),
    /**
     * Which score picks Build's nonland cards (T127), per mode: 'learned' the learned row (`learned`; the blend while
     * none is set), 'blend' the hand-weighted `weights.add`. Absent: 'learned' in both. Adds never read it.
     */
    scorer: z.object({ collection: buildScorerSchema, allCards: buildScorerSchema }).optional(),
    /**
     * Whether Build scores nonland cards with the card grade's row (`buildLearned`, T131), per mode. On, a request that
     * gets the row and the grade's inputs uses it; one that doesn't falls back to `scorer`. Absent: off in both.
     */
    grade: z.object({ collection: z.boolean(), allCards: z.boolean() }).optional(),
    /**
     * The pair gate (T127): an all-deck pair counts in a build only when both its cards reach this inclusion under the
     * commander; the commander's own pairs always count, and a commander under `minDecks` effective decks is never
     * gated. Absent: no gate.
     */
    pairGatePlayedMin: share.optional(),
    /**
     * Where the pair gate reads a card's played rate (T145): 'all' its inclusion under the commander over every
     * bracket; 'askedOrHigher' its share of the commander's decks in the asked bracket's band and every band above it
     * (tournament decks count as above), unsmoothed, falling back to 'all' when those bands hold under `minDecks` decks
     * or their counts are unknown. Absent: 'all'.
     */
    pairGateBands: z.enum(['all', 'askedOrHigher']).optional(),
    /** The pair gate covers the commander's own pairs too (T145). Absent: they always count. */
    pairGateOwnPairs: z.boolean().optional(),
    /**
     * The Combos step (T130): how many complete combos beyond the win route a build at bracket 3 and up places as units,
     * after the Game Changers and before the role quotas. Absent: 0, the step off.
     */
    extraCombos: z.int().min(0).optional(),
    /**
     * Whether a build that would land under the bracket asked is changed until it lands on it (`reach.ts`): a complete
     * combo, more Game Changers or stronger cards, whichever costs the deck least. On, a combo the commander's decks
     * don't play may also be the way a deck wins, behind the ones they do. Absent: off.
     */
    reachBracket: z.boolean().optional(),
  }),
  /** Commanders a collection suits (`discover.ts`). Absent: Discover answers that nothing is set up. */
  discover: z
    .object({
      /** What a commander needs to stand out (`DiscoverSettings`): from `cli eval:discover`, never by hand. */
      floor: z.number().min(0),
      minShare: share,
      /** Decks a commander needs before its numbers are read. */
      minDecks: z.number().int().min(1),
    })
    .optional(),
  /** "Complete a combo" (T060): what a combo does decides its place, then the missing card's add score. */
  combos: z.object({
    /** Result classes, first match wins: a case-insensitive regular expression over a standalone result, and its weight. */
    resultClasses: z.array(z.object({ match: z.string().refine(isRegExp, 'not a valid regular expression'), weight: share })),
    /** A standalone result no class matches. */
    standaloneWeight: share,
    /** A combo whose results only matter in context. */
    contextualWeight: share,
    /** How many combos the group lists. */
    maxSuggestions: z.int().min(0),
  }),
  /**
   * The learned add score's weights (`learned-adds.ts`). Not part of `app_config.scoring`: they live in their own row,
   * `app_config.learned_ranker`, which the loaders fold in here. Absent, adds and builds use `weights.add`.
   */
  learned: learnedRankerSchema.nullable().optional(),
  /**
   * The card grade's row (T131), from `app_config.learned_ranker_build`: folded in by Build's loader alone and read only
   * by `buildDeck`, for a mode whose `build.grade` is on, with the grade's inputs. Adds, swaps, fixes and cuts never see it.
   */
  buildLearned: learnedRankerSchema.nullable().optional(),
});

export type ScoringConfig = z.infer<typeof scoringConfigSchema>;

/**
 * The offline evaluation's settings (`app_config.scoring.eval`, T058): the holdout split, what each test hides or adds,
 * and the gate. Only the evaluation reads them.
 */
export const evalConfigSchema = z.object({
  /** Fixes the split, the hidden cards and every resample, so two runs compare like with like. */
  seed: z.number().int(),
  /** Share of collated decks held out. */
  holdoutShare: share,
  /** Nonland cards hidden from each held-out deck. */
  hiddenCards: z.number().int().positive(),
  /** Adds are graded on their top this many. */
  recallAt: z.number().int().positive(),
  /** Cards from other commanders' decks added to each held-out deck for the cut test. */
  injectedCuts: z.number().int().positive(),
  /** Cuts are graded on their top this many. */
  cutPrecisionAt: z.number().int().positive(),
  /** Resamples over commanders for the bootstrap intervals. */
  bootstrapResamples: z.number().int().positive(),
  /** The gate refuses a verdict on fewer held-out commanders than this: a handful can pass on noise. */
  minCommanders: z.number().int().positive(),
  /** A hit whose baseline rate is at least this is a generic staple (the "Sol Ring rate", and non-staple recall). */
  stapleBaselineRate: share,
  /** Commanders are bucketed by their own training decks: at least the first, at least the second, fewer. */
  bucketMinDecks: z.tuple([z.number().int().positive(), z.number().int().positive()]),
  /** Simulated small commanders keep only this many of their training decks… */
  simulatedDecks: z.array(z.number().int().min(0)).min(1),
  /** …and are drawn from commanders with at least this many. */
  simulateFromDecks: z.number().int().positive(),
  /** Collection test: owned cards besides the hidden ones, drawn by popularity. */
  collectionExtraCards: z.number().int().min(0),
  /** EDHREC agreement compares the top this many by our corpus score and by EDHREC's inclusion. */
  edhrecTop: z.number().int().positive(),
});

export type EvalConfig = z.infer<typeof evalConfigSchema>;

/** `app_config.scoring.eval`, validated. Throws on a missing or malformed value. */
export function parseEvalConfig(value: unknown): EvalConfig {
  const parsed = evalConfigSchema.safeParse(value);
  if (!parsed.success) throw new Error(`app_config.scoring.eval is missing or malformed: ${parsed.error.message}`);
  return parsed.data;
}
export type CorpusScoring = ScoringConfig['corpus'];
export type SwapScoring = ScoringConfig['swap'];
export type CutScoring = ScoringConfig['cuts'];

/**
 * The deck-count settings in `app_config.corpus` that scoring reads (the collator's and the aggregate's own keys sit
 * beside them and are ignored here).
 */
export const corpusSettingsSchema = z.object({
  /** α in (x + α·p0) / (n + α). */
  shrinkAlpha: positive,
  /** A commander's own decks start to count here… */
  minDecks: z.number().int().min(0),
  /** …and get full weight here. */
  fullDecks: z.number().int().min(0),
  /** Weight of each borrowed deck against one of the commanders' own. */
  partnerPoolWeight: share,
  /**
   * The most decks EDHREC's prior counts as (κcap, T061): a listed card's prior weighs its page's potential decks up to
   * this, so our own decks take over as they grow. 0 turns the prior off.
   */
  edhrecPriorCap: z.number().min(0),
  /** Below this play-rate score a cut is mandatory rather than a suggestion. */
  severeSynergyScore: share,
});

export type CorpusSettings = z.infer<typeof corpusSettingsSchema>;

/** `app_config.corpus`, validated. Throws on a missing or malformed value. */
export function parseCorpusSettings(value: unknown): CorpusSettings {
  const parsed = corpusSettingsSchema.safeParse(value);
  if (!parsed.success) throw new Error(`app_config.corpus is missing or malformed: ${parsed.error.message}`);
  return parsed.data;
}

/** `app_config.scoring`, validated. Throws on a missing or malformed value. */
export function parseScoringConfig(value: unknown): ScoringConfig {
  const parsed = scoringConfigSchema.safeParse(value);
  if (!parsed.success) throw new Error(`app_config.scoring is missing or malformed: ${parsed.error.message}`);
  return parsed.data;
}
