/**
 * Commander discovery: which of the commanders a player owns does their collection suit?
 *
 * A commander's signature is the cards its decks play more than other decks that could play them
 * (`commander_card_stats.synergy` above 0), each weighted by how much more. A collection suits a commander when it holds
 * more of that signature than a collection like it would hold by chance. "By chance" is read from the collection itself:
 * the share it owns of all cards about as widely played, in the commander's colours. So a big collection, or one full of
 * staples or of one colour, doesn't suit every commander.
 *
 * The score is internal: it orders commanders and helps say when one stands out. It is never shown.
 */

import { COMMANDER_DECK_SIZE } from '../formats/commander/validate';

/** Per band of play rate over all decks, one number: the bands `serving_collection_commanders` counts in. */
export type ByBand = readonly number[];

/** One owned commander (or pair) with enough decks, as the database sums it. Nonland cards only, commanders left out. */
export interface CollectionFit {
  keyId: number;
  commanders: readonly number[];
  identity: number;
  deckCount: number;
  /** Signature weight per band: of every card, of the owned ones, and the sum of squares of every card's. */
  signature: ByBand;
  ownedSignature: ByBand;
  signatureSquares: ByBand;
  /** Plays over the commander's decks, of every card and of the owned ones. Over `deckCount`, cards in an average deck. */
  plays: number;
  ownedPlays: number;
}

/** Nonland cards of one exact colour identity in one band: how many exist and how many the collection holds. */
export interface OwnedPool {
  identity: number;
  band: number;
  cards: number;
  owned: number;
}

/**
 * When a match stands out (`app_config.scoring.discover`): when it beats 90% of commanders, owned or not, set against real
 * collections, on both counts. `cli eval:discover` derives both numbers. The score says a match isn't luck and the share
 * that it isn't tiny: a few cards of a narrow theme can beat chance by far and still be 3 of a deck's 64.
 */
export interface DiscoverSettings {
  /** The least score. */
  floor: number;
  /** The least share of the commander's average deck the player owns, 0 to 1. */
  minShare: number;
}

export interface RankedFit {
  fit: CollectionFit;
  score: number;
  /** At or over both of `DiscoverSettings`. They mark, they never remove or reorder. */
  standsOut: boolean;
}

const sum = (values: ByBand) => values.reduce((a, b) => a + b, 0);

/** The share of each band's cards the collection owns, among the cards a commander of `identity` may play. */
export function chanceOfOwning(pool: readonly OwnedPool[], identity: number, bands: number): number[] {
  const cards = new Array<number>(bands).fill(0);
  const owned = new Array<number>(bands).fill(0);
  for (const row of pool) {
    if ((row.identity & ~identity) !== 0) continue;
    cards[row.band] = (cards[row.band] ?? 0) + row.cards;
    owned[row.band] = (owned[row.band] ?? 0) + row.owned;
  }
  return cards.map((n, band) => (n === 0 ? 0 : (owned[band] ?? 0) / n));
}

/**
 * How far the owned signature stands above chance, in standard deviations of that chance (each card owned or not on its
 * own). 0 when chance leaves nothing to tell apart: no signature, or a collection holding none or all of it.
 */
export function fitScore(fit: CollectionFit, chance: ByBand): number {
  let expected = 0;
  let variance = 0;
  fit.signature.forEach((weight, band) => {
    const p = chance[band] ?? 0;
    expected += weight * p;
    variance += (fit.signatureSquares[band] ?? 0) * p * (1 - p);
  });
  return variance > 0 ? (sum(fit.ownedSignature) - expected) / Math.sqrt(variance) : 0;
}

/**
 * The owned commanders, best match first, those that stand out marked. None is left out: any of them can be built. Ties
 * go to the commander with more decks, then the lower key.
 */
export function rankCommanderFits(fits: readonly CollectionFit[], pool: readonly OwnedPool[], settings: DiscoverSettings): RankedFit[] {
  const chances = new Map<number, number[]>();
  const chanceFor = (fit: CollectionFit) => {
    const known = chances.get(fit.identity);
    if (known) return known;
    const chance = chanceOfOwning(pool, fit.identity, fit.signature.length);
    chances.set(fit.identity, chance);
    return chance;
  };
  return fits
    .map((fit) => {
      const score = fitScore(fit, chanceFor(fit));
      return { fit, score, standsOut: score >= settings.floor && ownedShare(fit) >= settings.minShare };
    })
    .sort((a, b) => b.score - a.score || b.fit.deckCount - a.fit.deckCount || a.fit.keyId - b.fit.keyId);
}

/**
 * The first of each commander card's appearances, whichever side of a pair it is on, so one popular partner can't fill a
 * list with its pairings.
 */
export function onePerCommander<T>(ordered: readonly T[], commandersOf: (item: T) => readonly number[]): T[] {
  const shown = new Set<number>();
  return ordered.filter((item) => {
    const commanders = commandersOf(item);
    if (commanders.some((id) => shown.has(id))) return false;
    for (const id of commanders) shown.add(id);
    return true;
  });
}

/** New commanders a page lists: two screens of six. Past a dozen the list is a catalog, not a suggestion. */
export const DISCOVER_MATCHES = 12;

/**
 * One list as a page shows it, from `rankCommanderFits`' order: each commander card once, the best `limit`, and those
 * that stand out first, each part in score order. The score alone decides who is listed. Give it one group's commanders:
 * a deck the player has already built must not take a new pairing's place.
 */
export function listMatches(ranked: readonly RankedFit[], limit: number): RankedFit[] {
  const listed = onePerCommander(ranked, (r) => r.fit.commanders).slice(0, limit);
  return [...listed.filter((r) => r.standsOut), ...listed.filter((r) => !r.standsOut)];
}

/** Commanders the player already has decks for that a page lists: a short group after the new ones. */
export const DISCOVER_BUILT_MATCHES = 6;

/** One commander, or a pair whichever way round, as a comparable value. */
export const commandersKey = (ids: readonly number[]): string => [...ids].sort((a, b) => a - b).join('+');

/**
 * The commanders a page shows: the best new ones, then the best of those the player has decks for (`built`, as
 * `commandersKey`s). Split before each list drops repeated commander cards, so a pair the player has built never takes the
 * place of a new pairing with the same commander.
 */
export function pickMatches(ranked: readonly RankedFit[], built: ReadonlySet<string>): { fresh: RankedFit[]; built: RankedFit[] } {
  const isBuilt = (r: RankedFit) => built.has(commandersKey(r.fit.commanders));
  return {
    fresh: listMatches(
      ranked.filter((r) => !isBuilt(r)),
      DISCOVER_MATCHES,
    ),
    built: listMatches(ranked.filter(isBuilt), DISCOVER_BUILT_MATCHES),
  };
}

/** The share of the nonland cards in the commander's average deck that the player owns, 0 to 1. */
export const ownedShare = (fit: Pick<CollectionFit, 'plays' | 'ownedPlays'>): number => (fit.plays > 0 ? fit.ownedPlays / fit.plays : 0);

/** Nonland cards in an average deck of the commander's, and how many of them the player owns, in whole cards. */
export function averageDeckOwned(fit: Pick<CollectionFit, 'plays' | 'ownedPlays' | 'deckCount'>): { owned: number; cards: number } {
  if (fit.deckCount <= 0) return { owned: 0, cards: 0 };
  return { owned: Math.round(fit.ownedPlays / fit.deckCount), cards: Math.round(fit.plays / fit.deckCount) };
}

/**
 * How much of a whole deck the collection holds, 0 to 100: the nonland cards of the average deck the player owns, with
 * every other slot (the lands) taken as filled. 26 of 62 nonland cards is 64%.
 */
export const collectionMatchPercent = ({ owned, cards }: { owned: number; cards: number }): number => COMMANDER_DECK_SIZE - cards + owned;

/**
 * The cards a collection can fill, with rules-identical twins standing in for each other: every owned card, and for each
 * spare copy of a twinned card one twin the player doesn't own. A copy never counts for two cards. Ascending ids.
 */
export function cardsCovered(owned: ReadonlyMap<number, number>, twinGroups: ReadonlyMap<number, number>): number[] {
  const covered = new Set<number>();
  const members = new Map<number, number[]>();
  for (const [id, group] of twinGroups) members.set(group, [...(members.get(group) ?? []), id]);
  const spare = new Map<number, number>();
  for (const [id, copies] of owned) {
    if (copies <= 0) continue;
    covered.add(id);
    const group = twinGroups.get(id);
    if (group !== undefined) spare.set(group, (spare.get(group) ?? 0) + copies - 1);
  }
  for (const [group, copies] of spare) {
    const missing = (members.get(group) ?? []).filter((id) => !covered.has(id)).sort((a, b) => a - b);
    for (const id of missing.slice(0, copies)) covered.add(id);
  }
  return [...covered].sort((a, b) => a - b);
}
