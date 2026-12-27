import type {
  AddSuggestion,
  BuyAddSuggestion,
  BuyValue,
  CardCategory,
  CardId,
  ComboRef,
  ComboSuggestion,
  CardSummary,
  CorpusConfidence,
  CorpusEvidence,
  CostDelta,
  CutResult,
  CutSuggestion,
  DeckConflict,
  OwnedInfo,
  RecContext,
  RecMode,
  ScoreBreakdown,
  SwapMatch,
  SwapResult,
  SwapSuggestion,
  TagMatch,
  TagRef,
} from '../contract';
import { isOwnedStatus, type Availability } from '../collection/availability';
import { COMMANDER_DECK_SIZE, fitsIdentity, gameChangerLimit } from '../formats/commander';
import { maskToIdentity } from '../formats/commander/color-identity';
import { linesBoughtFor, type BuyLines } from '../journey/buy-for';
import { toTallyCard } from '../journey/deck-tally';
import { colourFix, manaLetters, shortColours, type ManaCard, type ManaEntry } from '../journey/mana-base';
import { askedBandOf, comboRef, type BracketBand, type ComboFacts } from '../formats/commander/bracket';
import { cardCategory, roleGap, roleShortfalls } from './add';
import type { CorpusSettings, ScoringConfig } from './config';
import {
  bandMatchedRates,
  commanderCorpusScore,
  commanderShare,
  corpusComponent,
  coveringBandCounts,
  neutralCorpusValue,
  type BracketBandCounts,
  type CommanderCardRate,
} from './corpus';
import { deckAffinity, type DeckCardWeight, type PairLifts } from './affinity';
import { bracketExclusions, comboResultWeight, cutBracketMarks, overBracket, resultWeigher, type DeckBracketFacts } from './combos';
import { companionCutIds, companionRejects, withCompanionExclusions, type RankCompanion } from './companion';
import { ILLEGAL_REASONS, scoreCuts, type RoleTarget } from './cut';
import {
  curveMeanManaValue,
  curveOverloaded,
  curveShortfall,
  curveTargets,
  deckCurve,
  isFrontLand,
  type Profile,
  type ProfilePrior,
} from './curve';
import { effectiveCapUsd, withinBudget } from './budget';
import { ownedOnly, rankKey } from './owned';
import type { EaseContext } from './ease';
import {
  EASE_COLOUR_COLUMN,
  EASE_OWN_COLUMN,
  learnedAddBreakdown,
  learnedAddFeatures,
  neutralRateLogits,
  rateLogits,
  type LearnedGradeInput,
  type LearnedRanker,
  type LearnedV2Input,
} from './learned-adds';
import { gatePairLifts } from './pair-gate';
import { blendScore, manaValueProximity } from './swap';

/**
 * Ranking for adds, cuts and swaps (T057): pure functions over loaded rows, so the web app, the regression fixtures and
 * the offline evaluation all rank with the same code. Every weight and threshold comes from `ScoringConfig`.
 */

/** A card as ranking reads it: what is shown, plus the facts the rules check. */
export interface RankCard {
  summary: CardSummary;
  /** Colour identity bitmask. */
  colorIdentity: number;
  /** Legal in Commander. */
  legal: boolean;
  isBasicLand: boolean;
}

/** What ranking replacements reads of a card. */
export type SwapCardFacts = Pick<CardSummary, 'id' | 'name' | 'typeLine' | 'manaValue' | 'manaCost' | 'keywords' | 'gameChanger' | 'price'>;

/** A card as the swap ranking reads it: any `RankCard`, or one read without what only a screen shows. */
export interface SwapRankCard extends Pick<RankCard, 'colorIdentity' | 'isBasicLand'> {
  summary: SwapCardFacts;
}

/** A card's play rates under the deck's commanders. */
export interface CardPlayRates {
  /** Share of eligible corpus decks (the card's colours allow it, updated since its release) that run it. */
  baseline: number;
  baselineDeckCount: number;
  /** The commander's decks that could have run the card (colours allow it, updated since its release), at their weights. */
  commanderDeckCount: number;
  /** The commander's decks, shrunk toward the prior; null when none could have run the card and there is no prior. */
  commanderRate: CommanderCardRate | null;
  /** An external source (EDHREC) publishes a rate for this card under this commander, and it shaped `commanderRate`. */
  hasExternalPrior: boolean;
  /** Marked limited when too few decks, anywhere, could have run the card. */
  evidence: CorpusEvidence;
  /**
   * The commander's decks running the card per bracket band [low, mid, high, cedh], at their weights (T114, T139); absent or null
   * for a derived pair and before the precompute fills the bands.
   */
  bandDecksWith?: BracketBandCounts | null;
  /** Corpus decks running the card per bracket band; absent or null before the precompute fills them. */
  globalBandDecksWith?: BracketBandCounts | null;
  /** The card's first-printing month ('YYYY-MM'), for its age; absent or null when unknown. */
  releaseMonth?: string | null;
}

/** What ranking needs to know about the deck's commanders' corpus. */
export interface RankCorpus {
  settings: CorpusSettings;
  confidence: CorpusConfidence;
  /** Own decks plus borrowed decks at their weight. */
  effectiveDeckCount: number;
  /** Average cards per deck in each tracked role (by role tag id). */
  roleProfile: Readonly<Record<string, number>>;
  /** Average nonland cards per deck at each mana value bucket (T062). */
  curveProfile: Profile;
  /** EDHREC's role and curve profile for these commanders, when they have a page (T062). */
  prior: ProfilePrior | null;
  /** Lands per deck, basics included, across the commanders' decks at their weights (T062); absent or null when unknown. */
  landCount?: number | null;
  /** Basic lands per deck, the same way. */
  basicLandCount?: number | null;
  /** The commanders' decks per bracket band [low, mid, high, cedh] at their weights (T114, T139); absent or null while unfilled. */
  bandDeckCounts?: BracketBandCounts | null;
  /** Corpus decks per bracket band, every colour identity summed; absent or null while unfilled. */
  globalBandDeckCounts?: BracketBandCounts | null;
  /**
   * Corpus decks per bracket band of each colour identity, indexed by identity bitmask (`corpus_identity_stats`, T139):
   * the decks a band-matched rate is taken over. Absent or null: band-matched scoring reads the rates as served.
   */
  identityBandDeckCounts?: readonly (BracketBandCounts | null)[] | null;
  /**
   * The commanders' decks in each bracket group (`commander_band_stats`, T143), at their weights as the overall profile;
   * read only with `scoring.corpus.bandTargets` on. A group with no decks is absent. Targets and Build's land and role
   * aims read them through `groupCorpus`; ranking never does.
   */
  groups?: Partial<Record<BracketBand, GroupProfile>>;
}

/** One bracket group's decks for these commanders (T143): the same averages as the overall profile, over that group alone. */
export interface GroupProfile {
  /** The group's decks with exactly these commanders, as the label names them. */
  deckCount: number;
  /** Own decks plus borrowed partner decks at their weight: what the group's share is taken of. */
  effectiveDeckCount: number;
  roleProfile: Readonly<Record<string, number>>;
  curveProfile: Profile;
  /** Nonland cards per counted card type; empty when unknown. */
  typeProfile: Profile;
  landCount: number | null;
  basicLandCount: number | null;
}

/** What deck affinity needs for one deck (T064): the pairs touching its cards and its cards' weights. */
export interface AffinityInput {
  lifts: PairLifts;
  weights: ReadonlyMap<number, DeckCardWeight>;
  /** Cards the deck's pairs point to most, best first: they join the add pool. */
  neighbours: readonly number[];
}

/**
 * How many widely played candidates a request scores before grouping cards to add (the app and the evaluation). The
 * seed of `app_config.serving_limits.poolCards` and the serving functions' `p_limit` default mirror it.
 */
export const ADD_POOL_SIZE = 400;

/** How many tag-similar candidates one deck's swap read returns before blending and trimming (the app and the evaluation). */
export const SWAP_POOL_SIZE = 120;

/**
 * The swap pool shared across decks (cached per card) can't leave out any one deck's cards up front, so it reads a
 * whole deck more: its first `SWAP_POOL_SIZE` past any deck's own cards are always there. It is also the default depth
 * of each card's stored substitutes, which then reproduce every collection-less swap list (migration 20261006000100);
 * the seed of `app_config.precompute.substitutesDepth` mirrors it.
 */
export const SHARED_SWAP_POOL = SWAP_POOL_SIZE + COMMANDER_DECK_SIZE;

/** Card-to-add groups in display order. */
export const ADD_CATEGORIES: readonly CardCategory[] = [
  'creature',
  'instant',
  'sorcery',
  'artifact',
  'enchantment',
  'planeswalker',
  'battle',
  'land',
];

const round2 = (n: number) => Math.round(n * 100) / 100;
const round3 = (n: number) => Math.round(n * 1000) / 1000;

/** No owned twins loaded: a card only an owned twin could supply counts as unowned. */
const NO_STAND_INS: ReadonlyMap<number, never> = new Map<number, never>();
const NO_EXCLUSIONS: ReadonlySet<number> = new Set();

export const modeOf = (ctx: RecContext): RecMode => (ctx.ownership ? 'collection_aware' : 'collection_less');
/** The deck's main cards, once each. */
export const mainDeckIds = (ctx: RecContext): number[] => [
  ...new Set(ctx.deck.cards.filter((c) => c.section === 'main').map((c) => c.cardId)),
];

/**
 * Role targets for this deck: the generic targets, moved toward how many cards the commander's decks actually run in
 * each role as those decks gain weight. Liesa decks, for one, run far more removal than a generic deck.
 */
export function roleTargetsFor(generic: readonly RoleTarget[], corpus: RankCorpus, edhrecPrior = false): RoleTarget[] {
  const round1 = (n: number) => Math.round(n * 10) / 10;
  // With the EDHREC prior on (T062), the generic targets first move toward the commander's EDHREC page by its decks.
  const prior = edhrecPrior ? corpus.prior : null;
  const priorShare = prior ? commanderShare(prior.evidence, corpus.settings) : 0;
  const base =
    prior && priorShare > 0
      ? generic.map((t) => {
          const typical = prior.roles[t.roleId];
          return typical === undefined ? t : { ...t, target: round1(priorShare * typical + (1 - priorShare) * t.target) };
        })
      : [...generic];
  const share = commanderShare(corpus.effectiveDeckCount, corpus.settings);
  if (share === 0) return base;
  return base.map((t) => {
    const typical = corpus.roleProfile[t.roleId];
    return typical === undefined ? t : { ...t, target: round1(share * typical + (1 - share) * t.target) };
  });
}

/** The curve a deck is measured against for these commanders (`curveTargets`), with the EDHREC prior when it is on. */
export const curveTargetsFor = (corpus: RankCorpus, scoring: ScoringConfig): Profile | null =>
  curveTargets(corpus.curveProfile, corpus.effectiveDeckCount, scoring.skeleton.edhrecPrior ? corpus.prior : null, corpus.settings);

/** The corpus totals the bracket inputs read. */
type BandCorpus = Pick<RankCorpus, 'bandDeckCounts' | 'globalBandDeckCounts' | 'identityBandDeckCounts'>;

/** A card's band counts and the decks behind them, as `bandMatchedRates` reads them. */
function bandMatchInput(card: Pick<RankCard, 'colorIdentity'>, rates: CardPlayRates | null | undefined, corpus: BandCorpus) {
  return {
    bandDecksWith: rates?.bandDecksWith ?? null,
    bandDeckCounts: corpus.bandDeckCounts ?? null,
    globalBandDecksWith: rates?.globalBandDecksWith ?? null,
    coveringBandDecks: corpus.identityBandDeckCounts ? coveringBandCounts(corpus.identityBandDeckCounts, card.colorIdentity) : null,
  };
}

/**
 * The play rates the blend scores a card on: as served, or with `scoring.corpus.bandMatched` (T139) those of the group
 * the asked bracket reads (`bandMatchedRates`, shrunk by the corpus's `shrinkAlpha` as the served rate is). The
 * evidence shown with the card stays the served one. Unknown group counts keep the rates as served.
 */
export function blendPlayRates(
  card: Pick<RankCard, 'colorIdentity'> | undefined,
  rates: CardPlayRates | undefined,
  corpus: BandCorpus & Pick<RankCorpus, 'settings'>,
  asked: BracketBand,
  scoring: Pick<ScoringConfig, 'corpus'>,
): CardPlayRates | undefined {
  if (!scoring.corpus.bandMatched || !card || !rates) return rates;
  const matched = bandMatchedRates(bandMatchInput(card, rates, corpus), asked, corpus.settings.shrinkAlpha);
  if (!matched) return rates;
  const inclusion = matched.commander ?? rates.commanderRate?.inclusion ?? null;
  return {
    ...rates,
    baseline: matched.group,
    commanderRate: rates.commanderRate && inclusion !== null ? { inclusion, synergy: inclusion - matched.group } : null,
  };
}

/**
 * A card's v2 learned-score inputs as served: its band counts and first printing, the commanders' and the corpus's band
 * totals, the bracket asked for and the month its age is taken against. The evaluation builds them through here too.
 */
export function learnedV2Input(
  card: SwapRankCard,
  rates: CardPlayRates | null,
  corpus: BandCorpus,
  asked: { bracket: number; competitive?: boolean; month: string },
): LearnedV2Input {
  return {
    bracket: asked.bracket,
    ...(asked.competitive ? { competitive: true } : {}),
    gameChanger: card.summary.gameChanger,
    ...bandMatchInput(card, rates, corpus),
    globalBandDeckCounts: corpus.globalBandDeckCounts ?? null,
    releaseMonth: rates?.releaseMonth ?? null,
    month: asked.month,
  };
}

/** A card's grade inputs under the deck's commanders (`LearnedGradeInput`), for a v5 learned ranker. */
export type GradeInputsOf = (cardId: number) => LearnedGradeInput;

/**
 * The learned add score for a deck's candidates (`scoring.learned`, `learned-adds.ts`): a scorer that returns a
 * nonland card's breakdown from its play rates, its deck affinity (passed in: it moves as a build grows) and its card
 * facts, and null for a land or without a learned ranker, where the blend scores instead. An unknown card's rates are
 * the median of the candidates' known ones. A v2 ranker also reads the bracket asked for, the band counts and the
 * card's age against `asked.month`, which it requires. A v4 ranker (T125) reads the deck's EASE scores (`asked.ease`),
 * which it requires. A null input reads the fit's mean. A v5 ranker (T131, the card grade) reads each card's grade
 * inputs under the commander (`asked.grade`), which it requires: the caller computes them as the fit did.
 */
export function learnedScorer(
  ranker: LearnedRanker | null,
  candidates: readonly { cardId: number; rates: CardPlayRates | null }[],
  cards: ReadonlyMap<number, SwapRankCard>,
  corpus: Pick<RankCorpus, 'effectiveDeckCount'> & BandCorpus,
  staples: ReadonlyMap<number, number> | null | undefined,
  asked: {
    bracket: number;
    competitive?: boolean;
    month?: string | null;
    ease?: EaseContext | null;
    grade?: GradeInputsOf | null;
  },
): ((cardId: number, affinity: number | null) => ScoreBreakdown | null) | null {
  if (!ranker) return null;
  const month = asked.month ?? null;
  if (ranker.version !== 1 && month === null) throw new Error(`learned ranker v${ranker.version} needs the current month`);
  if (ranker.version === 4 && !asked.ease) throw new Error('learned ranker v4 needs the EASE inputs');
  const grade = ranker.version === 5 ? (asked.grade ?? null) : null;
  if (ranker.version === 5 && !grade) throw new Error('learned ranker v5 needs the grade inputs');
  const easeAtMean = ranker.version === 4 ? { own: ranker.mean[EASE_OWN_COLUMN] ?? 0, colour: ranker.mean[EASE_COLOUR_COLUMN] ?? 0 } : null;
  const scored = (cardId: number) => {
    const card = cards.get(cardId);
    return card && !isFrontLand(card.summary.typeLine) ? card : null;
  };
  const rates = new Map(candidates.map((c) => [c.cardId, c.rates]));
  const neutral = neutralRateLogits(
    candidates.flatMap((c) => {
      const known = scored(c.cardId) && c.rates ? rateLogits(c.rates) : null;
      return known ? [known] : [];
    }),
  );
  return (cardId, affinity) => {
    const card = scored(cardId);
    if (!card) return null;
    const r = rates.get(cardId) ?? null;
    const x = learnedAddFeatures(
      {
        rates: r ? rateLogits(r) : null,
        neutral,
        effectiveDeckCount: corpus.effectiveDeckCount,
        affinity,
        staple: staples?.get(cardId) ?? 0,
        manaValue: card.summary.manaValue,
        typeLine: card.summary.typeLine,
        v2: month === null ? undefined : learnedV2Input(card, r, corpus, { bracket: asked.bracket, competitive: asked.competitive, month }),
        ease: easeAtMean ? (asked.ease?.input(cardId) ?? easeAtMean) : undefined,
        grade: grade ? grade(cardId) : undefined,
      },
      ranker,
    );
    return learnedAddBreakdown(x, ranker, stapleOf(staples, cardId));
  };
}

/** A deck's nonland cards per curve bucket, from the cards the caller loaded. */
const deckCurveOf = (ids: readonly number[], cards: ReadonlyMap<number, RankCard>) =>
  deckCurve(
    ids.flatMap((id) => {
      const card = cards.get(id);
      return card ? [{ manaValue: card.summary.manaValue, isLand: isFrontLand(card.summary.typeLine) }] : [];
    }),
  );

/** What a collection makes of a card in a suggestion. */
export interface Owning<S extends SwapCardFacts = CardSummary> {
  /** The card to show: the card itself, or an owned twin standing in for it. */
  summary: S;
  owned: OwnedInfo | null;
  conflicts?: DeckConflict[];
  /** The collection supplies it: a copy is free, every copy is in a built deck, or it is a basic land. */
  supplied: boolean;
}

const unowned = <S extends SwapCardFacts>(summary: S): Owning<S> => ({ summary, owned: null, supplied: false });

export function owningOf<C extends SwapRankCard>(
  card: C,
  availability: Availability | null,
  standIns: ReadonlyMap<number, C>,
): Owning<C['summary']> {
  if (!availability) return unowned(card.summary);
  const a = availability.of(card.summary.id, card.isBasicLand);
  if (a.status === 'unowned') return unowned(card.summary);
  if (a.status === 'basic') return { summary: card.summary, owned: a.owned > 0 ? { quantity: a.owned } : null, supplied: true };
  let summary: C['summary'] = card.summary;
  let owned: OwnedInfo = { quantity: a.owned };
  if (a.cardId !== card.summary.id) {
    // An owned twin stands in. Without its row there is nothing to show, so the card counts as unowned.
    const twin = standIns.get(a.cardId);
    if (!twin) return unowned(card.summary);
    summary = twin.summary;
    owned = { quantity: a.owned, standsInFor: { id: card.summary.id, name: card.summary.name } };
  }
  return a.status === 'conflict' ? { summary, owned, conflicts: a.decks, supplied: true } : { summary, owned, supplied: true };
}

/** Keeps each shown card once, at its first (best) place: a card and the twin standing in for it show as one. */
function onceEach<T extends { card: SwapCardFacts }>(sorted: readonly T[]): T[] {
  const seen = new Set<number>();
  return sorted.filter((s) => !seen.has(s.card.id) && seen.add(s.card.id));
}

/**
 * The buy list: unowned cards scoring at least `buyMargin` above the best card the
 * collection supplies for the same slot (0 when it supplies none), ranked by gain per dollar with prices under the floor
 * counted as the floor. Cards without a price come after priced ones, by gain.
 */
export function buyList<T extends { card: SwapCardFacts; score: ScoreBreakdown }>(
  candidates: readonly T[],
  bestSupplied: (candidate: T) => number,
  settings: ScoringConfig['collection'],
): (T & BuyValue)[] {
  return candidates
    .flatMap((c): (T & BuyValue)[] => {
      const gain = round3(c.score.total - bestSupplied(c));
      if (gain < settings.buyMargin) return [];
      const usd = c.card.price?.usd;
      return [{ ...c, gain, valueScore: usd === undefined ? null : round3(gain / Math.max(usd, settings.priceFloorUsd)) }];
    })
    .sort((a, b) => {
      if ((a.valueScore === null) !== (b.valueScore === null)) return a.valueScore === null ? 1 : -1;
      return (b.valueScore ?? 0) - (a.valueScore ?? 0) || b.gain - a.gain || a.card.name.localeCompare(b.card.name);
    })
    .slice(0, settings.buyListSize);
}

/** What a cost difference reads of a card. */
type SwapCardPrice = Pick<CardSummary, 'id' | 'price'>;

/** Whether the collection holds the card (available, a conflict or a basic land); false without a collection. */
const ownsWith = (availability: Availability | null) => (cardId: number) => availability !== null && isOwnedStatus(availability.of(cardId));

export function costDelta(target: SwapCardPrice, replacement: SwapCardPrice, owns: (cardId: number) => boolean): CostDelta {
  const targetUsd = target.price?.usd;
  const replacementUsd = replacement.price?.usd;
  const asOf = replacement.price?.asOf ?? target.price?.asOf ?? null;
  if (owns(replacement.id) && owns(target.id)) return { usd: 0, basis: 'both_owned', asOf };
  if (owns(replacement.id)) {
    return targetUsd === undefined
      ? { usd: null, basis: 'price_unavailable', asOf: null }
      : { usd: -targetUsd, basis: 'owned_replacement', asOf };
  }
  if (targetUsd === undefined || replacementUsd === undefined) return { usd: null, basis: 'price_unavailable', asOf: null };
  return { usd: round2(replacementUsd - targetUsd), basis: 'buy_replacement_vs_buy_target', asOf };
}

export const identityMaskOf = (ctx: RecContext, cards: ReadonlyMap<number, RankCard>) =>
  ctx.deck.commanders.reduce((mask, id) => mask | (cards.get(id)?.colorIdentity ?? 0), 0);

/**
 * A card's play rates when the commander's own decks can judge it: enough of them could have run the card (updated
 * since its release). Null otherwise: broad popularity says little about fit, and new cards aren't judged by older decks.
 */
export function commanderPlayRates(rates: ReadonlyMap<number, CardPlayRates>, cardId: number, corpus: RankCorpus): CardPlayRates | null {
  const r = rates.get(cardId);
  return r?.commanderRate && commanderShare(r.commanderDeckCount, corpus.settings) > 0 ? r : null;
}

/** Copies of a deck card the collection holds under its own name (a twin standing in is not this card's copy). */
export function ownCopies(availability: Availability | null, card: RankCard): number {
  const a = availability?.of(card.summary.id, card.isBasicLand) ?? null;
  return a && a.status !== 'unowned' && (a.status === 'basic' || a.cardId === card.summary.id) ? a.owned : 0;
}

/** Whether a card the collection doesn't supply helps a line the player opened to buying (`RecContext.buyFor`). */
const boughtFor = (card: RankCard, roles: readonly string[], lines: BuyLines | null): boolean =>
  lines !== null && linesBoughtFor(toTallyCard(card.summary, roles), lines).length > 0;

/** Cuts for a deck: rule problems first, then the cards the commander's decks run least. */
export function rankCuts({
  context,
  cards,
  rates,
  roles,
  corpus,
  roleTargets,
  scoring,
  availability,
  bracketFacts = null,
  affinity = null,
  buyLines = null,
  companion = null,
  limit,
}: {
  context: RecContext;
  /** The deck's main cards and its commanders. */
  cards: ReadonlyMap<number, RankCard>;
  rates: ReadonlyMap<number, CardPlayRates>;
  roles: ReadonlyMap<number, readonly string[]>;
  corpus: RankCorpus;
  /** The generic targets; the commander's role profile moves them (`roleTargetsFor`). */
  roleTargets: readonly RoleTarget[];
  scoring: ScoringConfig;
  /** The player's collection; null without one. */
  availability: Availability | null;
  /** The bracket rules and the deck's complete combos (T060); without them no bracket limit is checked. */
  bracketFacts?: DeckBracketFacts | null;
  /** Card pairs for the deck (T064): LOW_AFFINITY, once switched on, for commanders with enough decks of their own. */
  affinity?: AffinityInput | null;
  /** The lines the player opened to buying (`buyLines`): a card that helps one is not flagged NOT_OWNED. */
  buyLines?: BuyLines | null;
  /** The deck's companion (T126): the 99's cards that break its condition are mandatory cuts. */
  companion?: RankCompanion | null;
  limit: number;
}): CutResult {
  const mainIds = mainDeckIds(context);
  const bracket = bracketFacts ? cutBracketMarks(bracketFacts, context.bracket, context.deck.commanders) : null;
  // The learned curve's cut rule (T062), once switched on: expensive means over this commander's curve, not a fixed cost.
  const curve = scoring.skeleton.curveCuts ? curveTargetsFor(corpus, scoring) : null;
  const curveMean = curve ? curveMeanManaValue(curve) : null;
  const deckBuckets = curve ? deckCurveOf(mainIds, cards) : null;
  const judgeAffinity = affinity && scoring.affinity.lowAffinityCuts && commanderShare(corpus.effectiveDeckCount, corpus.settings) > 0;
  const lowAffinity = (id: number) => {
    if (!judgeAffinity || !affinity) return {};
    const a = deckAffinity(id, mainIds, affinity.lifts, affinity.weights, scoring.affinity);
    return a ? { lowAffinity: a.value < scoring.affinity.lowAffinityScore } : {};
  };
  const highOnCurve = (manaValue: number) =>
    curve && deckBuckets && curveMean !== null
      ? { highOnCurve: manaValue >= curveMean && curveOverloaded(curve, deckBuckets, manaValue, scoring.skeleton.curveOverloadRatio) }
      : {};
  // Play rates judge a cut only once the commander's own decks can (`commanderPlayRates`).
  const commanderRateFor = (id: number) => commanderPlayRates(rates, id, corpus);
  const identityMask = identityMaskOf(context, cards);
  const companionCuts = companionCutIds(companion);
  const scored = scoreCuts(
    mainIds.flatMap((id) => {
      const card = cards.get(id);
      if (!card) return [];
      const rate = commanderRateFor(id)?.commanderRate;
      return [
        {
          cardId: card.summary.id,
          manaValue: card.summary.manaValue,
          isLand: isFrontLand(card.summary.typeLine),
          isCommanderLegal: card.legal,
          withinIdentity: context.deck.commanders.length === 0 || fitsIdentity(card.colorIdentity, identityMask),
          gameChanger: card.summary.gameChanger,
          roleIds: [...(roles.get(id) ?? [])],
          // Basic lands aren't in the corpus stats, so they'd all look unplayed.
          corpusScore: rate && !card.isBasicLand ? commanderCorpusScore(rate, scoring.corpus) : null,
          ...(bracket ? bracket.marks(id) : {}),
          ...highOnCurve(card.summary.manaValue),
          ...(card.isBasicLand ? {} : lowAffinity(id)),
          ...(companionCuts.has(id) ? { breaksCompanion: true } : {}),
        },
      ];
    }),
    {
      includeGameChangers: context.includeGameChangers,
      gameChangerLimit: bracketFacts ? gameChangerLimit(context.bracket, bracketFacts.rules) : Number.POSITIVE_INFINITY,
      roleTargets: roleTargetsFor(roleTargets, corpus, scoring.skeleton.edhrecPrior),
      severeSynergyScore: corpus.settings.severeSynergyScore,
      scoring: scoring.cuts,
      ...(bracket ? bracket.options : {}),
    },
  );

  // A card every deck runs is never offered to come out, by Cut or by Swap, which deals these, however rarely the
  // commander's decks play it; one no such deck may hold still does.
  const everyDeck = new Set(bracketFacts?.cards.everyDeck);
  const offered = scored.filter((s) => !everyDeck.has(s.cardId) || s.reasons.some((r) => ILLEGAL_REASONS.has(r)));
  const suggestions = offered.slice(0, limit).flatMap((s): CutSuggestion[] => {
    const card = cards.get(s.cardId);
    if (!card) return [];
    const a = availability?.of(s.cardId, card.isBasicLand) ?? null;
    // Only 'only' mode flags unowned cards: in 'first' mode the collection is a preference, not a rule. A basic land, a
    // card an owned twin can stand in for, or a card for a line the player opened to buying is never unowned.
    const notOwned = a?.status === 'unowned' && ownedOnly(context) && !boughtFor(card, roles.get(s.cardId) ?? [], buyLines);
    const copies = ownCopies(availability, card);
    return [
      {
        card: card.summary,
        cutScore: s.cutScore,
        reasons: notOwned ? [...s.reasons, 'NOT_OWNED'] : s.reasons,
        severity: s.severity,
        corpus: commanderRateFor(s.cardId)?.evidence ?? null,
        owned: copies > 0 ? { quantity: copies } : null,
      },
    ];
  });
  return { mode: modeOf(context), confidence: corpus.confidence, suggestions };
}

/** Cards to add in display groups, in 'only' mode the cards worth buying, and the combos one card short. */
export interface AddRanking {
  groups: { category: CardCategory; suggestions: AddSuggestion[] }[];
  buyList?: BuyAddSuggestion[];
  combos?: ComboSuggestion[];
  /** Unowned candidates the budget left out for having no price; set only under a budget (v37). */
  unpricedSkipped?: number;
}

/**
 * Cards to add, grouped by type: what decks with this commander run, scored by play rate and by the roles the deck is
 * short on. In 'only' mode the groups hold what the collection supplies and the unowned cards that would do clearly
 * better go to the buy list; in 'first' mode owned cards move up by `ownedBoost`.
 */
/**
 * A card's staple score (T083), carried in the score breakdown at weight 0 (`app_config.scoring` weights.add.staple):
 * it never moves the total, and breaks ties (`byStaple`). Cards the commander's decks never run all score the same
 * corpus floor, and without it they tied and fell back to name order. Null when the scores weren't loaded.
 */
export const stapleOf = (staples: ReadonlyMap<number, number> | null | undefined, cardId: number): number | null =>
  staples ? round2(staples.get(cardId) ?? 0) : null;

/** Equal scores, the wider staple first (T083): a comparator for the step after the score. */
export const byStaple = (a: Pick<ScoreBreakdown, 'components'>, b: Pick<ScoreBreakdown, 'components'>): number =>
  (b.components.staple ?? 0) - (a.components.staple ?? 0);

/**
 * The add score's mana component for a deck (`colourFix`): how much a land fixes the colours the deck is short of,
 * against Deck stats' capped source targets. Always null while `weights.add.mana` is 0.
 */
function manaFixer(
  context: RecContext,
  cards: ReadonlyMap<number, RankCard>,
  deckCards: ReadonlyMap<number, RankCard>,
  scoring: ScoringConfig,
): (card: RankCard) => number | null {
  if (scoring.weights.add.mana <= 0) return () => null;
  const rowOf = (id: number) => deckCards.get(id) ?? cards.get(id);
  const mask = identityMaskOf(context, new Map([...cards, ...deckCards]));
  const deckColours = manaLetters(maskToIdentity(mask));
  const main = context.deck.cards.flatMap((e): ManaEntry[] => {
    const row = e.section === 'main' ? rowOf(e.cardId) : undefined;
    return row ? [{ card: row.summary as ManaCard, quantity: e.quantity }] : [];
  });
  const commanders = context.deck.commanders.flatMap((id) => rowOf(id)?.summary ?? []) as ManaCard[];
  const cap = scoring.build.colourSourceCaps[deckColours.length] ?? null;
  const short = shortColours(main, commanders, deckColours, cap);
  return (card) => {
    const fix = colourFix(card.summary as ManaCard, short, deckColours);
    return fix === null ? null : round2(fix);
  };
}

export function rankAdds({
  canAdd,
  context,
  poolIds,
  cards,
  rates,
  deckRates = null,
  roles,
  corpus,
  roleTargets,
  roleTags,
  ownedBoost,
  scoring,
  availability,
  standIns = NO_STAND_INS,
  bracketFacts = null,
  deckCards = NO_STAND_INS,
  affinity = null,
  staples = null,
  buyLines = null,
  month = null,
  companion = null,
  ease = null,
  easeFor,
  limitPerCategory,
}: {
  canAdd?: (id: number) => boolean;
  context: RecContext;
  /** The pool's card ids: in 'only' mode the collection's pool and the open pool together, for the buy list. */
  poolIds: readonly number[];
  /** The pool's cards. */
  cards: ReadonlyMap<number, RankCard>;
  rates: ReadonlyMap<number, CardPlayRates>;
  /** Play rates for the deck's cards, used by the Add pair gate. */
  deckRates?: ReadonlyMap<number, CardPlayRates> | null;
  /** The deck's main cards' roles and the pool's. */
  roles: ReadonlyMap<number, readonly string[]>;
  corpus: RankCorpus;
  roleTargets: readonly RoleTarget[];
  /** The tracked roles' tags, for naming the roles a card fills. */
  roleTags: ReadonlyMap<string, TagRef>;
  ownedBoost: number;
  scoring: ScoringConfig;
  /** The player's collection; null without one. */
  availability: Availability | null;
  /** Rows for owned cards that may stand in for a twin (`Availability.standInIds`). */
  standIns?: ReadonlyMap<number, RankCard>;
  /**
   * The bracket rules and the deck's combos (T060): mass land denial stays out below its bracket, and the combos one
   * card short make the "complete a combo" group. Their missing cards' rows and rates belong in `cards` and `rates`.
   */
  bracketFacts?: DeckBracketFacts | null;
  /** The deck's main cards, for its curve (T062); the curve component is left out without them. */
  deckCards?: ReadonlyMap<number, RankCard>;
  /** Card pairs for the deck (T064): the `deck` component, and the cards its pairs point to join the pool. */
  affinity?: AffinityInput | null;
  /** Each card's global staple score (`card_stats`), 0..1 (T083): breaks ties between equal scores (`stapleOf`). */
  staples?: ReadonlyMap<number, number> | null;
  /**
   * 'only' mode: the lines the player opened to buying that are still short (`openBuyLines`). A card the collection
   * doesn't supply that helps one is listed with the collection's cards, not owned, and stays off the buy list.
   */
  buyLines?: BuyLines | null;
  /** The current month, 'YYYY-MM' (`monthOf`): cards' ages for a v2 learned ranker, which requires it. */
  month?: string | null;
  /** The deck's companion (T126): cards that break its condition are never suggested, combo completions included. */
  companion?: RankCompanion | null;
  /** The deck's EASE inputs, required by a v4 learned ranker (T125). */
  ease?: EaseContext | null;
  /** Builds EASE inputs using the nonland candidates in this request for the neutral quantile. */
  easeFor?: (candidates: readonly number[]) => EaseContext;
  limitPerCategory: number;
}): AddRanking {
  const only = availability !== null && ownedOnly(context);
  const excluded = withCompanionExclusions(bracketExclusions(bracketFacts, context.bracket), cards, companion);
  const deckRoleCounts = new Map<string, number>();
  for (const id of mainDeckIds(context))
    for (const role of roles.get(id) ?? []) deckRoleCounts.set(role, (deckRoleCounts.get(role) ?? 0) + 1);
  const shortfalls = roleShortfalls(deckRoleCounts, roleTargetsFor(roleTargets, corpus, scoring.skeleton.edhrecPrior));
  const curve = curveTargetsFor(corpus, scoring);
  const deckBuckets = curve ? deckCurveOf(mainDeckIds(context), deckCards) : null;
  /** The curve component (T062): null without a curve, and for lands, which the curve doesn't count. */
  const curveFor = (card: RankCard) =>
    curve && deckBuckets && !isFrontLand(card.summary.typeLine) ? round2(curveShortfall(curve, deckBuckets, card.summary.manaValue)) : null;
  const roleLabels = new Map(roleTargets.map((t) => [t.roleId, t.label]));
  // The mana component: read only while it has a weight, so a request doesn't pay for the mana base otherwise.
  const manaFixFor = manaFixer(context, cards, deckCards, scoring);

  const askedBand = askedBandOf(context.bracket, context.competitive);
  const corpusOf = (cardId: number) => {
    const r = rates.get(cardId);
    const b = blendPlayRates(cards.get(cardId), r, corpus, askedBand, scoring);
    const corpusScore = corpusComponent(
      {
        commanderRate: b?.commanderRate ?? null,
        commanderDeckCount: b?.commanderDeckCount ?? 0,
        baseline: b?.baseline ?? 0,
        baselineDeckCount: b?.baselineDeckCount ?? 0,
        hasExternalPrior: b?.hasExternalPrior ?? false,
      },
      corpus.settings,
      scoring.corpus,
    );
    return { cardId, rates: r, corpusScore };
  };
  const inPool = new Set(poolIds);
  const poolWithNeighbours = [...poolIds, ...(affinity?.neighbours ?? []).filter((id) => !inPool.has(id) && cards.has(id))];
  const scoredPool = poolWithNeighbours.filter((id) => !excluded.has(id)).map(corpusOf);
  const mainIds = mainDeckIds(context);
  const deckIds = new Set<number>([...context.deck.commanders, ...mainIds]);
  const pairMin = scoring.affinity.addPairGatePlayedMin;
  const lifts =
    affinity && deckRates && pairMin !== undefined
      ? gatePairLifts(affinity.lifts, new Map([...rates, ...deckRates]), corpus, pairMin, 'askedOrHigher', askedBand, true)
      : affinity?.lifts;
  const affinityOf = (cardId: number) =>
    affinity && lifts ? deckAffinity(cardId, mainIds, lifts, affinity.weights, scoring.affinity) : null;
  // Cards too new for play data score like a typical candidate: not buried for being new, not promoted either.
  const neutralCorpus = neutralCorpusValue(
    scoredPool.flatMap((p) => (p.corpusScore ? [p.corpusScore.value] : [])),
    scoring.corpus,
  );

  // A card that would complete a combo above the bracket says so.
  const overCombos = new Map<number, ComboRef[]>();
  for (const c of bracketFacts?.combos ?? []) {
    if (c.missing === null || !bracketFacts || !overBracket(c, context.bracket, bracketFacts.rules)) continue;
    overCombos.set(c.missing, [...(overCombos.get(c.missing) ?? []), comboRef(c, bracketFacts.rules, resultWeigher(scoring.combos))]);
  }

  const cap = effectiveCapUsd(context.budget);
  /** The unowned cards the budget left out for having no price, for the Deck stats sheet. */
  const unpriced = new Set<number>();
  const learned = learnedScorer(
    scoring.learned ?? null,
    scoredPool.map((p) => ({ cardId: p.cardId, rates: p.rates ?? null })),
    cards,
    corpus,
    staples,
    {
      bracket: context.bracket,
      competitive: context.competitive,
      month,
      ease:
        easeFor?.(
          scoredPool.flatMap(({ cardId }) => {
            const card = cards.get(cardId);
            return card && !isFrontLand(card.summary.typeLine) ? [cardId] : [];
          }),
        ) ?? ease,
    },
  );
  const scoreOne = ({ cardId, rates: r, corpusScore }: ReturnType<typeof corpusOf>) => {
    const card = cards.get(cardId);
    if (!card) return [];
    const { gap, roleIds } = roleGap([...(roles.get(cardId) ?? [])], shortfalls);
    const owning = owningOf(card, availability, standIns);
    // An owned twin the deck already holds can't stand in: the one copy is in use here.
    if (deckIds.has(owning.summary.id) || (canAdd && !canAdd(owning.summary.id))) return [];
    // The budget (v37) leaves out unowned cards over the cap, and unpriced ones; the role queue's next card fills in.
    if (!withinBudget(owning.summary, owning.supplied, card.isBasicLand, cap)) {
      if (owning.summary.price === null) unpriced.add(cardId);
      return [];
    }
    const deck = affinityOf(cardId);
    const suggestion: AddSuggestion = {
      card: bracketFacts?.catalog
        ? { ...owning.summary, competitiveRate: bracketFacts.catalog.get(owning.summary.id)?.rate ?? 0 }
        : owning.summary,
      category: cardCategory(card.summary.typeLine),
      score:
        learned?.(cardId, deck ? deck.value : null) ??
        blendScore(
          {
            tag: null,
            manaValue: null,
            staple: stapleOf(staples, cardId),
            corpus: round2(corpusScore?.value ?? neutralCorpus),
            votes: null,
            role: round2(gap),
            curve: curveFor(card),
            deck: deck ? round2(deck.value) : null,
            mana: manaFixFor(card),
          },
          scoring.weights.add,
        ),
      corpus: r?.evidence ?? null,
      fillsRoles: roleIds.flatMap((id): TagRef[] => {
        const tag = roleTags.get(id);
        return tag ? [{ ...tag, label: roleLabels.get(id) ?? tag.label }] : [];
      }),
      owned: owning.owned,
      ...(owning.conflicts ? { conflicts: owning.conflicts } : {}),
      ...(overCombos.has(cardId) ? { completesOverBracket: overCombos.get(cardId) } : {}),
      ...(deck && deck.pairedWith.length > 0 ? { pairedWith: deck.pairedWith.map((id) => id as CardId) } : {}),
    };
    const bought = only && !owning.supplied && boughtFor(card, roles.get(cardId) ?? [], buyLines);
    return [{ suggestion, supplied: owning.supplied, bought }];
  };
  const scored = scoredPool.flatMap(scoreOne);
  const listed = (only ? scored.filter((s) => s.supplied || s.bought) : scored).map((s) => s.suggestion);
  const combos = bracketFacts
    ? completeACombo(bracketFacts, context.bracket, excluded, (id) => scoreOne(corpusOf(id))[0], only, scoring)
    : undefined;

  const groups = ADD_CATEGORIES.map((category) => ({
    category,
    suggestions: onceEach(
      listed
        .filter((s) => s.category === category)
        .sort(
          (a, b) =>
            rankKey(b.score.total, b.owned !== null, ownedBoost) - rankKey(a.score.total, a.owned !== null, ownedBoost) ||
            byStaple(a.score, b.score),
        ),
    ).slice(0, limitPerCategory),
  })).filter((g) => g.suggestions.length > 0);
  const skipped = cap === null ? {} : { unpricedSkipped: unpriced.size };
  if (!only) return { groups, ...(combos ? { combos } : {}), ...skipped };

  // The buy list measures against what the collection supplies, and leaves out the cards already listed as bought.
  const best = new Map<CardCategory, number>();
  for (const { suggestion: s, supplied } of scored) if (supplied) best.set(s.category, Math.max(best.get(s.category) ?? 0, s.score.total));
  const candidates = scored.filter((s) => !s.supplied && !s.bought).map((s) => s.suggestion);
  return {
    groups,
    buyList: buyList(candidates, (c) => best.get(c.category) ?? 0, scoring.collection),
    ...(combos ? { combos } : {}),
    ...skipped,
  };
}

/**
 * "Complete a combo": the combos the deck is one named card short of that the bracket
 * allows, one entry per missing card (its best combo), ordered by what the combo does and then by the missing card's
 * score as an add. Cards the collection supplies and cards to buy are capped apart, at `maxSuggestions` each, so the
 * owned ones always have room; cards to buy come in every mode, 'only' included (the Combo Upgrades section).
 */
export function completeACombo(
  facts: DeckBracketFacts,
  bracket: RecContext['bracket'],
  excluded: ReadonlySet<number>,
  score: (cardId: number) => { suggestion: AddSuggestion; supplied: boolean } | undefined,
  only: boolean,
  scoring: ScoringConfig,
): ComboSuggestion[] {
  const best = new Map<number, { combo: ComboFacts; weight: number }>();
  for (const c of facts.combos) {
    if (c.missing === null || excluded.has(c.missing) || overBracket(c, bracket, facts.rules)) continue;
    const weight = comboResultWeight(c, scoring.combos);
    const held = best.get(c.missing);
    if (!held || weight > held.weight || (weight === held.weight && c.pieces.length < held.combo.pieces.length))
      best.set(c.missing, { combo: c, weight });
  }
  const ranked = [...best]
    .flatMap(([missing, { combo, weight }]) => {
      const scored = score(missing);
      if (!scored) return [];
      const { suggestion } = scored;
      const entry: ComboSuggestion = {
        ...comboRef(combo, facts.rules, resultWeigher(scoring.combos)),
        card: suggestion.card,
        pieceIds: combo.pieces.filter((id) => id !== missing).map((id) => id as CardId),
        alsoNeeded: [...combo.templateNames],
        score: suggestion.score,
        owned: suggestion.owned,
        ...(suggestion.conflicts ? { conflicts: suggestion.conflicts } : {}),
      };
      // 'only' mode counts a card as owned when the collection supplies it; otherwise ownership says.
      const owned = only ? scored.supplied : suggestion.owned !== null;
      return [{ entry, weight, owned }];
    })
    .sort((a, b) => b.weight - a.weight || b.entry.score.total - a.entry.score.total || a.entry.card.name.localeCompare(b.entry.card.name));
  const capped = (owned: boolean) => ranked.filter((e) => e.owned === owned).slice(0, scoring.combos.maxSuggestions);
  return [...capped(true), ...capped(false)]
    .sort((a, b) => b.weight - a.weight || b.entry.score.total - a.entry.score.total || a.entry.card.name.localeCompare(b.entry.card.name))
    .map((e) => e.entry);
}

/** A replacement candidate with what ranking reads, and nothing only a screen shows. */
export interface SwapRankCandidate {
  cardId: number;
  card: SwapRankCard;
  tagSimilarity: number;
  stapleScore: number;
  functionalTwin: boolean;
  /** The rung that found it (T088). Absent on a pool cached before v36: read as 'tags'. */
  match?: SwapMatch;
  rates: CardPlayRates | null;
}

/** A candidate with all its suggestion shows. */
export interface SwapPoolCandidate extends SwapRankCandidate {
  card: RankCard;
  matchedTags: TagMatch[];
  /** The candidate's tracked role ids, for the roles its suggestion card carries (T045). */
  roles?: readonly string[];
}

/** What ranks a card's replacements and doesn't depend on the rest of the deck, so it can be shared across decks and cached. */
export interface SwapRankPool<C extends SwapRankCandidate = SwapRankCandidate> {
  target: C['card'];
  corpus: RankCorpus;
  candidates: C[];
}

/** The same with all the suggestions show. */
export type SwapPool = SwapRankPool<SwapPoolCandidate>;

/** A ranked replacement: its card as the pool holds it, and the candidate it came from instead of its tag matches. */
export type RankedSwap<C extends SwapRankCandidate = SwapRankCandidate> = Omit<SwapSuggestion, 'card' | 'matchedTags'> & {
  /** The candidate's own card, or the owned twin standing in for it. */
  card: C['card']['summary'];
  candidate: C;
};

/** `SwapResult` before its suggestions are filled in. */
export type RankedSwaps<C extends SwapRankCandidate = SwapRankCandidate> = Omit<SwapResult, 'target' | 'suggestions' | 'buyList'> & {
  target: C['card']['summary'];
  suggestions: RankedSwap<C>[];
  buyList?: (RankedSwap<C> & BuyValue)[];
};

/** Each card once, the first pool's row first. */
function mergeCandidates<C extends SwapRankCandidate>(first: readonly C[], second: readonly C[]): C[] {
  const ids = new Set(first.map((c) => c.cardId));
  return [...first, ...second.filter((c) => !ids.has(c.cardId))];
}

/** The swap ladder's rungs, strictest first. */
const SWAP_RUNGS: readonly SwapMatch[] = ['tags', 'role', 'slot'];
const rungOf = (c: Pick<SwapRankCandidate, 'match'>): SwapMatch => (c.match === 'role' || c.match === 'slot' ? c.match : 'tags');

/**
 * A swap list under a deck ranker (T125): each rung in the blend's order, then the slots its learned-scored cards
 * (nonlands) held refilled in the learned order. Lands keep the blend's places, since the two scores are on
 * different scales.
 */
function learnedInBlendSlots<T extends { suggestion: RankedSwap; blend: ScoreBreakdown; learned: boolean }>(
  items: readonly T[],
  byKey: (score: (s: T) => number) => (a: T, b: T) => number,
): T['suggestion'][] {
  // A twin can show as another candidate's card: each order keeps one copy of a shown card before the slots are
  // filled, so a later duplicate can't shift a land's place.
  const onceShown = (ordered: readonly T[]) => {
    const seen = new Set<number>();
    return ordered.filter((s) => !seen.has(s.suggestion.card.id) && seen.add(s.suggestion.card.id));
  };
  return SWAP_RUNGS.flatMap((rung) => {
    const inRung = items.filter((s) => s.suggestion.match === rung);
    const blendOrder = onceShown([...inRung].sort(byKey((s) => s.blend.total)));
    const learnedOrder = onceShown(inRung.filter((s) => s.learned).sort(byKey((s) => s.suggestion.score.total)));
    let next = 0;
    return blendOrder.map((s) => (s.learned ? (learnedOrder[next++] ?? s) : s).suggestion);
  });
}

/** Each rung best first; a lower rung joins only while the rungs above give fewer than `min`. */
function ladder<T extends Pick<SwapSuggestion, 'match'>>(sorted: readonly T[], min: number): T[] {
  const out: T[] = [];
  for (const rung of SWAP_RUNGS) {
    if (out.length >= min) break;
    out.push(...sorted.filter((s) => s.match === rung));
  }
  return out;
}

/** A card with its cEDH rate, 0 for one the catalog has none for. */
const withCompetitiveRate = <S extends SwapCardFacts>(summary: S, catalog: NonNullable<DeckBracketFacts['catalog']>): S => ({
  ...summary,
  competitiveRate: catalog.get(summary.id)?.rate ?? 0,
});

/** What a swap pool is ranked with. */
export interface SwapRankOptions<C extends SwapRankCandidate = SwapRankCandidate> {
  context: RecContext;
  limit: number;
  ownedBoost: number;
  scoring: ScoringConfig;
  /** The player's collection; null without one. */
  availability?: Availability | null;
  /** Rows for owned cards that may stand in for a twin (`Availability.standInIds`). */
  standIns?: ReadonlyMap<number, C['card']>;
  /** Each card's cEDH rate, carried on a replacement for Deck stats' power reading; absent without power data. */
  catalog?: DeckBracketFacts['catalog'];
  /** Whether swapping a card in for the target keeps the deck within its bracket (`swapGuard`); absent: no check. */
  canSwap?: (id: number) => boolean;
  /** 'only' mode: the unfiltered pool the buy list is drawn from. */
  buyPool?: SwapRankPool<C> | null;
  /** Cards the bracket keeps out (`bracketExclusions`). */
  excluded?: ReadonlySet<number>;
  /** Card pairs for the deck (T064): a replacement's `deck` component, against the deck without the target. */
  affinity?: AffinityInput | null;
  /** A deck ranker for this Swap request. Static alternatives use the blend. */
  learned?: LearnedRanker | null;
  /** The current month for card ages in the learned scorer. */
  month?: string | null;
  /** EASE inputs from the deck without the target, with neutral over its nonland candidates. */
  easeFor?: (candidates: readonly number[]) => EaseContext;
  /** The deck's companion (T126): replacements that break its condition are left out. */
  companion?: RankCompanion | null;
}

/** `rankSwapPool` over a pool that holds all its suggestions show. */
export function rankSwaps(pool: SwapPool, options: SwapRankOptions<SwapPoolCandidate>): SwapResult {
  const { suggestions, buyList: worthBuying, ...ranked } = rankSwapPool(pool, options);
  const shown = <T extends RankedSwap<SwapPoolCandidate>>({ candidate, ...rest }: T) => ({ ...rest, matchedTags: candidate.matchedTags });
  return { ...ranked, suggestions: suggestions.map(shown), ...(worthBuying ? { buyList: worthBuying.map(shown) } : {}) };
}

/**
 * Ranks a swap pool for one deck: leaves out the deck's own cards, then blends scores. A looser rung's cards (T088)
 * score without the tag component and are listed only while the rungs above give too few. In 'only' mode the suggestions
 * are what the collection supplies (the pool read for it) and the unowned cards of `buyPool` (the pool everyone gets)
 * that would do clearly better go to the buy list; in 'first' mode owned cards move up by `ownedBoost`.
 */
export function rankSwapPool<C extends SwapRankCandidate>(
  pool: SwapRankPool<C>,
  {
    context,
    limit,
    ownedBoost,
    scoring,
    availability = null,
    standIns = NO_STAND_INS,
    canSwap,
    catalog,
    buyPool = null,
    excluded = NO_EXCLUSIONS,
    affinity = null,
    companion = null,
    learned = null,
    month = null,
    easeFor,
  }: SwapRankOptions<C>,
): RankedSwaps<C> {
  const only = availability !== null && ownedOnly(context);
  const mode = modeOf(context);
  const target = pool.target.summary;
  const inDeck = new Set<number>([...context.deck.commanders, ...context.deck.cards.map((c) => c.cardId)]);
  const rejects = companionRejects(companion);
  const candidates = (only && buyPool ? mergeCandidates(pool.candidates, buyPool.candidates) : pool.candidates).filter(
    // The similarity floor is the tags rung's: a looser rung's cards were not found by their tags.
    (c) =>
      !inDeck.has(c.cardId) &&
      !excluded.has(c.cardId) &&
      !rejects(c.card.summary) &&
      (rungOf(c) !== 'tags' || c.tagSimilarity >= scoring.swap.tagSimilarityFloor),
  );
  const owns = ownsWith(availability);
  const deckWithoutTarget = mainDeckIds(context).filter((id) => id !== target.id);
  const learnedScore =
    learned &&
    learnedScorer(
      learned,
      candidates,
      new Map(candidates.map(({ cardId, card }) => [cardId, card])),
      pool.corpus,
      new Map(candidates.map(({ cardId, stapleScore }) => [cardId, stapleScore])),
      {
        bracket: context.bracket,
        competitive: context.competitive,
        month,
        ease: easeFor?.(candidates.flatMap(({ cardId, card }) => (isFrontLand(card.summary.typeLine) ? [] : [cardId]))),
      },
    );

  // undefined: no corpus loaded at all. null: too new to judge by play rates.
  const corpusScores = new Map(
    candidates.map((c) => {
      const r = blendPlayRates(c.card, c.rates ?? undefined, pool.corpus, askedBandOf(context.bracket, context.competitive), scoring);
      const score = r
        ? corpusComponent(
            {
              commanderRate: r.commanderRate,
              commanderDeckCount: r.commanderDeckCount,
              baseline: r.baseline,
              baselineDeckCount: r.baselineDeckCount,
              hasExternalPrior: r.hasExternalPrior,
            },
            pool.corpus.settings,
            scoring.corpus,
          )
        : undefined;
      return [c.cardId, score] as const;
    }),
  );
  // Cards too new for play data score like a typical candidate: not buried for being new, not promoted either.
  const neutralCorpus = neutralCorpusValue(
    [...corpusScores.values()].flatMap((s) => (s ? [s.value] : [])),
    scoring.corpus,
  );
  // The collection-aware weights are for choosing among owned cards alone. 'first' ranks every card, so it keeps the
  // everyday weights and differs from a collection-less ranking only by the owned boost.
  const baseWeights = scoring.weights.swap[only ? 'collection_aware' : 'collection_less'];
  const cap = effectiveCapUsd(context.budget);

  const scored = candidates.flatMap((c) => {
    const card = c.card.summary;
    const owning = owningOf(c.card, availability, standIns);
    // An owned twin the deck already holds can't stand in: the one copy is in use here.
    if (inDeck.has(owning.summary.id) || (canSwap && !canSwap(owning.summary.id))) return [];
    // The budget (v37) leaves out unowned cards over the cap, and unpriced ones; the ladder fills from what is left.
    if (!withinBudget(owning.summary, owning.supplied, c.card.isBasicLand, cap)) return [];
    const deck = affinity ? deckAffinity(c.cardId, deckWithoutTarget, affinity.lifts, affinity.weights, scoring.affinity) : null;
    const known = corpusScores.get(c.cardId);
    const corpusScore = known === null ? { value: neutralCorpus, weightScale: scoring.corpus.baselineWeight } : (known ?? null);
    const suggestion: RankedSwap<C> = {
      candidate: c,
      card: catalog ? withCompetitiveRate(owning.summary, catalog) : owning.summary,
      functionalTwin: c.functionalTwin,
      match: rungOf(c),
      corpus: c.rates?.evidence ?? null,
      votes: { score: 0.5, voteCount: 0, myVote: null },
      costDelta: costDelta(target, owning.summary, owns),
      owned: owning.owned,
      ...(owning.conflicts ? { conflicts: owning.conflicts } : {}),
      ...(deck && deck.pairedWith.length > 0 ? { pairedWith: deck.pairedWith.map((id) => id as CardId) } : {}),
      score: blendScore(
        {
          tag: rungOf(c) === 'tags' ? round2(c.tagSimilarity) : null,
          manaValue: round2(manaValueProximity(card.manaValue, target.manaValue, scoring.swap.manaValueFalloff)),
          staple: round2(c.stapleScore),
          corpus: corpusScore ? round2(corpusScore.value) : null,
          votes: null,
          role: null,
          deck: deck ? round2(deck.value) : null,
        },
        corpusScore ? { ...baseWeights, corpus: baseWeights.corpus * corpusScore.weightScale } : baseWeights,
      ),
    };
    // A deck ranker scores nonlands only; a land keeps the blend, so the two kinds never share one scale (T125).
    const learned = learnedScore?.(c.cardId, deck?.value ?? null) ?? null;
    return [
      {
        suggestion: learned ? { ...suggestion, score: learned } : suggestion,
        blend: suggestion.score,
        learned: learned !== null,
        supplied: owning.supplied,
      },
    ];
  });
  type Scored = (typeof scored)[number];
  const byKey = (score: (s: Scored) => number) => (a: Scored, b: Scored) =>
    rankKey(score(b), b.suggestion.owned !== null, ownedBoost) - rankKey(score(a), a.suggestion.owned !== null, ownedBoost);
  const kept = only ? scored.filter((s) => s.supplied) : scored;
  const sorted = learnedScore
    ? learnedInBlendSlots(kept, byKey)
    : [...kept].sort(byKey((s) => s.suggestion.score.total)).map((s) => s.suggestion);
  const listed = onceEach(ladder(sorted, scoring.swap.ladderMinSuggestions));
  const suggestions = listed.slice(0, limit);

  const result: RankedSwaps<C> = { mode, target, confidence: pool.corpus.confidence, suggestions };
  if (only) {
    // Each unowned card is measured against the best listed card scored on its own scale (learned or blend).
    const learnedIds = new Set(kept.filter((s) => s.learned).map((s) => s.suggestion));
    const best = (learned: boolean) => listed.reduce((max, s) => (learnedIds.has(s) === learned ? Math.max(max, s.score.total) : max), 0);
    // The buy list stays on the tags rung: a looser match is not worth buying for.
    const unowned = scored.filter((s) => !s.supplied && s.suggestion.match === 'tags');
    const scaleOf = new Map(unowned.map((s) => [s.suggestion, s.learned]));
    result.buyList = buyList(
      unowned.map((s) => s.suggestion),
      (s) => best(scaleOf.get(s) ?? false),
      scoring.collection,
    );
  }
  if (suggestions.length === 0) result.emptyReason = only ? 'NOTHING_OWNED_FITS' : 'NO_CANDIDATES';
  return result;
}
