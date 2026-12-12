import type { CorpusConfidence } from '../contract';
import type { CorpusScoring } from './config';
import { askedBandOf, BRACKET_BANDS, COUNTED_BANDS } from '../formats/commander/bracket';

/**
 * Deck counts where a commander's evidence starts to count (minDecks) and gets full weight (fullDecks). Evidence is the
 * commander's own decks, plus the EDHREC prior's strength when the commander has a page (T061, `cardPrior`).
 */
export interface CorpusThresholds {
  minDecks: number;
  fullDecks: number;
}

/** How a commander's decks play a card: inclusion shrunk toward the baseline, and how far above the baseline it is. */
export interface CommanderCardRate {
  inclusion: number;
  synergy: number;
}

const clamp = (n: number, low: number, high: number) => Math.min(high, Math.max(low, n));
const clamp01 = (n: number) => clamp(n, 0, 1);

/**
 * Inclusion shrunk toward a prior, (x + α·p) / (n + α), so a few decks can't swing it.
 *
 * `prior` is the colour baseline p0 by default. When an external prior is available for this commander it is passed
 * instead, which is what the `edhrec` arm of `spike:edhrec:prior` measures: shrinking toward a commander-specific rate
 * beats shrinking toward "how often decks of these colours run it".
 */
export function shrunkInclusion(decksWith: number, deckCount: number, prior: number, alpha: number): number {
  return (decksWith + alpha * prior) / (deckCount + alpha);
}

/**
 * Decks last updated in or after the card's release month ('YYYY-MM'; null counts every deck). A deck last touched
 * before a card existed says nothing about whether players run it.
 */
export function decksSinceRelease(deckMonths: Readonly<Record<string, number>>, releaseMonth: string | null): number {
  let total = 0;
  for (const [month, count] of Object.entries(deckMonths)) {
    if (releaseMonth === null || month >= releaseMonth) total += count;
  }
  return total;
}

/**
 * 0..1 score from a commander's decks. Mostly synergy (cards this commander's decks run more than decks in general),
 * partly inclusion, so proven staples still score: s·(0.5 + 0.5·clip(synergy / scale)) + (1 − s)·√inclusion, with s
 * `synergyShare` and scale `synergyScale` (`app_config.scoring.corpus`). The 0.5s map clipped synergy onto 0..1.
 */
export function commanderCorpusScore({ inclusion, synergy }: CommanderCardRate, { synergyScale, synergyShare }: CorpusScoring): number {
  const fromSynergy = 0.5 + 0.5 * clamp(synergy / synergyScale, -1, 1);
  return clamp01(synergyShare * fromSynergy + (1 - synergyShare) * Math.sqrt(clamp01(inclusion)));
}

/** 0..1 score from how widely the card is played in decks whose color identity allows it. */
export function baselineCorpusScore(baseline: number): number {
  return Math.sqrt(clamp01(baseline));
}

/** Share of the corpus signal taken from the commander's own decks: 0 below minDecks, rising to 1 at fullDecks. */
export function commanderShare(deckCount: number, { minDecks, fullDecks }: CorpusThresholds): number {
  if (deckCount < minDecks) return 0;
  if (fullDecks <= minDecks) return 1;
  return clamp01((deckCount - minDecks) / (fullDecks - minDecks));
}

export function corpusConfidence(deckCount: number, { minDecks, fullDecks }: CorpusThresholds): CorpusConfidence {
  if (deckCount >= fullDecks) return 'full';
  if (deckCount >= minDecks) return 'low';
  return 'none';
}

/** A commander key (one commander or a partner pair) and its corpus decks. */
export interface CorpusKey {
  id: number;
  /** The lower card id of a pair. */
  commander1: number;
  commander2: number | null;
  /** Color identity bitmask of the key's commanders. */
  identity: number;
  deckCount: number;
  /** Decks by last-updated month ('YYYY-MM'). */
  deckMonths: Readonly<Record<string, number>>;
}

/** A key whose decks count for a deck: its own commanders' key at full weight, or a borrowed key at a reduced weight. */
export interface CorpusSource extends CorpusKey {
  weight: number;
  borrowed: boolean;
}

export interface CorpusSources {
  /** The key for exactly these commanders, when it has decks. */
  own: CorpusKey | null;
  sources: CorpusSource[];
  ownDeckCount: number;
  borrowedDeckCount: number;
  /** Own decks plus borrowed decks at their weight: the count confidence and the commander share are judged on. */
  effectiveDeckCount: number;
}

export interface PoolSettings {
  minDecks: number;
  /** Weight of each borrowed deck relative to one of the commanders' own decks (0 turns borrowing off). */
  partnerPoolWeight: number;
}

const involves = (key: CorpusKey, ids: readonly number[]) =>
  ids.includes(key.commander1) || (key.commander2 !== null && ids.includes(key.commander2));

/**
 * Which commander keys' decks describe a deck with these commanders. Their own key stands alone once it has minDecks.
 * Below that, every other key led by one of these commanders (a partner's solo decks, its other pairings) is borrowed
 * at `partnerPoolWeight`: partners split their decks across many pairings, so most pairs never reach minDecks alone.
 */
export function pickCorpusSources(commanderIds: readonly number[], keys: readonly CorpusKey[], settings: PoolSettings): CorpusSources {
  const ids = [...new Set(commanderIds)].sort((a, b) => a - b);
  const withDecks = ids.length > 0 && ids.length <= 2 ? keys.filter((k) => k.deckCount > 0 && involves(k, ids)) : [];
  const own = withDecks.find((k) => k.commander1 === ids[0] && k.commander2 === (ids[1] ?? null)) ?? null;
  const weight = clamp01(settings.partnerPoolWeight);

  const sources: CorpusSource[] = own ? [{ ...own, weight: 1, borrowed: false }] : [];
  if (!(own && own.deckCount >= settings.minDecks) && weight > 0) {
    for (const key of withDecks) if (key !== own) sources.push({ ...key, weight, borrowed: true });
  }
  const ownDeckCount = own?.deckCount ?? 0;
  const borrowed = sources.filter((s) => s.borrowed);
  const borrowedDeckCount = borrowed.reduce((sum, s) => sum + s.deckCount, 0);
  return {
    own,
    sources,
    ownDeckCount,
    borrowedDeckCount,
    effectiveDeckCount: ownDeckCount + borrowed.reduce((sum, s) => sum + s.weight * s.deckCount, 0),
  };
}

/**
 * Decks among the sources that could have run a card, at each source's weight: the key's colors allow the card, and the
 * deck was updated in or after the card's release month.
 */
export function sourceDecksSinceRelease(
  sources: readonly Pick<CorpusSource, 'identity' | 'deckMonths' | 'weight'>[],
  cardIdentity: number,
  releaseMonth: string | null,
): number {
  let total = 0;
  for (const s of sources) {
    if ((cardIdentity & ~s.identity) === 0) total += s.weight * decksSinceRelease(s.deckMonths, releaseMonth);
  }
  return total;
}

/** Confidence in a deck's play rates. Borrowed decks never earn 'full': they come from other pairings, not these commanders. */
export function sourcesConfidence(sources: CorpusSources, thresholds: CorpusThresholds): CorpusConfidence {
  const confidence = corpusConfidence(sources.effectiveDeckCount, thresholds);
  return confidence === 'full' && sources.borrowedDeckCount > 0 ? 'low' : confidence;
}

/**
 * The corpus score component for one card, blending commander and baseline scores by `commanderShare`, and the
 * share of the corpus weight it has earned: half on baseline play rates alone, all of it with enough commander decks.
 * Deck counts are the decks that could have run the card (updated since its release). When too few could have, anywhere,
 * the result is null: an unknown play rate, not a low one (usually a brand-new card).
 */
export function corpusComponent(
  {
    commanderRate,
    commanderDeckCount,
    baseline,
    baselineDeckCount,
    hasExternalPrior = false,
  }: {
    commanderRate: CommanderCardRate | null;
    commanderDeckCount: number;
    baseline: number;
    baselineDeckCount: number;
    /**
     * The commander's EDHREC page lists this card, and `commanderRate` was shrunk toward its rate. Such a card is one
     * somebody plays, so it is never "too new to judge".
     */
    hasExternalPrior?: boolean;
  },
  thresholds: CorpusThresholds,
  scoring: CorpusScoring,
): { value: number; weightScale: number } | null {
  // commanderDeckCount is the evidence: the commander's own decks, plus the prior's strength when it has a page.
  const share = commanderRate ? commanderShare(commanderDeckCount, thresholds) : 0;
  // A card the commander's EDHREC page lists is one somebody plays, so it is not "too new to judge" even when our own
  // corpus has nothing that could have run it.
  if (share === 0 && baselineDeckCount < thresholds.minDecks && !hasExternalPrior) return null;
  const fromCommander = commanderRate ? commanderCorpusScore(commanderRate, scoring) : 0;
  return {
    value: share * fromCommander + (1 - share) * baselineCorpusScore(baseline),
    weightScale: scoring.baselineWeight + (1 - scoring.baselineWeight) * share,
  };
}

/**
 * Play-rate score for cards too new to judge (`corpusComponent` returned null): the median of the other candidates'
 * scores. A new card then ranks like a typical option, so what it does and costs decide; being new neither buries it
 * nor promotes it.
 */
export function neutralCorpusValue(knownValues: readonly number[], { neutralValue }: Pick<CorpusScoring, 'neutralValue'>): number {
  if (knownValues.length === 0) return neutralValue;
  const sorted = [...knownValues].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? (sorted[mid] ?? 0) : ((sorted[mid - 1] ?? 0) + (sorted[mid] ?? 0)) / 2;
}

/**
 * Decks per bracket band, in `BRACKET_BANDS` order: [low, mid, high, cedh] (T114, T139). The counted three sum to the
 * decks behind the rate; `cedh` holds the tournament decks beside them (`countedBandTotal`).
 */
export type BracketBandCounts = [number, number, number, number];

/** Entries before the cedh group (T139): what rows written before it hold. */
const PRE_CEDH_BANDS = COUNTED_BANDS.length;

/** The decks the counted bands hold, without `cedh`: what a band's share is taken of. */
export const countedBandTotal = (bands: Readonly<BracketBandCounts>): number => bands[0] + bands[1] + bands[2];

/**
 * Band counts stored as jsonb, `{"low": n, "mid": n, "high": n, "cedh": n}`; null while unfilled (`{}`) or malformed.
 * A row written before the cedh group has no `cedh` and reads as none.
 */
export function parseBracketCounts(value: unknown): BracketBandCounts | null {
  if (typeof value !== 'object' || value === null) return null;
  const record = value as Readonly<Record<string, unknown>>;
  const bands = BRACKET_BANDS.map((band) => (band === 'cedh' && record[band] === undefined ? 0 : record[band]));
  return bands.every((n): n is number => typeof n === 'number') ? (bands as BracketBandCounts) : null;
}

/**
 * Band counts stored as an array, [low, mid, high, cedh]; null while unfilled or the wrong length. A three-entry array,
 * written before the cedh group, reads as no cEDH decks.
 */
export function bracketBandArray(value: readonly number[] | null | undefined): BracketBandCounts | null {
  if (!value) return null;
  if (value.length === BRACKET_BANDS.length) return [...value] as BracketBandCounts;
  return value.length === PRE_CEDH_BANDS ? ([...value, 0] as BracketBandCounts) : null;
}

/**
 * Band counts summed over a corpus's source keys at their weights, as deck counts are; null when there are no sources
 * or any source's counts are unfilled, so a part-filled total never reads as a lean one.
 */
export function sourcesBandCounts(
  sources: readonly Pick<CorpusSource, 'id' | 'weight'>[],
  bandsOf: (keyId: number) => BracketBandCounts | null,
): BracketBandCounts | null {
  if (sources.length === 0) return null;
  const total: BracketBandCounts = [0, 0, 0, 0];
  for (const source of sources) {
    const bands = bandsOf(source.id);
    if (!bands) return null;
    for (let b = 0; b < total.length; b++) total[b] = (total[b] ?? 0) + source.weight * (bands[b] ?? 0);
  }
  return total;
}

/** Band counts summed over parts (the colour identities' totals); null when there are none or any part is unfilled. */
export function sumBracketBands(parts: readonly (BracketBandCounts | null)[]): BracketBandCounts | null {
  return sourcesBandCounts(
    parts.map((_, id) => ({ id, weight: 1 })),
    (id) => parts[id] ?? null,
  );
}

/** Colour identities, as bitmasks of the five colours: an identity-indexed band list has this many entries. */
const IDENTITY_COUNT = 32;

/**
 * Decks per band of every colour identity that covers a card's: the decks that could run it. `byIdentity` is indexed by
 * identity bitmask (`corpus_identity_stats`); an unfilled identity adds nothing.
 */
export function coveringBandCounts(byIdentity: readonly (BracketBandCounts | null)[], cardIdentity: number): BracketBandCounts {
  const total: BracketBandCounts = [0, 0, 0, 0];
  for (let identity = 0; identity < IDENTITY_COUNT; identity++) {
    const bands = byIdentity[identity];
    if (!bands || (cardIdentity & ~identity) !== 0) continue;
    for (let b = 0; b < total.length; b++) total[b] = (total[b] ?? 0) + (bands[b] ?? 0);
  }
  return total;
}

/** What the asked group's rates are read from: a card's band counts and the decks behind them. */
export interface BandMatchInput {
  /** The commanders' decks running the card per band, at their weights; null when unknown (a derived pair). */
  bandDecksWith: BracketBandCounts | null;
  /** The commanders' decks per band, at their weights. */
  bandDeckCounts: BracketBandCounts | null;
  /** Corpus decks running the card per band. */
  globalBandDecksWith: BracketBandCounts | null;
  /** Corpus decks per band whose colours cover the card's (`coveringBandCounts`). */
  coveringBandDecks?: BracketBandCounts | null;
}

/** A card's play rates in the group a request reads (`bandMatchedRates`). */
export interface BandMatchedRates {
  /** The commanders' rate in the group, shrunk toward `group`; null when their band counts are unknown. */
  commander: number | null;
  /** The group's rate over the corpus decks that could run the card. */
  group: number;
}

/**
 * A card's rates in the group a request for `bracket` reads (`askedBandOf`: bracket 5 reads `cedh`, T139): the group's
 * rate over the decks whose colours allow the card, and the commanders' decks of the group shrunk toward it by
 * `priorDecks`, (x + k·g) / (n + k). Commanders with no decks in the group read the group's rate: at bracket 5 a
 * commander without tournament decks reads the cEDH rate of the card's colours.
 *
 * Counts are taken whole, not from each card's release month on, as the bracket tilt and lift take them: a card's age
 * is its own feature. Null when the group's counts are unknown or empty (rows written before the cedh group, a corpus
 * without tournament decks): the card then keeps its rates as served.
 */
export function bandMatchedRates(counts: BandMatchInput, bracket: number, priorDecks: number): BandMatchedRates | null {
  const band = BRACKET_BANDS.indexOf(askedBandOf(bracket));
  const covering = counts.coveringBandDecks?.[band] ?? 0;
  if (!counts.globalBandDecksWith || covering <= 0) return null;
  // A card off its decks' colours (a data slip) can't lift the group's rate past every deck.
  const group = Math.min(1, (counts.globalBandDecksWith[band] ?? 0) / covering);
  const { bandDecksWith, bandDeckCounts } = counts;
  const commander =
    bandDecksWith && bandDeckCounts ? shrunkInclusion(bandDecksWith[band] ?? 0, bandDeckCounts[band] ?? 0, group, priorDecks) : null;
  return { commander, group };
}
