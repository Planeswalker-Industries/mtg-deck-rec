import type { ReservedSql } from './db';
import type { Bracket } from '@mtg/core/contract';
import type { BracketData } from './bracket-data';
import {
  countedCardIds,
  decksSinceRelease,
  EXCLUSIONS,
  hasAppPlaced,
  IDENTITIES,
  resolveDeck,
  shrunkInclusion,
  TOPDECK_BRACKET,
  TOPDECK_SOURCE,
  uncountedSources,
  type CatalogCard,
  type CorpusConfig,
  type CorpusDeck,
  type Exclusion,
} from './corpus';
import { bandOf, BRACKET_BANDS, COUNTED_BANDS, deckBracket, type BracketBand } from '@mtg/core/commander';
import { curveBucket, type BracketBandCounts, type KeyGroupStats } from '@mtg/core/scoring';
import { copyRows } from './serving';

/**
 * Per-commander stats from collated decks: commander_keys, commander_stats and commander_card_stats. Shared by the full
 * rebuild (`aggregate:corpus`) and the precompute worker's per-commander pass (T055), so a commander's stats are the
 * same whichever wrote them.
 */

/** Decks per bracket band, in `BRACKET_BANDS` order: [low, mid, high, cedh]. */
export type BandCounts = BracketBandCounts;
/** Decks per counted band, in `COUNTED_BANDS` order: [low, mid, high]. They sum to decks_with. */
export type CountedBandCounts = [number, number, number];

/** Where the cedh count sits in `BandCounts`. */
export const CEDH_INDEX = BRACKET_BANDS.indexOf('cedh');

/**
 * A card's counted band counts packed into one number, so a key's card map holds a number per card as before (5M
 * entries in a full rebuild): count in band i × BAND_PACK_BASE^i. Three 17-bit fields fill 51 bits, inside a double's
 * 53 exact ones, so the cedh count can't join them: it is kept per card in `KeyAggregate.cedhCards`.
 */
const BAND_PACK_BASE = 2 ** 17;
/** What one deck adds to a card's packed counts, per counted band. */
const BAND_UNITS = COUNTED_BANDS.map((_, i) => BAND_PACK_BASE ** i);

/** A card's packed band counts (`KeyAggregate.cards`) as [low, mid, high]. */
export function unpackBands(packed: number): CountedBandCounts {
  const low = packed % BAND_PACK_BASE;
  const rest = (packed - low) / BAND_PACK_BASE;
  const mid = rest % BAND_PACK_BASE;
  return [low, mid, (rest - mid) / BAND_PACK_BASE];
}

const sumBands = (bands: Readonly<CountedBandCounts | BandCounts>) => bands[0] + bands[1] + bands[2];

/** A card's band counts in a key: the packed counted bands, then its cEDH decks. */
export const cardBands = (a: Pick<KeyAggregate, 'cedhCards'>, cardId: number, packed: number): BandCounts => [
  ...unpackBands(packed),
  a.cedhCards.get(cardId) ?? 0,
];

/** No decks in any band. */
export const noBands = (): BandCounts => [0, 0, 0, 0];

/** Adds `bands` into `total`, in place. */
export function addBands(total: BandCounts, bands: Readonly<BandCounts>): void {
  for (let b = 0; b < total.length; b++) total[b] = (total[b] ?? 0) + (bands[b] ?? 0);
}

/** Band counts as commander_stats.bracket_counts and corpus_identity_stats.bracket_counts hold them; {} when unknown. */
export const bracketCountsJson = (bands: readonly number[] | null): string =>
  JSON.stringify(bands ? Object.fromEntries(BRACKET_BANDS.map((band, i) => [band, bands[i] ?? 0])) : {});

/**
 * A set of decks' shape: roles, curve, types and lands, summed over its profiled decks. A player's deck holding a card
 * the app placed counts in `decks` but not in the shape (T135): Build's choices never set Deck stats' targets.
 */
export interface BandShape {
  decks: number;
  /** The decks the shape sums over: `decks` less those holding a card the app placed. Its averages divide by this. */
  profiled: number;
  /** Role tag id → cards in that role, summed over the profiled decks. */
  roleCounts: Record<string, number>;
  /** Curve bucket ('0' to '7') → nonland cards there, summed over the decks (T062). */
  curveCounts: Record<string, number>;
  /** Counted card type ('creature', ...) → nonland cards of that type, summed over the decks (T071). */
  typeCounts: Record<string, number>;
  /** Lands and basic lands, summed over the decks (T062). */
  lands: number;
  basicLands: number;
}

/** A shape before its first deck. */
const emptyShape = (): BandShape => ({
  decks: 0,
  profiled: 0,
  roleCounts: {},
  curveCounts: {},
  typeCounts: {},
  lands: 0,
  basicLands: 0,
});

/** The key's counted decks' shape (its own fields), and each bracket group's beside it. */
export interface KeyAggregate extends BandShape {
  commanders: CatalogCard[];
  identity: number;
  /** Decks per source ('archidekt', 'user', ...). */
  sources: Record<string, number>;
  /** Decks by last-updated month ('YYYY-MM'). */
  months: Record<string, number>;
  /**
   * Each bracket group's shape, in `BRACKET_BANDS` order (T143): the counted decks of low, mid and high as `bands`
   * counts them, then the key's TopDeck decks in cedh, counted or not.
   */
  bandShapes: BandShape[];
  /**
   * Decks per bracket band: the counted decks in their band of our estimate (a counted TopDeck deck is high by source),
   * and the key's TopDeck decks in cedh, counted or not (T139).
   */
  bands: BandCounts;
  /**
   * card id → counted decks running it, packed per counted band (`unpackBands`). A card counts only in decks updated in
   * or after its first-printing month, so a preview some decks ran early can't read past 100% of the decks it could
   * have been in, and never in a player's deck where the app placed it (`countedCardIds`).
   */
  cards: Map<number, number>;
  /** card id → the key's TopDeck decks running it, from its first-printing month on as `cards`; empty without any. */
  cedhCards: Map<number, number>;
}

export interface DeckTally {
  /** Commander key ('id' or 'id:id') → its decks' counts. */
  keys: Map<string, KeyAggregate>;
  excluded: Record<Exclusion, number>;
  decksRead: number;
  eligibleDecks: number;
}

const bump = (record: Record<string, number>, key: string) => {
  record[key] = (record[key] ?? 0) + 1;
};

/**
 * Counts collated decks per commander key. A deck the corpus rule now refuses is skipped and counted by reason, and a
 * deck posted on two sites counts once: the same content hash from a second source is skipped. Identical decks on one
 * site are different players' decks (an unchanged precon, say), and each counts. Every counted deck gets our bracket
 * estimate (`deckBracket`, from `brackets`), or bracket 5 for a TopDeck deck, and counts in that band.
 *
 * `decks` holds every source. A deck from a source the config doesn't count (`uncountedSources`: TopDeck's, until T116)
 * counts nowhere but its key's cedh group; every TopDeck deck counts there, counted or not (T139). A key only TopDeck
 * decks hold gets no stats: its cEDH decks (a few dozen) count nowhere, so the per-commander rows, the nightly baseline
 * summed from them and this full count agree.
 */
export async function tallyDecks(
  decks: AsyncIterable<CorpusDeck>,
  catalog: ReadonlyMap<number, CatalogCard>,
  config: CorpusConfig,
  rolesByCard: ReadonlyMap<number, readonly string[]>,
  brackets: BracketData,
  onDeck?: (decksRead: number) => Promise<void>,
): Promise<DeckTally> {
  const isGameChanger = (id: number) => catalog.get(id)?.gameChanger === true;
  const uncounted = new Set(uncountedSources(config));
  const keys = new Map<string, KeyAggregate>();
  const excluded = Object.fromEntries(EXCLUSIONS.map((e) => [e, 0])) as Record<Exclusion, number>;
  const sourceByContent = new Map<string, string>();
  let decksRead = 0;
  let eligibleDecks = 0;

  for await (const deck of decks) {
    decksRead++;
    if (onDeck) await onDeck(decksRead);
    const counted = !uncounted.has(deck.source);
    const resolved = resolveDeck(deck, catalog, config);
    if (!resolved.ok) {
      if (counted) excluded[resolved.reason]++;
      continue;
    }
    const { key, commanders, identity, month, cardIds } = resolved.deck;
    const appPlacedIds = deck.appPlacedIds ?? null;
    let aggregate = keys.get(key);
    if (!aggregate) keys.set(key, (aggregate = emptyAggregate(commanders, identity)));
    if (deck.source === TOPDECK_SOURCE) countCedhDeck(aggregate, { month, cardIds, basicLands: deck.basicLands }, catalog, rolesByCard);
    if (!counted) continue;

    const firstSource = sourceByContent.get(deck.contentHash);
    if (firstSource === undefined) sourceByContent.set(deck.contentHash, deck.source);
    else if (firstSource !== deck.source) {
      excluded.duplicate_across_sources++;
      continue;
    }
    const bracket = deckBracketOf(deck.source, cardIds, deck.commanderIds, brackets, isGameChanger);
    countDeck(
      aggregate,
      key,
      { month, cardIds, appPlacedIds, basicLands: deck.basicLands, source: deck.source },
      bracket,
      catalog,
      rolesByCard,
    );
    eligibleDecks++;
  }
  // A key with cEDH decks alone has none counted: it gets no stats.
  for (const [key, a] of keys) if (a.decks === 0) keys.delete(key);
  return { keys, excluded, decksRead, eligibleDecks };
}

/** A key's counts before its first deck. */
export function emptyAggregate(commanders: CatalogCard[], identity: number): KeyAggregate {
  return {
    ...emptyShape(),
    commanders,
    identity,
    sources: {},
    months: {},
    bandShapes: BRACKET_BANDS.map(emptyShape),
    bands: noBands(),
    cards: new Map(),
    cedhCards: new Map(),
  };
}

/** Our bracket for a counted deck: bracket 5 for a TopDeck deck (tournament play), else our estimate from its cards. */
export function deckBracketOf(
  source: string,
  cardIds: Iterable<number>,
  commanderIds: readonly number[],
  brackets: BracketData,
  isGameChanger: (cardId: number) => boolean,
): Bracket {
  return source === TOPDECK_SOURCE
    ? TOPDECK_BRACKET
    : deckBracket([...cardIds], commanderIds, brackets.combosByCard, isGameChanger, brackets.cards, brackets.rules);
}

/**
 * Adds one deck to its key's counts, in its bracket's band, and to that band's shape. A card counts only when the deck
 * was updated in or after the card's first-printing month, and never where the app placed it; a deck holding a card the
 * app placed counts as a deck but adds nothing to the shapes (T135). The bracket comes from the whole deck. The tally
 * and the evaluation both count through here, so they agree.
 */
export function countDeck(
  aggregate: KeyAggregate,
  key: string,
  deck: {
    source: string;
    month: string;
    cardIds: Iterable<number>;
    appPlacedIds?: readonly number[] | null;
    basicLands: number;
  },
  bracket: Bracket,
  catalog: ReadonlyMap<number, CatalogCard>,
  rolesByCard: ReadonlyMap<number, readonly string[]>,
): void {
  // A key's band count must fit its packed field; no commander comes near 131,072 decks.
  if (aggregate.decks + 1 >= BAND_PACK_BASE) throw new Error(`commander key ${key} has more decks than the band packing holds`);
  const band = COUNTED_BANDS.indexOf(bandOf(bracket));
  const unit = BAND_UNITS[band] ?? 0;
  const bandShape = aggregate.bandShapes[band] as BandShape;
  aggregate.bands[band as 0 | 1 | 2]++;
  aggregate.decks++;
  bandShape.decks++;
  bump(aggregate.sources, deck.source);
  bump(aggregate.months, deck.month);
  for (const id of countedCardIds(deck)) {
    const releaseMonth = catalog.get(id)?.releaseMonth ?? null;
    if (releaseMonth === null || deck.month >= releaseMonth) aggregate.cards.set(id, (aggregate.cards.get(id) ?? 0) + unit);
  }
  if (hasAppPlaced(deck)) return;
  addToShape(aggregate, deck, catalog, rolesByCard);
  addToShape(bandShape, deck, catalog, rolesByCard);
}

/** Adds one deck's roles, curve, types and lands to a shape. */
function addToShape(
  shape: BandShape,
  deck: { cardIds: Iterable<number>; basicLands: number },
  catalog: ReadonlyMap<number, CatalogCard>,
  rolesByCard: ReadonlyMap<number, readonly string[]>,
): void {
  shape.profiled++;
  for (const id of deck.cardIds) {
    for (const role of rolesByCard.get(id) ?? []) bump(shape.roleCounts, role);
    tallyShape(shape, catalog.get(id));
  }
  shape.lands += deck.basicLands;
  shape.basicLands += deck.basicLands;
}

/**
 * Adds one TopDeck deck to its key's cedh group (T139): the key's cEDH decks, the group's shape (T143) and, from each
 * card's first-printing month on as `countDeck` counts, the cards it runs. Nothing else of the key moves.
 */
export function countCedhDeck(
  aggregate: KeyAggregate,
  deck: { month: string; cardIds: Iterable<number>; basicLands: number },
  catalog: ReadonlyMap<number, CatalogCard>,
  rolesByCard: ReadonlyMap<number, readonly string[]>,
): void {
  aggregate.bands[CEDH_INDEX as 3]++;
  (aggregate.bandShapes[CEDH_INDEX] as BandShape).decks++;
  for (const id of deck.cardIds) {
    const releaseMonth = catalog.get(id)?.releaseMonth ?? null;
    if (releaseMonth === null || deck.month >= releaseMonth) aggregate.cedhCards.set(id, (aggregate.cedhCards.get(id) ?? 0) + 1);
  }
  addToShape(aggregate.bandShapes[CEDH_INDEX] as BandShape, deck, catalog, rolesByCard);
}

/** Decks running a card, from its packed band counts. */
export const decksWithOf = (packed: number): number => sumBands(unpackBands(packed));

/** One card's place in a deck's shape: a land, or a nonland card at its mana value and of its counted type. */
export function tallyShape(
  aggregate: Pick<KeyAggregate, 'curveCounts' | 'typeCounts' | 'lands'>,
  card: Pick<CatalogCard, 'manaValue' | 'isLand' | 'statType'> | undefined,
): void {
  if (!card) return;
  if (card.isLand) {
    aggregate.lands++;
    return;
  }
  bump(aggregate.curveCounts, curveBucket(card.manaValue));
  if (card.statType) bump(aggregate.typeCounts, card.statType);
}

/** Per-deck averages, to two places. */
const perDeck = (total: number, decks: number) => Math.round((total / Math.max(decks, 1)) * 100) / 100;

/** Decks per month for each colour identity, from the keys' own months. */
export function identityMonths(keys: ReadonlyMap<string, Pick<KeyAggregate, 'identity' | 'months'>>): Record<string, number>[] {
  const months = Array.from({ length: IDENTITIES }, (): Record<string, number> => ({}));
  for (const a of keys.values()) {
    const target = months[a.identity];
    if (!target) continue;
    for (const [month, n] of Object.entries(a.months)) target[month] = (target[month] ?? 0) + n;
  }
  return months;
}

/** Decks per bracket band for each colour identity, from the keys' own bands. */
export function identityBands(keys: ReadonlyMap<string, Pick<KeyAggregate, 'identity' | 'bands'>>): (BandCounts | null)[] {
  const bands = Array.from({ length: IDENTITIES }, noBands);
  for (const a of keys.values()) {
    const target = bands[a.identity];
    if (target) addBands(target, a.bands);
  }
  return bands;
}

/**
 * Each card's decks and band counts over every key. A card's cEDH decks are summed over the keys whose counted decks
 * run it, as the nightly baseline sums the key rows.
 */
export function globalCardCounts(keys: ReadonlyMap<string, KeyAggregate>): {
  decksWith: Map<number, number>;
  bandsWith: Map<number, BandCounts>;
} {
  const bandsWith = new Map<number, BandCounts>();
  for (const a of keys.values()) {
    for (const [cardId, packed] of a.cards) {
      const bands = cardBands(a, cardId, packed);
      const sum = bandsWith.get(cardId);
      if (sum) addBands(sum, bands);
      else bandsWith.set(cardId, bands);
    }
  }
  return { decksWith: new Map([...bandsWith].map(([id, bands]) => [id, sumBands(bands)])), bandsWith };
}

export interface KeyStatRow {
  key: string;
  commander_1: number;
  commander_2: number | null;
  color_identity: number;
  slug: string;
  deck_count: number;
  source_counts: string;
  deck_months: string;
  role_profile: string;
  curve_profile: string;
  type_profile: string;
  /** Null when no deck of the key is profiled (every one holds a card the app placed, T135): unknown, not 0. */
  land_count: number | null;
  basic_land_count: number | null;
  bracket_counts: string;
}

export interface CardStatRow {
  key: string;
  card_id: number;
  decks_with: number;
  eligible_decks: number;
  inclusion_shrunk: number;
  synergy: number;
  band_low: number;
  band_mid: number;
  band_high: number;
  /** The key's TopDeck decks running the card (T139). */
  band_cedh: number;
}

/**
 * A shape's per-deck averages, to two places: what commander_stats and commander_band_stats hold, parsed. With no deck
 * profiled the profiles are empty and the land counts null: unknown, never a target of 0 (T135).
 */
function shapeAverages(shape: BandShape): Omit<KeyGroupStats, 'band' | 'deckCount'> {
  const average = (counts: Record<string, number>) =>
    Object.fromEntries(Object.entries(counts).map(([entry, cards]) => [entry, perDeck(cards, shape.profiled)]));
  return {
    roleProfile: average(shape.roleCounts),
    curveProfile: average(Object.fromEntries(Object.entries(shape.curveCounts).sort(([x], [y]) => Number(x) - Number(y)))),
    typeProfile: average(shape.typeCounts),
    landCount: shape.profiled > 0 ? perDeck(shape.lands, shape.profiled) : null,
    basicLandCount: shape.profiled > 0 ? perDeck(shape.basicLands, shape.profiled) : null,
  };
}

/** A shape's per-deck profiles, as commander_stats and commander_band_stats hold them. */
function shapeProfiles(
  shape: BandShape,
): Pick<KeyStatRow, 'role_profile' | 'curve_profile' | 'type_profile' | 'land_count' | 'basic_land_count'> {
  const a = shapeAverages(shape);
  return {
    role_profile: JSON.stringify(a.roleProfile),
    curve_profile: JSON.stringify(a.curveProfile),
    type_profile: JSON.stringify(a.typeProfile),
    land_count: a.landCount,
    basic_land_count: a.basicLandCount,
  };
}

/**
 * A key's bracket groups that hold profiled decks, as the app parses their commander_band_stats rows (T143): the evaluation's
 * groups come from the same rounded averages the app reads.
 */
export function keyGroupStats(a: Pick<KeyAggregate, 'bandShapes'>): KeyGroupStats[] {
  return BRACKET_BANDS.flatMap((band, i) => {
    const shape = a.bandShapes[i];
    return shape && shape.profiled > 0 ? [{ band, deckCount: shape.decks, ...shapeAverages(shape) }] : [];
  });
}

export function keyStatRows(keys: ReadonlyMap<string, KeyAggregate>): KeyStatRow[] {
  return [...keys].map(([key, a]) => ({
    key,
    commander_1: a.commanders[0]?.id ?? 0,
    commander_2: a.commanders[1]?.id ?? null,
    color_identity: a.identity,
    slug: a.commanders.map((c) => c.slug).join('--'),
    deck_count: a.decks,
    source_counts: JSON.stringify(a.sources),
    deck_months: JSON.stringify(a.months),
    ...shapeProfiles(a),
    bracket_counts: bracketCountsJson(a.bands),
  }));
}

/** One bracket group's shape for a key (T143): a commander_band_stats row. */
export interface BandStatRow {
  key: string;
  band: BracketBand;
  deck_count: number;
  role_profile: string;
  curve_profile: string;
  type_profile: string;
  land_count: number;
  basic_land_count: number;
}

/**
 * Each key's bracket groups that hold profiled decks, profiled per deck as `keyStatRows` profiles the key. A group whose
 * every deck holds a card the app placed has no shape: no row, so its targets read the key's (T135).
 */
export function bandStatRows(keys: ReadonlyMap<string, KeyAggregate>): BandStatRow[] {
  return [...keys].flatMap(([key, a]) =>
    BRACKET_BANDS.flatMap((band, i) => {
      const shape = a.bandShapes[i];
      if (!shape || shape.profiled === 0) return [];
      const profiles = shapeProfiles(shape);
      return [
        {
          key,
          band,
          deck_count: shape.decks,
          ...profiles,
          land_count: profiles.land_count ?? 0,
          basic_land_count: profiles.basic_land_count ?? 0,
        },
      ];
    }),
  );
}

/** Each key's cards: decks running them, decks updated since their release, inclusion shrunk toward the baseline p0. */
export function cardStatRows(
  keys: ReadonlyMap<string, KeyAggregate>,
  catalog: ReadonlyMap<number, CatalogCard>,
  baseline: ReadonlyMap<number, number>,
  shrinkAlpha: number,
): CardStatRow[] {
  return [...keys].flatMap(([key, a]) => {
    const sinceRelease = new Map<string | null, number>();
    return [...a.cards].map(([card_id, packed]) => {
      const [band_low, band_mid, band_high, band_cedh] = cardBands(a, card_id, packed);
      const decks_with = band_low + band_mid + band_high;
      const releaseMonth = catalog.get(card_id)?.releaseMonth ?? null;
      let since = sinceRelease.get(releaseMonth);
      if (since === undefined) {
        since = decksSinceRelease(a.months, releaseMonth);
        sinceRelease.set(releaseMonth, since);
      }
      // The tally counts a card only from its release month, so decks_with never passes `since`; the max stays as a
      // guard for a card whose release month the catalog moved between the tally and here.
      const eligible_decks = Math.max(since, decks_with);
      const p0 = baseline.get(card_id) ?? 0;
      const inclusion_shrunk = shrunkInclusion(decks_with, eligible_decks, p0, shrinkAlpha);
      return {
        key,
        card_id,
        decks_with,
        eligible_decks,
        inclusion_shrunk,
        synergy: inclusion_shrunk - p0,
        band_low,
        band_mid,
        band_high,
        band_cedh,
      };
    });
  });
}

export interface GlobalStatRow {
  card_id: number;
  decks_with: number;
  eligible_decks: number;
  rate: number;
  /** [low, mid, high, cedh], or null when unknown (the evaluation, or a stat row the precompute hasn't filled). */
  band_decks_with: BandCounts | null;
}

/**
 * Each card's baseline: the decks running it over the decks its colours allow that were updated since its release.
 * `decksWith` is per card over every counted deck; `monthsByIdentity` is decks per month for each colour identity;
 * `bandsWith`, the same decks per bracket band.
 */
export function globalStatRows(
  decksWith: ReadonlyMap<number, number>,
  monthsByIdentity: readonly Record<string, number>[],
  catalog: ReadonlyMap<number, CatalogCard>,
  bandsWith?: ReadonlyMap<number, BandCounts | null>,
): GlobalStatRow[] {
  const eligibleMemo = new Map<string, number>();
  const baselineDecksFor = (cardIdentity: number, releaseMonth: string | null) => {
    const memoKey = `${cardIdentity}:${releaseMonth ?? ''}`;
    let n = eligibleMemo.get(memoKey);
    if (n === undefined) {
      n = monthsByIdentity.reduce(
        (sum, months, deckIdentity) => ((cardIdentity & ~deckIdentity) === 0 ? sum + decksSinceRelease(months, releaseMonth) : sum),
        0,
      );
      eligibleMemo.set(memoKey, n);
    }
    return n;
  };
  return [...decksWith].map(([card_id, decks_with]) => {
    const card = catalog.get(card_id);
    // decks_with counts only decks since the card's release (see `tallyDecks`); the max guards older stat rows.
    const eligible_decks = Math.max(baselineDecksFor(card?.colorIdentity ?? 0, card?.releaseMonth ?? null), decks_with);
    return {
      card_id,
      decks_with,
      eligible_decks,
      rate: decks_with / Math.max(eligible_decks, 1),
      band_decks_with: bandsWith?.get(card_id) ?? null,
    };
  });
}

/**
 * Writes card_global_stats and corpus_identity_stats where they changed, and drops baselines of cards no deck runs any
 * more. Call inside a transaction.
 */
export async function mergeBaseline(
  db: ReservedSql,
  globalRows: readonly GlobalStatRow[],
  monthsByIdentity: readonly Record<string, number>[],
  bandsByIdentity: readonly (BandCounts | null)[],
): Promise<void> {
  await db`
    create temp table if not exists stg_global (
      card_id integer primary key, decks_with integer not null, eligible_decks integer not null, rate real not null,
      band_low integer, band_mid integer, band_high integer, band_cedh integer
    )
  `;
  await db`create temp table if not exists stg_identity (color_identity smallint primary key, deck_months text not null, bracket_counts text not null)`;
  await db`truncate stg_global, stg_identity`;
  await copyRows(
    db,
    'stg_global',
    ['card_id', 'decks_with', 'eligible_decks', 'rate', 'band_low', 'band_mid', 'band_high', 'band_cedh'],
    globalRows.map((r) => [r.card_id, r.decks_with, r.eligible_decks, r.rate, ...(r.band_decks_with ?? BRACKET_BANDS.map(() => null))]),
  );
  await copyRows(
    db,
    'stg_identity',
    ['color_identity', 'deck_months', 'bracket_counts'],
    monthsByIdentity.map((months, identity) => [identity, JSON.stringify(months), bracketCountsJson(bandsByIdentity[identity] ?? null)]),
  );
  await db`
    delete from public.card_global_stats g
    where not exists (select 1 from stg_global s where s.card_id = g.card_id)
  `;
  await db`
    insert into public.card_global_stats as g (card_id, decks_with, eligible_decks, rate, band_decks_with)
    select card_id, decks_with, eligible_decks, least(rate, 1),
           case when band_low is not null then array[band_low, band_mid, band_high, band_cedh] end
    from stg_global
    on conflict (card_id) do update set
      decks_with = excluded.decks_with,
      eligible_decks = excluded.eligible_decks,
      rate = excluded.rate,
      band_decks_with = excluded.band_decks_with,
      computed_at = now()
    where (g.decks_with, g.eligible_decks, g.band_decks_with)
      is distinct from (excluded.decks_with, excluded.eligible_decks, excluded.band_decks_with)
  `;
  await db`
    insert into public.corpus_identity_stats as ci (color_identity, deck_months, bracket_counts)
    select color_identity, deck_months::jsonb, bracket_counts::jsonb from stg_identity
    on conflict (color_identity) do update set deck_months = excluded.deck_months, bracket_counts = excluded.bracket_counts, computed_at = now()
    where (ci.deck_months, ci.bracket_counts) is distinct from (excluded.deck_months, excluded.bracket_counts)
  `;
}

const KEY_COLUMNS = [
  'key',
  'commander_1',
  'commander_2',
  'color_identity',
  'slug',
  'deck_count',
  'source_counts',
  'deck_months',
  'role_profile',
  'curve_profile',
  'type_profile',
  'land_count',
  'basic_land_count',
  'bracket_counts',
];
const BAND_COLUMNS = ['key', 'band', 'deck_count', 'role_profile', 'curve_profile', 'type_profile', 'land_count', 'basic_land_count'];
const CARD_COLUMNS = [
  'key',
  'card_id',
  'decks_with',
  'eligible_decks',
  'inclusion_shrunk',
  'synergy',
  'band_low',
  'band_mid',
  'band_high',
  'band_cedh',
];

/** What a merge wrote and removed. */
/** The advisory lock's name: one writer of the commanders' card rows and lists at a time. */
const KEY_STATS_LOCK = 'commander_key_stats';

/**
 * Makes the jobs that write commander_card_stats and commander_card_lists take turns, until the transaction ends. Without
 * it, a job that read a commander's rows before another's commit would write its older list over the newer one. Call it
 * first in the transaction, before any row is locked, so that two jobs can't wait on each other.
 */
export async function lockKeyStats(db: ReservedSql): Promise<void> {
  await db`select pg_advisory_xact_lock(hashtextextended(${KEY_STATS_LOCK}, 0))`;
}

export interface MergedCardLists {
  /** Commanders whose list changed, one row each. */
  cardListsWritten: number;
  cardListsRemoved: number;
}

export interface MergedKeyStats extends MergedCardLists {
  cardRowsWritten: number;
  cardRowsRemoved: number;
  bandRowsWritten: number;
  bandRowsRemoved: number;
}

/**
 * commander_card_lists from commander_card_stats, as both stand in this transaction: a commander's row is written only
 * when its cards or counts changed, and goes with its last card. Without `everyKey`, only for the commanders in
 * `stg_scope` (`mergeKeyStats` makes it); the nightly baseline passes every one, so a list that fell behind is put right.
 * Call it in a transaction that began with `lockKeyStats`.
 */
export async function mergeCardLists(db: ReservedSql, { everyKey }: { everyKey: boolean }): Promise<MergedCardLists> {
  // Two texts: `stg_scope` doesn't exist on a connection that never merged key stats.
  const inScope = everyKey ? db`true` : db`s.commander_key_id in (select id from stg_scope)`;
  const listInScope = everyKey ? db`true` : db`l.commander_key_id in (select id from stg_scope)`;
  const [removed] = await db<{ n: number }[]>`
    with removed as (
      delete from public.commander_card_lists l
      where ${listInScope}
        and not exists (select 1 from public.commander_card_stats s where s.commander_key_id = l.commander_key_id)
      returning 1
    )
    select count(*)::int as n from removed
  `;
  const [written] = await db<{ n: number }[]>`
    with written as (
      insert into public.commander_card_lists as l (commander_key_id, card_ids, decks_with, eligible_decks)
      select s.commander_key_id, array_agg(s.card_id order by s.card_id), array_agg(s.decks_with order by s.card_id),
             array_agg(s.eligible_decks order by s.card_id)
      from public.commander_card_stats s
      where ${inScope}
      group by s.commander_key_id
      on conflict (commander_key_id) do update set
        card_ids = excluded.card_ids,
        decks_with = excluded.decks_with,
        eligible_decks = excluded.eligible_decks
      where (l.card_ids, l.decks_with, l.eligible_decks) is distinct from (excluded.card_ids, excluded.decks_with, excluded.eligible_decks)
      returning 1
    )
    select count(*)::int as n from written
  `;
  return { cardListsWritten: written?.n ?? 0, cardListsRemoved: removed?.n ?? 0 };
}

/**
 * Writes staged key stats: new keys get their commander_keys row, then each staged key's commander_stats,
 * commander_band_stats and commander_card_stats rows that changed, and its commander_card_lists row. With `everyKey`, the stage is the whole corpus, so
 * stats of keys missing from it go; otherwise only the staged keys (and the `emptied` ones, commanders whose decks are
 * all gone) are touched. A staged key's bracket group missing from `bandRows` loses its row. Call it first inside a
 * transaction (it takes `lockKeyStats`), on the connection that staged.
 */
export async function mergeKeyStats(
  db: ReservedSql,
  keyRows: readonly KeyStatRow[],
  bandRows: readonly BandStatRow[],
  cardRows: readonly CardStatRow[],
  { everyKey, emptied = [] }: { everyKey: boolean; emptied?: readonly (readonly [number, number])[] },
): Promise<MergedKeyStats> {
  await lockKeyStats(db);
  await db`
    create temp table if not exists stg_keys (
      key text primary key,
      commander_1 integer not null,
      commander_2 integer,
      color_identity smallint not null,
      slug text not null,
      deck_count integer not null,
      source_counts text not null,
      deck_months text not null,
      role_profile text not null,
      curve_profile text not null,
      type_profile text not null,
      land_count real,
      basic_land_count real,
      bracket_counts text not null
    )
  `;
  await db`
    create temp table if not exists stg_card_stats (
      key text not null,
      card_id integer not null,
      decks_with integer not null,
      eligible_decks integer not null,
      inclusion_shrunk real not null,
      synergy real not null,
      band_low integer not null,
      band_mid integer not null,
      band_high integer not null,
      band_cedh integer not null
    )
  `;
  await db`
    create temp table if not exists stg_band_stats (
      key text not null,
      band text not null,
      deck_count integer not null,
      role_profile text not null,
      curve_profile text not null,
      type_profile text not null,
      land_count real not null,
      basic_land_count real not null,
      primary key (key, band)
    )
  `;
  await db`create temp table if not exists stg_emptied (commander_1 integer not null, commander_2 integer not null)`;
  await db`truncate stg_keys, stg_band_stats, stg_card_stats, stg_emptied`;
  await copyRows(
    db,
    'stg_keys',
    KEY_COLUMNS,
    keyRows.map((r) => KEY_COLUMNS.map((c) => r[c as keyof KeyStatRow])),
  );
  await copyRows(
    db,
    'stg_band_stats',
    BAND_COLUMNS,
    bandRows.map((r) => BAND_COLUMNS.map((c) => r[c as keyof BandStatRow])),
  );
  await copyRows(
    db,
    'stg_card_stats',
    CARD_COLUMNS,
    cardRows.map((r) => CARD_COLUMNS.map((c) => r[c as keyof CardStatRow])),
  );
  await copyRows(
    db,
    'stg_emptied',
    ['commander_1', 'commander_2'],
    emptied.map(([a, b]) => [a, b]),
  );

  await db`
    insert into public.commander_keys as k (commander_1, commander_2, color_identity, slug)
    select commander_1, commander_2, color_identity, slug from stg_keys
    on conflict (commander_1, (coalesce(commander_2, 0))) do update
      set color_identity = excluded.color_identity, slug = excluded.slug
      where k.color_identity is distinct from excluded.color_identity or k.slug is distinct from excluded.slug
  `;
  await db`drop table if exists stg_key_ids`;
  await db`
    create temp table stg_key_ids as
    select s.key, k.id
    from stg_keys s
    join public.commander_keys k on k.commander_1 = s.commander_1 and coalesce(k.commander_2, 0) = coalesce(s.commander_2, 0)
  `;
  // Keys whose stats this merge owns: every key, or the staged and emptied ones.
  await db`drop table if exists stg_scope`;
  await db`
    create temp table stg_scope as
    select id from stg_key_ids
    union
    select k.id from public.commander_keys k join stg_emptied e on e.commander_1 = k.commander_1 and e.commander_2 = coalesce(k.commander_2, 0)
  `;
  // Without its size the planner guesses thousands of commanders, and reads all of commander_card_stats for a few.
  await db`analyze stg_scope`;

  // Whole conditions, never `${flag} or exists (…)`: the planner can't join through that `or`, so clearing one
  // commander's rows read all of commander_card_stats, about 100 s a batch on hosted (check-rules.mjs holds this).
  const inScope = (column: string) => (everyKey ? db`true` : db`${db(column)} in (select id from stg_scope)`);
  await db`
    delete from public.commander_stats cs
    where ${inScope('cs.commander_key_id')}
      and not exists (select 1 from stg_key_ids i where i.id = cs.commander_key_id)
  `;
  // bracket_counts holds the key's decks per band of our own estimate (T114); a declared bracket never counts.
  await db`
    insert into public.commander_stats as cs
      (commander_key_id, deck_count, source_counts, bracket_counts, deck_months, role_profile, curve_profile, type_profile, land_count,
       basic_land_count)
    select i.id, s.deck_count, s.source_counts::jsonb, s.bracket_counts::jsonb, s.deck_months::jsonb, s.role_profile::jsonb,
           s.curve_profile::jsonb, s.type_profile::jsonb, s.land_count, s.basic_land_count
    from stg_keys s
    join stg_key_ids i on i.key = s.key
    on conflict (commander_key_id) do update set
      deck_count = excluded.deck_count,
      source_counts = excluded.source_counts,
      bracket_counts = excluded.bracket_counts,
      deck_months = excluded.deck_months,
      role_profile = excluded.role_profile,
      curve_profile = excluded.curve_profile,
      type_profile = excluded.type_profile,
      land_count = excluded.land_count,
      basic_land_count = excluded.basic_land_count,
      computed_at = now()
    where (cs.deck_count, cs.source_counts, cs.bracket_counts, cs.deck_months, cs.role_profile, cs.curve_profile, cs.type_profile,
           cs.land_count, cs.basic_land_count)
      is distinct from (excluded.deck_count, excluded.source_counts, excluded.bracket_counts, excluded.deck_months, excluded.role_profile,
                        excluded.curve_profile, excluded.type_profile, excluded.land_count, excluded.basic_land_count)
  `;

  // A group's row goes when the group (or its key) has no decks any more; the rest change only where they differ.
  const [bandsRemoved] = await db<{ n: number }[]>`
    with removed as (
      delete from public.commander_band_stats b
      where ${inScope('b.commander_key_id')}
        and not exists (
          select 1 from stg_band_stats s join stg_key_ids i on i.key = s.key where i.id = b.commander_key_id and s.band = b.band
        )
      returning 1
    )
    select count(*)::int as n from removed
  `;
  const [bandsWritten] = await db<{ n: number }[]>`
    with written as (
      insert into public.commander_band_stats as b
        (commander_key_id, band, deck_count, role_profile, curve_profile, type_profile, land_count, basic_land_count)
      select i.id, s.band, s.deck_count, s.role_profile::jsonb, s.curve_profile::jsonb, s.type_profile::jsonb, s.land_count,
             s.basic_land_count
      from stg_band_stats s
      join stg_key_ids i on i.key = s.key
      on conflict (commander_key_id, band) do update set
        deck_count = excluded.deck_count,
        role_profile = excluded.role_profile,
        curve_profile = excluded.curve_profile,
        type_profile = excluded.type_profile,
        land_count = excluded.land_count,
        basic_land_count = excluded.basic_land_count,
        computed_at = now()
      where (b.deck_count, b.role_profile, b.curve_profile, b.type_profile, b.land_count, b.basic_land_count)
        is distinct from (excluded.deck_count, excluded.role_profile, excluded.curve_profile, excluded.type_profile,
                          excluded.land_count, excluded.basic_land_count)
      returning 1
    )
    select count(*)::int as n from written
  `;

  await db`drop table if exists stg_commander_card_rows`;
  await db`
    create temp table stg_commander_card_rows (
      commander_key_id integer not null,
      card_id integer not null,
      decks_with integer not null,
      eligible_decks integer not null,
      inclusion_shrunk real not null,
      synergy real not null,
      band_decks_with integer[] not null,
      primary key (commander_key_id, card_id)
    )
  `;
  await db`
    insert into stg_commander_card_rows
    select i.id, s.card_id, s.decks_with, s.eligible_decks, s.inclusion_shrunk, s.synergy, array[s.band_low, s.band_mid, s.band_high, s.band_cedh]
    from stg_card_stats s
    join stg_key_ids i on i.key = s.key
  `;
  const [removed] = await db<{ n: number }[]>`
    with removed as (
      delete from public.commander_card_stats cc
      where ${inScope('cc.commander_key_id')}
        and not exists (
          select 1 from stg_commander_card_rows s where s.commander_key_id = cc.commander_key_id and s.card_id = cc.card_id
        )
      returning 1
    )
    select count(*)::int as n from removed
  `;
  // Only rows that change are written; every rewritten row leaves a dead version behind. Rates are floats rebuilt
  // from scratch, and a few new decks nudge every card's baseline, so shrunk inclusion and synergy moving by less
  // than 0.001 don't count as changes (0.3% of the synergy scale). Band counts are exact, and a row without them yet
  // (null) is written once.
  const [written] = await db<{ n: number }[]>`
    with written as (
      insert into public.commander_card_stats as cc
        (commander_key_id, card_id, decks_with, eligible_decks, inclusion_shrunk, synergy, band_decks_with)
      select commander_key_id, card_id, decks_with, eligible_decks, inclusion_shrunk, synergy, band_decks_with from stg_commander_card_rows
      on conflict (commander_key_id, card_id) do update set
        decks_with = excluded.decks_with,
        eligible_decks = excluded.eligible_decks,
        inclusion_shrunk = excluded.inclusion_shrunk,
        synergy = excluded.synergy,
        band_decks_with = excluded.band_decks_with
      where cc.decks_with is distinct from excluded.decks_with
         or cc.eligible_decks is distinct from excluded.eligible_decks
         or cc.band_decks_with is distinct from excluded.band_decks_with
         or abs(cc.inclusion_shrunk - excluded.inclusion_shrunk) >= 0.001
         or abs(cc.synergy - excluded.synergy) >= 0.001
      returning 1
    )
    select count(*)::int as n from written
  `;
  const lists = await mergeCardLists(db, { everyKey });
  return {
    ...lists,
    cardRowsWritten: written?.n ?? 0,
    cardRowsRemoved: removed?.n ?? 0,
    bandRowsWritten: bandsWritten?.n ?? 0,
    bandRowsRemoved: bandsRemoved?.n ?? 0,
  };
}
