import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import {
  averageDeckOwned,
  bootstrapDifference,
  cardsCovered,
  chanceOfOwning,
  DISCOVER_MATCHES,
  fitScore,
  listMatches,
  onePerCommander,
  ownedShare,
  parseScoringConfig,
  rankCommanderFits,
  sample,
  seededRandom,
  shrunkInclusion,
  weightedSampler,
  type CollectionFit,
  type DiscoverSettings,
  type Interval,
  type OwnedPool,
} from '@mtg/core/scoring';
import { DATA_DIR } from '../lib/config';
import { countedCardIds, loadCorpusConfig, uncountedSources } from '../lib/corpus';
import { connect, reserve, type ReservedSql } from '../lib/db';
import { jaccard, loadCollections, type EvalCollection } from './eval-collections';
import { seedFor } from './eval-holdout';

/**
 * Commander discovery's evaluation: how well the shipped ranking (`@mtg/core/scoring` discover.ts) finds decks hidden in
 * a collection, and what `app_config.scoring.discover` should hold. `cli eval:discover` reads the local database and
 * writes nothing to it.
 *
 * The commanders' card counts are loaded once and summed here as `serving_collection_commanders` sums them (a parity
 * check against the function runs every time); the score and the order come from the shipped functions.
 *
 * Hidden decks: each trial's collection holds a share of one complete Archidekt deck per deck-count bucket, random bulk
 * cards and decoy commanders. The hidden decks and their near-duplicates (same commanders, `NEAR_DUPLICATE_JACCARD`) are
 * taken out of their commander's deck count, card counts and eligible decks, its synergy is recomputed, and they come
 * out of the global rate that synergy shrinks toward.
 *
 * Still in the statistics during that leave-out (`KEPT_IN_STATISTICS`, printed with every run): the stored play-rate
 * band cuts, and the other commanders' stored synergy, computed with a global rate that includes the hidden decks.
 *
 * Every method is compared over the same candidates, those with the configured minimum of decks. The lower minimum that
 * justifies it has its own table. A ranking is read raw (one place per commander card) and as a page shows it
 * (`listMatches`: the best `DISCOVER_MATCHES`, those that stand out first).
 *
 * The mark ("stands out") is set against what an arbitrary commander scores: every commander with enough decks against
 * each real collection, owned or not. The z says a match isn't luck; the owned share of an average deck says it isn't
 * tiny. Both thresholds are the same percentile of that baseline, and the marks come from the shipped ranking.
 *
 * Real collections are players' data: only aggregates over at least `MIN_COLLECTIONS_PER_GROUP` of them are printed.
 */

/** Commanders with at least this many decks are ranked here: the lowest minimum being considered for the site. */
export const EVAL_MIN_DECKS = 20;
/** Deck-count buckets' lower bounds: 20-49, 50-99, 100-499 and 500 up, the question being whether the first belongs. */
export const DECK_BUCKETS = [EVAL_MIN_DECKS, 50, 100, 500] as const;
/** Two decks of one commander sharing this much of their nonland cards are copies of one list: about 7 spells apart in 63. */
export const NEAR_DUPLICATE_JACCARD = 0.8;
/** A hidden deck's cards and basics (commanders apart) number at least this many: a finished deck. */
const COMPLETE_DECK_CARDS = 98;
/** The source hidden decks are drawn from. */
const HIDDEN_SOURCE = 'archidekt';
/** Bands the ranking cuts cards into, as `serving_collection_commanders` does. */
const BANDS = 10;
/** What the leave-out doesn't reach, said in the output and the report. */
const KEPT_IN_STATISTICS = "the stored play-rate band cuts and the other commanders' stored synergy";
/** Recovery is read at these depths: the first screen and a little past it. */
const RECOVERY_DEPTHS = [5, 10] as const;
/** Shares of a hidden deck's cards the synthetic collection holds: half built, and mostly built. */
const HELD_SHARES = [0.5, 0.8] as const;
/** Random nonland cards beside the hidden decks, a mid-sized binder's worth. */
const BULK_CARDS = 800;
/** Commanders owned without their decks, so a hidden commander has others to be told apart from. */
const DECOY_COMMANDERS = 60;
/** Sizes of the collections with no deck in them: small, mid and large. */
const RANDOM_SIZES = [500, 1_500, 4_000] as const;
/** Random collections per size: enough for the top-12 counts' median to be steady. */
const RANDOM_TRIALS = 30;
/** Default hidden-deck trials; each hides one deck per bucket, so 600 decks in all. */
const DEFAULT_TRIALS = 150;
const DEFAULT_SEED = 7;
/** Resamples of trials for the paired intervals. */
const BOOTSTRAP_RESAMPLES = 2_000;
/** Percentiles of the real-collection baseline reported for the z and the owned share, each tried as a mark. */
const BASELINE_PERCENTILES = [0.9, 0.95, 0.99] as const;
/**
 * The percentile recommended. At the 95th a collection holding 80% of a real deck was marked about one time in ten, which
 * misses what the mark is for; the 90th marks about half and still nothing in random piles of 500 and 1,500 cards.
 */
const PROPOSED_PERCENTILE = 0.9;
/** The minimum recommended: a commander under it is found clearly less often (the run prints both rates). */
const RECOMMENDED_MIN_DECKS = DECK_BUCKETS[1];
/** Decimals the recommended floor and share are stated to and compared at with the configured ones. */
const SETTING_PLACES = 2;
/** Order alone, no mark: what recovery and the top lists are read with. */
const ORDER_ONLY: DiscoverSettings = { floor: 0, minShare: 0 };
/** Real collections are grouped at these card counts, a group under the minimum joining its neighbour. */
const SIZE_EDGES = [1_000, 2_000, 4_000];
/** Fewest real collections a printed line may sum up, so that no line describes one player's cards. */
export const MIN_COLLECTIONS_PER_GROUP = 5;
/** Largest relative difference between these sums and the database function's: its sums are 4-byte floats. */
const PARITY_TOLERANCE = 1e-3;
/** Commanders' card rows read per round trip. */
const KEYS_PER_FETCH = 200;
/** Keys whose decks are read at once while drawing hidden decks. */
const KEYS_PER_DECK_READ = 50;
const BYTES_PER_MB = 1024 * 1024;

const TRIAL_SALT = 'discover-trial';
const PLANT_SALT = 'discover-plant';
const RANDOM_SALT = 'discover-random';
const BOOTSTRAP_SALT = 'discover-bootstrap';

/** One commander key's nonland cards, its own left out, in the order the database returned them. */
export interface KeyRows {
  keyId: number;
  commanders: number[];
  identity: number;
  deckCount: number;
  card: Int32Array;
  decks: Int32Array;
  eligible: Int32Array;
  synergy: Float32Array;
}

/** A deck taken out of the counts for a trial. */
export interface RemovedDeck {
  id: string;
  identity: number;
  /** 'YYYY-MM' last updated. */
  month: string;
  cardIds: readonly number[];
}

/** What a commander's rows lose to the removed decks. */
export interface LeaveOut {
  /** The commander's decks removed. */
  decks: number;
  /** Per card, how many of those ran it, and how many counted toward its eligible decks. */
  runBy: (card: number) => number;
  eligibleLost: (card: number) => number;
  /** The card's global rate without every deck removed in the trial. */
  prior: (card: number) => number;
  shrinkAlpha: number;
}

/**
 * A commander's sums by band, as `serving_collection_commanders` returns them (`fitOf` in the web app reads those).
 * With `leaveOut`, the counts are those without the removed decks, and synergy is recomputed from them.
 */
export function fitFromRows(key: KeyRows, bandOf: ArrayLike<number>, owned: Uint8Array, leaveOut?: LeaveOut): CollectionFit {
  const signature = new Array<number>(BANDS).fill(0);
  const ownedSignature = new Array<number>(BANDS).fill(0);
  const signatureSquares = new Array<number>(BANDS).fill(0);
  let plays = 0;
  let ownedPlays = 0;
  for (let i = 0; i < key.card.length; i++) {
    const card = key.card[i]!;
    const band = bandOf[card]!;
    let decks = key.decks[i]!;
    let synergy = key.synergy[i]!;
    if (leaveOut) {
      decks -= leaveOut.runBy(card);
      // A rebuild without those decks would hold no row for the card.
      if (decks <= 0) continue;
      const eligible = Math.max(key.eligible[i]! - leaveOut.eligibleLost(card), decks);
      const prior = leaveOut.prior(card);
      synergy = shrunkInclusion(decks, eligible, prior, leaveOut.shrinkAlpha) - prior;
    }
    const weight = Math.max(0, synergy);
    signature[band]! += weight;
    signatureSquares[band]! += weight * weight;
    plays += decks;
    if (owned[card]) {
      ownedSignature[band]! += weight;
      ownedPlays += decks;
    }
  }
  return {
    keyId: key.keyId,
    commanders: key.commanders,
    identity: key.identity,
    deckCount: key.deckCount - (leaveOut?.decks ?? 0),
    signature,
    ownedSignature,
    signatureSquares,
    plays,
    ownedPlays,
  };
}

/**
 * The play-rate band of each card, as the database function cuts them: cards in order of decks running them (then id),
 * each band a tenth of all plays.
 */
export function bandsOf(cards: readonly { id: number; decksWith: number }[]): Map<number, number> {
  const total = cards.reduce((sum, c) => sum + c.decksWith, 0);
  let running = 0;
  const bands = new Map<number, number>();
  for (const c of [...cards].sort((a, b) => a.decksWith - b.decksWith || a.id - b.id)) {
    running += c.decksWith;
    bands.set(c.id, total === 0 ? 0 : Math.min(BANDS - 1, Math.floor((BANDS * running) / total)));
  }
  return bands;
}

export function percentile(values: ArrayLike<number>, share: number): number {
  if (values.length === 0) return 0;
  const sorted = Float64Array.from(values).sort();
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.floor(share * sorted.length)))]!;
}

export const bucketOf = (deckCount: number) => DECK_BUCKETS.filter((from) => deckCount >= from).length - 1;

export const bucketLabel = (bucket: number) => {
  const next = DECK_BUCKETS[bucket + 1];
  return next === undefined ? `${DECK_BUCKETS[bucket]}+` : `${DECK_BUCKETS[bucket]}-${next - 1}`;
};

export interface SizeGroup {
  label: string;
  /** Card counts from `from` up to, not including, `to`. */
  from: number;
  to: number;
}

/** Size groups cut at `edges`, neighbours joined until each holds at least `minMembers` of `sizes` (or one group is left). */
export function sizeGroups(sizes: readonly number[], edges: readonly number[], minMembers: number): SizeGroup[] {
  const count = (from: number, to: number) => sizes.filter((n) => n >= from && n < to).length;
  const groups: { from: number; to: number }[] = [];
  let from = 0;
  for (const edge of edges) {
    if (count(from, edge) < minMembers) continue;
    groups.push({ from, to: edge });
    from = edge;
  }
  const last = groups.at(-1);
  if (last && count(from, Infinity) < minMembers) last.to = Infinity;
  else groups.push({ from, to: Infinity });
  return groups.map((g) => ({ ...g, label: g.to === Infinity ? `${g.from}+` : `${g.from}-${g.to - 1}` }));
}

const round = (x: number, places = 2) => Number(x.toFixed(places));
const quantiles = (values: ArrayLike<number>, shares: readonly number[]) =>
  Object.fromEntries(shares.map((q) => [`p${Math.round(q * 100)}`, round(percentile(values, q))]));
const average = (values: readonly number[]) => (values.length === 0 ? 0 : values.reduce((a, b) => a + b, 0) / values.length);

interface Catalog {
  /** By card id: the play-rate band, or -1 for a card the ranking never reads. */
  band: Int8Array;
  identity: Uint8Array;
  release: (string | null)[];
  rate: Float64Array;
  globalDecks: Int32Array;
  globalEligible: Int32Array;
  /** Nonland card ids, ascending, and their count per (identity, band). */
  spells: number[];
  poolCards: Int32Array;
  twins: Map<number, number>;
}

const poolCell = (identity: number, band: number) => identity * BANDS + band;
/** Every exact colour identity of five colours. */
const IDENTITY_COUNT = 32;

async function loadCards(db: ReservedSql): Promise<Catalog> {
  const rows = await db<
    {
      id: number;
      color_identity: number;
      spell: boolean;
      release: string | null;
      decks_with: number;
      eligible_decks: number;
      rate: number;
    }[]
  >`
    select c.id, c.color_identity,
           c.legal_commander = 'legal' and split_part(c.type_line, ' // ', 1) not like '%Land%' as spell,
           to_char(coalesce(s.first_printed_at, c.released_at), 'YYYY-MM') as release,
           g.decks_with, g.eligible_decks, g.rate::double precision as rate
    from public.cards c
    join public.card_global_stats g on g.card_id = c.id
    left join public.card_stats s on s.card_id = c.id
    where c.deleted_at is null
    order by c.id`;
  const twinRows = await db<{ id: number; base: number }[]>`
    select id, equivalence_base_id as base from public.cards where equivalence_base_id is not null and deleted_at is null order by id`;
  const [max] = await db<{ id: number }[]>`select max(id)::int as id from public.cards`;
  const size = (max?.id ?? 0) + 1;
  const catalog: Catalog = {
    band: new Int8Array(size).fill(-1),
    identity: new Uint8Array(size),
    release: new Array<string | null>(size).fill(null),
    rate: new Float64Array(size),
    globalDecks: new Int32Array(size),
    globalEligible: new Int32Array(size),
    spells: [],
    poolCards: new Int32Array(IDENTITY_COUNT * BANDS),
    twins: new Map(twinRows.flatMap((r) => [[r.id, r.base] as const, [r.base, r.base] as const])),
  };
  for (const r of rows) {
    catalog.identity[r.id] = r.color_identity;
    catalog.release[r.id] = r.release;
    catalog.rate[r.id] = r.rate;
    catalog.globalDecks[r.id] = r.decks_with;
    catalog.globalEligible[r.id] = r.eligible_decks;
  }
  const spells = rows.filter((r) => r.spell);
  for (const [id, band] of bandsOf(spells.map((r) => ({ id: r.id, decksWith: r.decks_with })))) {
    catalog.band[id] = band;
    catalog.poolCards[poolCell(catalog.identity[id]!, band)]! += 1;
  }
  catalog.spells = spells.map((r) => r.id);
  return catalog;
}

async function loadKeys(db: ReservedSql, catalog: Catalog): Promise<KeyRows[]> {
  // Synergy as the function works it out: from the commander's list and the global rate, not the stored column.
  const { shrinkAlpha } = await loadCorpusConfig(db);
  const cursor = db<
    {
      key_id: number;
      c1: number;
      c2: number | null;
      identity: number;
      deck_count: number;
      cards: number[];
      decks: number[];
      eligible: number[];
      synergy: number[];
    }[]
  >`
    select k.id as key_id, k.commander_1 as c1, k.commander_2 as c2, k.color_identity as identity, s.deck_count,
           array_agg(cc.card_id) as cards, array_agg(cc.decks_with) as decks,
           array_agg(coalesce(cc.eligible_decks, s.deck_count)) as eligible,
           array_agg(((cc.decks_with + ${shrinkAlpha}::double precision * g.rate)
                      / (coalesce(cc.eligible_decks, s.deck_count) + ${shrinkAlpha}::double precision) - g.rate)::real) as synergy
    from public.commander_keys k
    join public.commander_stats s on s.commander_key_id = k.id
    join public.commander_card_lists l on l.commander_key_id = k.id
    cross join lateral unnest(l.card_ids, l.decks_with, l.eligible_decks) as cc(card_id, decks_with, eligible_decks)
    join public.card_global_stats g on g.card_id = cc.card_id
    where s.deck_count >= ${EVAL_MIN_DECKS}
    group by k.id, s.deck_count
    order by k.id`.cursor(KEYS_PER_FETCH);
  const keys: KeyRows[] = [];
  for await (const rows of cursor) {
    for (const r of rows) {
      const kept: number[] = [];
      r.cards.forEach((card, i) => {
        if (catalog.band[card]! >= 0 && card !== r.c1 && card !== r.c2) kept.push(i);
      });
      // The function joins on the rows it keeps: a key with none has no fit.
      if (kept.length === 0) continue;
      keys.push({
        keyId: r.key_id,
        commanders: r.c2 === null ? [r.c1] : [r.c1, r.c2],
        identity: r.identity,
        deckCount: r.deck_count,
        card: Int32Array.from(kept, (i) => r.cards[i]!),
        decks: Int32Array.from(kept, (i) => r.decks[i]!),
        eligible: Int32Array.from(kept, (i) => r.eligible[i]!),
        synergy: Float32Array.from(kept, (i) => r.synergy[i]!),
      });
    }
  }
  return keys;
}

/** A collection as the ranking reads it: which cards it holds (twins standing in), and the pool counts. */
interface Held {
  flags: Uint8Array;
  pool: OwnedPool[];
  covered: number[];
  /** The cards themselves, which decide the commanders owned: a twin standing in is not the commander. */
  cards: ReadonlySet<number>;
}

function holdOf(cardIds: Iterable<number>, catalog: Catalog): Held {
  const cards = new Set(cardIds);
  const covered = cardsCovered(new Map([...cards].map((id) => [id, 1])), catalog.twins);
  const flags = new Uint8Array(catalog.band.length);
  const owned = new Int32Array(catalog.poolCards.length);
  for (const id of covered) {
    if (id >= flags.length) continue;
    flags[id] = 1;
    const band = catalog.band[id]!;
    if (band >= 0) owned[poolCell(catalog.identity[id]!, band)]! += 1;
  }
  const pool: OwnedPool[] = [];
  catalog.poolCards.forEach((n, cell) => {
    if (n > 0) pool.push({ identity: Math.floor(cell / BANDS), band: cell % BANDS, cards: n, owned: owned[cell]! });
  });
  return { flags, pool, covered, cards };
}

const ownsCommanders = (held: Held, key: KeyRows) => key.commanders.every((id) => held.cards.has(id));

/** Every commander's z and owned share against a collection, owned or not, in the keys' order. */
function allScores(keys: readonly KeyRows[], catalog: Catalog, held: Held): { z: Float64Array; share: Float64Array } {
  const chances = new Map<number, number[]>();
  const chanceFor = (identity: number) => {
    const known = chances.get(identity);
    if (known) return known;
    const chance = chanceOfOwning(held.pool, identity, BANDS);
    chances.set(identity, chance);
    return chance;
  };
  const z = new Float64Array(keys.length);
  const share = new Float64Array(keys.length);
  keys.forEach((key, i) => {
    const fit = fitFromRows(key, catalog.band, held.flags);
    z[i] = fitScore(fit, chanceFor(key.identity));
    share[i] = ownedShare(fit);
  });
  return { z, share };
}

/** What the shipped ranking reads to mark one commander. */
interface Marked {
  fit: CollectionFit;
  pool: readonly OwnedPool[];
}

/** Whether the shipped ranking marks a commander as standing out. */
const standsOut = ({ fit, pool }: Marked, settings: DiscoverSettings) => rankCommanderFits([fit], pool, settings)[0]?.standsOut === true;

/** The page's owned matches among `keys`, as `listMatches` picks them. */
function topMatches(keys: readonly KeyRows[], catalog: Catalog, held: Held): Marked[] {
  const fits = keys.filter((k) => ownsCommanders(held, k)).map((k) => fitFromRows(k, catalog.band, held.flags));
  return listMatches(rankCommanderFits(fits, held.pool, ORDER_ONLY), DISCOVER_MATCHES).map(({ fit }) => ({ fit, pool: held.pool }));
}

interface Plant {
  keyIndex: number;
  bucket: number;
  hidden: RemovedDeck;
  /** The hidden deck and its near-duplicates. */
  removed: RemovedDeck[];
}

/** One hidden deck per bucket and trial: commanders drawn evenly within a bucket, then one of the commander's decks. */
async function drawPlants(
  db: ReservedSql,
  keys: readonly KeyRows[],
  catalog: Catalog,
  { trials, seed, excluded }: { trials: number; seed: number; excluded: string[] },
): Promise<Plant[][]> {
  const asIds = (commanders: readonly number[]) => [...commanders].sort((a, b) => a - b);
  const complete = await db<{ ids: number[] }[]>`
    select commander_card_ids as ids from corpus.decks
    where source = ${HIDDEN_SOURCE} and cardinality(card_ids) + basic_lands >= ${COMPLETE_DECK_CARDS}
    group by commander_card_ids`;
  const hasComplete = new Set(complete.map((r) => r.ids.join(':')));
  const buckets = DECK_BUCKETS.map((_, bucket) =>
    keys.flatMap((k, i) => (bucketOf(k.deckCount) === bucket && hasComplete.has(asIds(k.commanders).join(':')) ? [i] : [])),
  );

  const drawn: { trial: number; bucket: number; keyIndex: number; unit: number }[] = [];
  for (let trial = 0; trial < trials; trial++) {
    const random = seededRandom(seedFor(seed, PLANT_SALT, String(trial)));
    const taken = new Set<number>();
    buckets.forEach((members, bucket) => {
      const free = members.filter((i) => !keys[i]!.commanders.some((id) => taken.has(id)));
      const keyIndex = free[Math.floor(random() * free.length)];
      if (keyIndex === undefined) return;
      for (const id of keys[keyIndex]!.commanders) taken.add(id);
      drawn.push({ trial, bucket, keyIndex, unit: random() });
    });
  }

  const plants: Plant[][] = Array.from({ length: trials }, () => []);
  const wanted = [...new Set(drawn.map((d) => d.keyIndex))].sort((a, b) => a - b);
  for (let start = 0; start < wanted.length; start += KEYS_PER_DECK_READ) {
    const chunk = wanted.slice(start, start + KEYS_PER_DECK_READ);
    const rows = await db<
      {
        id: string;
        source: string;
        ids: number[];
        identity: number;
        month: string;
        card_ids: number[];
        app_placed: number[] | null;
        size: number;
      }[]
    >`
      select d.id::text as id, d.source, d.commander_card_ids as ids, d.color_identity as identity,
             to_char(d.updated_month, 'YYYY-MM') as month, d.card_ids, d.app_placed_card_ids as app_placed,
             cardinality(d.card_ids) + d.basic_lands as size
      from unnest(${chunk.map((i) => `{${asIds(keys[i]!.commanders).join(',')}}`)}::text[]) as k(ids)
      join corpus.decks d on d.commander_card_ids = k.ids::integer[]
      where d.source <> all (${excluded}::text[])
      order by d.id`;
    const byKey = new Map<string, (typeof rows)[number][]>();
    for (const row of rows) {
      const list = byKey.get(row.ids.join(':'));
      if (list) list.push(row);
      else byKey.set(row.ids.join(':'), [row]);
    }
    const spellsOf = (ids: readonly number[]) => ids.filter((id) => (catalog.band[id] ?? -1) >= 0);
    for (const keyIndex of chunk) {
      const own = byKey.get(asIds(keys[keyIndex]!.commanders).join(':')) ?? [];
      const candidates = own.filter((d) => d.source === HIDDEN_SOURCE && d.size >= COMPLETE_DECK_CARDS);
      for (const draw of drawn.filter((d) => d.keyIndex === keyIndex)) {
        const deck = candidates[Math.floor(draw.unit * candidates.length)];
        if (!deck) continue;
        const removedOf = (d: (typeof own)[number]): RemovedDeck => ({
          id: d.id,
          identity: d.identity,
          month: d.month,
          cardIds: countedCardIds({ cardIds: d.card_ids, appPlacedIds: d.app_placed }),
        });
        const spells = spellsOf(deck.card_ids);
        const removed = own.filter((d) => d === deck || jaccard(spells, spellsOf(d.card_ids)) >= NEAR_DUPLICATE_JACCARD).map(removedOf);
        // The collection is drawn from the deck as its player holds it, placed cards included.
        plants[draw.trial]!.push({ keyIndex, bucket: draw.bucket, hidden: { ...removedOf(deck), cardIds: deck.card_ids }, removed });
      }
    }
  }
  return plants;
}

/** The counts each planted commander loses in a trial, and the global rate without the trial's removed decks. */
export function leaveOutsFor(
  plants: readonly Pick<Plant, 'keyIndex' | 'removed'>[],
  catalog: Pick<Catalog, 'identity' | 'release' | 'globalDecks' | 'globalEligible'>,
  shrinkAlpha: number,
): Map<number, LeaveOut> {
  const released = (card: number, month: string) => {
    const release = catalog.release[card];
    return release === null || release === undefined || month >= release;
  };
  const allowed = (card: number, deck: RemovedDeck) => (catalog.identity[card]! & ~deck.identity) === 0 && released(card, deck.month);
  const tally = (decks: readonly RemovedDeck[]) => {
    const counts = new Map<number, number>();
    for (const deck of decks) {
      for (const card of deck.cardIds) if (released(card, deck.month)) counts.set(card, (counts.get(card) ?? 0) + 1);
    }
    return counts;
  };
  const all = [...new Map(plants.flatMap((p) => p.removed.map((d) => [d.id, d] as const))).values()];
  const allRunBy = tally(all);
  const priors = new Map<number, number>();
  const prior = (card: number) => {
    let value = priors.get(card);
    if (value === undefined) {
      const run = catalog.globalDecks[card]! - (allRunBy.get(card) ?? 0);
      const eligible = catalog.globalEligible[card]! - all.reduce((n, deck) => n + (allowed(card, deck) ? 1 : 0), 0);
      value = run / Math.max(eligible, run, 1);
      priors.set(card, value);
    }
    return value;
  };
  return new Map(
    plants.map((plant) => {
      const runBy = tally(plant.removed);
      return [
        plant.keyIndex,
        {
          decks: plant.removed.length,
          runBy: (card: number) => runBy.get(card) ?? 0,
          eligibleLost: (card: number) => plant.removed.reduce((n, deck) => n + (released(card, deck.month) ? 1 : 0), 0),
          prior,
          shrinkAlpha,
        },
      ];
    }),
  );
}

/** The score read raw and as a page shows it, and the two simpler orders it is compared with. */
const RANKINGS = ['score, raw', 'displayed', 'average overlap', 'popularity'] as const;
type Ranking = (typeof RANKINGS)[number];
/** Place in each ranking, 0 first; Infinity when not listed. */
type Places = Record<Ranking, number>;

interface HiddenResult {
  trial: number;
  bucket: number;
  place: Places;
}

/** A hidden deck's result among the candidates of both minimums, its decks left out. */
interface PlantedResult {
  trial: number;
  bucket: number;
  /** The commander's stored deck count, which decides whether a minimum lists it. */
  deckCount: number;
  match: Marked;
  /** Among commanders with the configured minimum of decks. */
  atMinimum: Places;
  /** Among commanders with `EVAL_MIN_DECKS` or more. */
  atEvalMinimum: Places;
}

/** Trials in which every hidden deck's commander is placed by each ranking. */
function hiddenTrials(
  keys: readonly KeyRows[],
  catalog: Catalog,
  plants: readonly Plant[][],
  share: number,
  {
    seed,
    shrinkAlpha,
    bulk,
    settings,
  }: {
    seed: number;
    shrinkAlpha: number;
    bulk: ReturnType<typeof weightedSampler<number>>;
    settings: DiscoverSettings & { minDecks: number };
  },
): { results: PlantedResult[]; ownedCommanders: number; cards: number } {
  const results: PlantedResult[] = [];
  let ownedCommanders = 0;
  let cards = 0;
  plants.forEach((trialPlants, trial) => {
    const random = seededRandom(seedFor(seed, TRIAL_SALT, `${trial}:${share}`));
    const owned = new Set<number>();
    const plantedCards = new Set(trialPlants.flatMap((p) => keys[p.keyIndex]!.commanders));
    for (const plant of trialPlants) {
      for (const id of keys[plant.keyIndex]!.commanders) owned.add(id);
      for (const id of plant.hidden.cardIds) if (random() < share) owned.add(id);
    }
    for (const id of bulk.draw([], BULK_CARDS, random)) owned.add(id);
    const others = keys.filter((k) => !k.commanders.some((id) => plantedCards.has(id)));
    for (const key of sample(others, DECOY_COMMANDERS, random)) for (const id of key.commanders) owned.add(id);
    const held = holdOf(owned, catalog);
    const leaveOuts = leaveOutsFor(trialPlants, catalog, shrinkAlpha);
    const fits = keys.flatMap((key, i) =>
      ownsCommanders(held, key) ? [fitFromRows(key, catalog.band, held.flags, leaveOuts.get(i))] : [],
    );
    ownedCommanders += fits.length;
    cards += held.cards.size;
    const stored = new Map(keys.map((k) => [k.keyId, k.deckCount]));
    // Every method over the same candidates: the commanders whose stored deck count reaches the minimum.
    const placesAmong = (minDecks: number) => {
      const candidates = fits.filter((f) => stored.get(f.keyId)! >= minDecks);
      const ranked = rankCommanderFits(candidates, held.pool, settings);
      const orderedBy = (value: (f: CollectionFit) => number) =>
        onePerCommander(
          [...candidates].sort((a, b) => value(b) - value(a) || b.deckCount - a.deckCount || a.keyId - b.keyId),
          (f) => f.commanders,
        );
      const orders: Record<Ranking, CollectionFit[]> = {
        'score, raw': onePerCommander(ranked, (r) => r.fit.commanders).map((r) => r.fit),
        displayed: listMatches(ranked, DISCOVER_MATCHES).map((r) => r.fit),
        'average overlap': orderedBy(ownedShare),
        popularity: orderedBy((f) => f.deckCount),
      };
      return (keyId: number): Places =>
        Object.fromEntries(
          RANKINGS.map((ranking) => {
            const at = orders[ranking].findIndex((f) => f.keyId === keyId);
            return [ranking, at === -1 ? Infinity : at];
          }),
        ) as Places;
    };
    const atMinimum = placesAmong(settings.minDecks);
    const atEvalMinimum = placesAmong(EVAL_MIN_DECKS);
    for (const plant of trialPlants) {
      const key = keys[plant.keyIndex]!;
      const fit = fits.find((f) => f.keyId === key.keyId)!;
      results.push({
        trial,
        bucket: plant.bucket,
        deckCount: key.deckCount,
        match: { fit, pool: held.pool },
        atMinimum: atMinimum(key.keyId),
        atEvalMinimum: atEvalMinimum(key.keyId),
      });
    }
  });
  return { results, ownedCommanders: ownedCommanders / plants.length, cards: cards / plants.length };
}

export interface RecoveryGroup {
  label: string;
  buckets: readonly number[];
  /** Weight per bucket; the hidden decks count alike without. */
  weights?: readonly number[];
}

/**
 * Recovery per group and ranking, with paired intervals over trials: the score raw and as displayed against average
 * overlap, and displayed against raw.
 */
export function recoveryOf(results: readonly HiddenResult[], trials: number, groups: readonly RecoveryGroup[], seed: number) {
  const byTrial = Array.from({ length: trials }, (_, t) => results.filter((r) => r.trial === t));
  return RECOVERY_DEPTHS.flatMap((depth) =>
    groups.map((group) => {
      // Per trial, the share of its hidden decks (of this group, at this weighting) that a ranking lists within the depth.
      const perTrial = (ranking: Ranking) =>
        byTrial.map((own) => {
          const inGroup = own.filter((r) => group.buckets.includes(r.bucket));
          const weightOf = (r: HiddenResult) => group.weights?.[r.bucket] ?? 1;
          const total = inGroup.reduce((n, r) => n + weightOf(r), 0);
          return total === 0 ? 0 : inGroup.reduce((n, r) => n + (r.place[ranking] < depth ? weightOf(r) : 0), 0) / total;
        });
      const against = (from: Ranking, to: Ranking) => {
        const d: Interval = bootstrapDifference(
          perTrial(from),
          perTrial(to),
          BOOTSTRAP_RESAMPLES,
          seedFor(seed, BOOTSTRAP_SALT, `${depth}:${group.label}:${from}:${to}`),
        );
        return `${round(d.mean, 3)} [${round(d.low, 3)}, ${round(d.high, 3)}]`;
      };
      return {
        depth,
        decks: group.label,
        ...(Object.fromEntries(RANKINGS.map((ranking) => [ranking, round(average(perTrial(ranking)), 3)])) as Places),
        'raw - overlap': against('average overlap', 'score, raw'),
        'displayed - overlap': against('average overlap', 'displayed'),
        'displayed - raw': against('score, raw', 'displayed'),
      };
    }),
  );
}

/** Compares these sums with the database function's over one collection, so the two can't drift apart unseen. */
async function parity(db: ReservedSql, keys: readonly KeyRows[], catalog: Catalog, held: Held) {
  const [row] = await db<{ value: { pool: [number, number, number, number][]; fits: FunctionFit[] } }[]>`
    select public.serving_collection_commanders(${held.covered}::integer[], 0, 1) as value`;
  const value = row!.value;
  const byId = new Map(keys.map((k) => [k.keyId, k]));
  let worst = 0;
  const differ = (a: number, b: number) => {
    worst = Math.max(worst, Math.abs(a - b) / Math.max(1, Math.abs(a), Math.abs(b)));
  };
  let compared = 0;
  for (const [keyId, , , , deckCount, bands] of value.fits) {
    const key = byId.get(keyId);
    if (!key) continue;
    const mine = fitFromRows(key, catalog.band, held.flags);
    compared++;
    differ(mine.deckCount, deckCount);
    for (const [band, signature, ownedSignature, squares] of bands) {
      differ(mine.signature[band]!, signature);
      differ(mine.ownedSignature[band]!, ownedSignature);
      differ(mine.signatureSquares[band]!, squares);
    }
    differ(
      mine.plays,
      bands.reduce((n, b) => n + b[4], 0),
    );
    differ(
      mine.ownedPlays,
      bands.reduce((n, b) => n + b[5], 0),
    );
  }
  const pool = new Map(held.pool.map((p) => [poolCell(p.identity, p.band), p]));
  for (const [identity, band, cards, owned] of value.pool) {
    differ(pool.get(poolCell(identity, band))?.cards ?? 0, cards);
    differ(pool.get(poolCell(identity, band))?.owned ?? 0, owned);
  }
  return { commanders: compared, inDatabase: value.fits.length, worstRelativeDifference: worst };
}

type FunctionFit = [number, number, number | null, number, number, [number, number, number, number, number, number][]];

interface RealResult {
  size: number;
  /** Every commander with the recommended minimum of decks, owned or not. */
  z: Float64Array;
  share: Float64Array;
  matches: Marked[];
}

function realCollections(keys: readonly KeyRows[], catalog: Catalog, collections: readonly EvalCollection[]): RealResult[] {
  return collections.map((collection) => {
    const held = holdOf(collection.cardIds, catalog);
    return {
      size: held.cards.size,
      ...allScores(keys, catalog, held),
      matches: topMatches(keys, catalog, held),
    };
  });
}

/** Many collections' values in one array. */
function pooled(results: readonly RealResult[], measure: 'z' | 'share'): number[] {
  const all: number[] = [];
  for (const r of results) for (const value of r[measure]) all.push(value);
  return all;
}

export async function evalDiscover({
  collectionsFile,
  trials = DEFAULT_TRIALS,
  seed = DEFAULT_SEED,
}: { collectionsFile?: string; trials?: number; seed?: number } = {}): Promise<void> {
  const started = Date.now();
  const file = collectionsFile ?? path.join(DATA_DIR, 'eval-cache', 'collections-2026-12-15.json');
  const { collections } = loadCollections(file);
  if (collections.length < MIN_COLLECTIONS_PER_GROUP) {
    throw new Error(`eval:discover needs ${MIN_COLLECTIONS_PER_GROUP} or more collections, so no line describes one player.`);
  }
  const sql = connect();
  const corpus = await loadCorpusConfig(sql);
  const db = await reserve(sql);
  try {
    // One snapshot, and nothing this job does can write.
    await db`begin transaction isolation level repeatable read read only`;
    const [scoringRow] = await db<{ value: unknown }[]>`select value from public.app_config where key = 'scoring'`;
    const settings = parseScoringConfig(scoringRow?.value).discover;
    if (!settings) throw new Error('app_config.scoring has no discover settings.');
    const catalog = await loadCards(db);
    const keys = await loadKeys(db, catalog);
    console.log(
      `eval:discover: ${keys.length} commanders with ${EVAL_MIN_DECKS}+ decks, ${keys.reduce((n, k) => n + k.card.length, 0)} card rows ` +
        `(${round((Date.now() - started) / 1000, 1)} s). Configured: floor ${settings.floor}, minShare ${settings.minShare}, minDecks ${settings.minDecks}.`,
    );
    const bulk = weightedSampler(catalog.spells, (id) => Math.sqrt(catalog.rate[id]!));
    // The marks are read over what would ship; the recovery tables keep the lower minimum, the question it answers.
    const listed = keys.filter((k) => k.deckCount >= RECOMMENDED_MIN_DECKS);
    const randomHeld = (size: number, trial: number) => {
      const random = seededRandom(seedFor(seed, RANDOM_SALT, `${size}:${trial}`));
      const owned = new Set(bulk.draw([], size, random));
      for (const key of sample(listed, DECOY_COMMANDERS, random)) for (const id of key.commanders) owned.add(id);
      return holdOf(owned, catalog);
    };

    const check = await parity(db, keys, catalog, randomHeld(RANDOM_SIZES[1], 0));
    console.log(
      `Parity with serving_collection_commanders: ${check.commanders} of ${check.inDatabase} commanders, ` +
        `worst relative difference ${check.worstRelativeDifference.toExponential(1)}.`,
    );
    if (check.worstRelativeDifference > PARITY_TOLERANCE || check.commanders !== check.inDatabase) {
      throw new Error('eval:discover no longer sums what the database function sums: fix the harness before reading it.');
    }

    // Real collections first: the thresholds come from them.
    const real = realCollections(listed, catalog, collections);
    const groups = sizeGroups(
      real.map((r) => r.size),
      SIZE_EDGES,
      MIN_COLLECTIONS_PER_GROUP,
    );
    const inGroup = (g: SizeGroup) => real.filter((r) => r.size >= g.from && r.size < g.to);
    const populations = [{ label: 'all', members: real }, ...groups.map((g) => ({ label: `${g.label} cards`, members: inGroup(g) }))];
    const baseline = (['z', 'share'] as const).flatMap((measure) =>
      populations.map(({ label, members }) => ({
        measure,
        label,
        collections: members.length,
        ...quantiles(pooled(members, measure), [0.5, ...BASELINE_PERCENTILES]),
      })),
    );
    console.log(`\nReal collections: every commander with ${RECOMMENDED_MIN_DECKS}+ decks, owned or not (${listed.length} commanders).`);
    console.table(baseline);

    const overall = { z: pooled(real, 'z'), share: pooled(real, 'share') };
    const at = (q: number): DiscoverSettings => ({ floor: percentile(overall.z, q), minShare: percentile(overall.share, q) });
    const marks = [
      { label: `configured (${settings.floor}, ${settings.minShare})`, settings: { floor: settings.floor, minShare: settings.minShare } },
      ...BASELINE_PERCENTILES.map((q) => ({
        label: `p${q * 100} (${round(at(q).floor, SETTING_PLACES)}, ${round(at(q).minShare, SETTING_PLACES)})`,
        settings: at(q),
      })),
    ];

    const plants = await drawPlants(db, keys, catalog, { trials, seed, excluded: uncountedSources(corpus) });
    const removedByBucket = DECK_BUCKETS.map((_, bucket) => {
      const own = plants.flat().filter((p) => p.bucket === bucket);
      return {
        decks: bucketLabel(bucket),
        hidden: own.length,
        'removed p50': percentile(
          own.map((p) => p.removed.length),
          0.5,
        ),
        'removed p90': percentile(
          own.map((p) => p.removed.length),
          0.9,
        ),
        'with a near-duplicate': round(average(own.map((p) => (p.removed.length > 1 ? 1 : 0))), 3),
        'share of commander p90': round(
          percentile(
            own.map((p) => p.removed.length / keys[p.keyIndex]!.deckCount),
            0.9,
          ),
          3,
        ),
      };
    });
    console.log('\nHidden decks and near-duplicates removed per trial and commander.');
    console.table(removedByBucket);

    const decksIn = DECK_BUCKETS.map((_, b) => keys.reduce((n, k) => n + (bucketOf(k.deckCount) === b ? k.deckCount : 0), 0));
    const deckShares = decksIn.map((n) => n / decksIn.reduce((a, b) => a + b, 0));
    console.log(
      `Share of these commanders' decks by bucket: ${DECK_BUCKETS.map((_, b) => `${bucketLabel(b)} ${round(deckShares[b]!)}`).join(', ')}.`,
    );
    const bucketGroups = (buckets: readonly number[]) => buckets.map((b) => ({ label: bucketLabel(b), buckets: [b] }));
    const atMinimumBuckets = DECK_BUCKETS.flatMap((from, b) => (from >= settings.minDecks ? [b] : []));
    const mainGroups: RecoveryGroup[] = [
      ...bucketGroups(atMinimumBuckets),
      { label: 'all', buckets: atMinimumBuckets },
      { label: 'all, by decks', buckets: atMinimumBuckets, weights: deckShares },
    ];
    // The bucket the minimum leaves out, beside the next one up as its yardstick.
    const lowGroups = bucketGroups([0, 1]);
    console.log(`\nStill in the statistics during leave-out: ${KEPT_IN_STATISTICS}.`);
    const hidden = HELD_SHARES.map((share) => {
      const run = hiddenTrials(keys, catalog, plants, share, { seed, shrinkAlpha: corpus.shrinkAlpha, bulk, settings });
      const main = recoveryOf(
        run.results.filter((r) => r.deckCount >= settings.minDecks).map((r) => ({ ...r, place: r.atMinimum })),
        trials,
        mainGroups,
        seed,
      );
      const low = recoveryOf(
        run.results.map((r) => ({ ...r, place: r.atEvalMinimum })),
        trials,
        lowGroups,
        seed,
      );
      console.log(
        `\nHidden decks, ${share * 100}% of each held: ${run.results.length} decks in ${trials} trials, ` +
          `about ${round(run.cards, 0)} cards and ${round(run.ownedCommanders, 0)} owned commanders a trial.`,
      );
      console.log(`Main comparison: every method over commanders with ${settings.minDecks}+ decks (the configured minimum).`);
      console.table(main);
      console.log(`Below the minimum, for minDecks only: every method over commanders with ${EVAL_MIN_DECKS}+ decks.`);
      console.table(low);
      return { share, cards: run.cards, ownedCommanders: run.ownedCommanders, main, low, results: run.results };
    });

    // Only the decks whose commander the minimum lists.
    const listedHidden = hidden.map((h) => ({ held: h.share, results: h.results.filter((r) => r.deckCount >= RECOMMENDED_MIN_DECKS) }));
    const passing = marks.map((mark) => ({
      'mark (floor, minShare)': mark.label,
      ...Object.fromEntries(
        listedHidden.map((h) => [
          `${h.held * 100}% held`,
          round(average(h.results.map((r) => (standsOut(r.match, mark.settings) ? 1 : 0))), 3),
        ]),
      ),
    }));
    console.log(`\nShare of hidden decks (commanders with ${RECOMMENDED_MIN_DECKS}+ decks) each mark passes.`);
    console.table(passing);

    const matches = real.flatMap((r) => r.matches);
    const standing = marks.map((mark) => {
      const countsOf = (members: readonly RealResult[]) => members.map((r) => r.matches.filter((m) => standsOut(m, mark.settings)).length);
      const counts = countsOf(real);
      return {
        'mark (floor, minShare)': mark.label,
        p10: percentile(counts, 0.1),
        median: percentile(counts, 0.5),
        p90: percentile(counts, 0.9),
        'collections with none': round(average(counts.map((n) => (n === 0 ? 1 : 0))), 3),
        ...Object.fromEntries(groups.map((g) => [`median ${g.label}`, percentile(countsOf(inGroup(g)), 0.5)])),
      };
    });
    console.log(`\nReal collections: owned commanders of the top ${DISCOVER_MATCHES} that stand out.`);
    console.table(standing);

    const quality = marks.flatMap((mark) =>
      [true, false].map((marked) => {
        const some = matches.filter((m) => standsOut(m, mark.settings) === marked);
        return {
          'mark (floor, minShare)': mark.label,
          matches: marked ? 'marked' : 'unmarked',
          n: some.length,
          ...quantiles(
            some.map((m) => ownedShare(m.fit)),
            [0.1, 0.5, 0.9],
          ),
          'owned cards p50': percentile(
            some.map((m) => averageDeckOwned(m.fit).owned),
            0.5,
          ),
        };
      }),
    );
    console.log('\nReal collections: share of an average deck owned, by match.');
    console.table(quality);

    const random = RANDOM_SIZES.map((size) => ({
      size,
      tops: Array.from({ length: RANDOM_TRIALS }, (_, trial) => topMatches(listed, catalog, randomHeld(size, trial))),
    }));
    const noDeck = random.flatMap(({ size, tops }) =>
      marks.map((mark) => {
        const counts = tops.map((top) => top.filter((m) => standsOut(m, mark.settings)).length);
        return {
          cards: size,
          'mark (floor, minShare)': mark.label,
          p10: percentile(counts, 0.1),
          median: percentile(counts, 0.5),
          p90: percentile(counts, 0.9),
        };
      }),
    );
    console.log(`\nNo deck: random cards and ${DECOY_COMMANDERS} random commanders; of the top ${DISCOVER_MATCHES}, those that stand out.`);
    console.table(noDeck);

    const proposed = at(PROPOSED_PERCENTILE);
    const recommended = {
      floor: round(proposed.floor, SETTING_PLACES),
      minShare: round(proposed.minShare, SETTING_PLACES),
      minDecks: RECOMMENDED_MIN_DECKS,
    };
    const differs = (['floor', 'minShare', 'minDecks'] as const).filter(
      (name) => round(settings[name], SETTING_PLACES) !== recommended[name],
    );

    /** A top-`depth` rate of one group at each held share, as "half built / mostly built". */
    const rateAt = (table: 'main' | 'low', group: string, ranking: Ranking, depth: number = RECOVERY_DEPTHS[1]) =>
      hidden.map((h) => h[table].find((row) => row.decks === group && row.depth === depth)![ranking]);
    const biggest = bucketLabel(DECK_BUCKETS.length - 1);
    const largestSize = RANDOM_SIZES[RANDOM_SIZES.length - 1]!;
    const largestMarked = random.find((r) => r.size === largestSize)!.tops.map((top) => top.filter((m) => standsOut(m, proposed)).length);
    const heldLabel = `(${HELD_SHARES.map((s) => `${s * 100}%`).join(' / ')} held)`;
    const limits = [
      `commanders with ${biggest} decks, top ${RECOVERY_DEPTHS[1]}: the score finds ` +
        `${rateAt('main', biggest, 'score, raw').join(' / ')} of hidden decks (displayed ${rateAt('main', biggest, 'displayed').join(' / ')}), ` +
        `average overlap ${rateAt('main', biggest, 'average overlap').join(' / ')} ${heldLabel}.`,
      `a random pile of ${largestSize} cards has a median ${percentile(largestMarked, 0.5)} of its top ${DISCOVER_MATCHES} marked at the recommended settings.`,
    ];
    const displayed = RECOVERY_DEPTHS.map((depth) => {
      const raw = rateAt('main', 'all', 'score, raw', depth);
      const shown = rateAt('main', 'all', 'displayed', depth);
      const lower = HELD_SHARES.filter((_, i) => shown[i]! < raw[i]!).map((share) => `${share * 100}%`);
      const verdict = lower.length ? `LESS than raw at ${lower.join(' and ')} held` : 'no less than raw';
      return `top ${depth} ${verdict} (displayed ${shown.join(' / ')}, raw ${raw.join(' / ')})`;
    });

    await db`commit`;
    const dir = path.join(DATA_DIR, 'reports');
    mkdirSync(dir, { recursive: true });
    const out = path.join(dir, `eval-discover-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
    writeFileSync(
      out,
      JSON.stringify(
        {
          takenAt: new Date().toISOString(),
          seed,
          trials,
          settings,
          recoveryMinDecks: EVAL_MIN_DECKS,
          nearDuplicateJaccard: NEAR_DUPLICATE_JACCARD,
          parity: check,
          removed: removedByBucket,
          keptInStatistics: KEPT_IN_STATISTICS,
          hidden: hidden.map(({ results: _results, ...rest }) => rest),
          passing,
          real: { collections: real.length, baseline, standing, quality },
          noDeck,
          limits,
          displayedAgainstRaw: displayed,
          recommended,
          differsFromConfigured: differs,
        },
        null,
        2,
      ),
    );
    console.log(
      `\neval:discover: written to ${out} in ${round((Date.now() - started) / 1000, 1)} s, ` +
        `memory ${round(process.memoryUsage.rss() / BYTES_PER_MB, 0)} MB.`,
    );
    console.log(`\nDisplayed order against the raw ranking ${heldLabel}: ${displayed.join('; ')}.`);
    for (const limit of limits) console.log(`Known limit: ${limit}`);
    const configured = differs.length
      ? `DIFFERS from configured: ${differs.map((name) => `${name} is ${settings[name]}`).join(', ')}`
      : 'matches the configured values';
    console.log(
      `Recommended app_config.scoring.discover: floor ${recommended.floor}, minShare ${recommended.minShare}, minDecks ${recommended.minDecks}; ` +
        `${configured}. Rule: a match stands out when its z and its owned share of an average deck each beat ${PROPOSED_PERCENTILE * 100}% of the ` +
        `${listed.length} commanders with ${recommended.minDecks}+ decks scored against ${real.length} real collections; minDecks because top-${RECOVERY_DEPTHS[1]} ` +
        `recovery is ${rateAt('low', bucketLabel(0), 'score, raw').join(' / ')} at ${bucketLabel(0)} decks against ` +
        `${rateAt('low', bucketLabel(1), 'score, raw').join(' / ')} at ${bucketLabel(1)}, both among ${EVAL_MIN_DECKS}+.`,
    );
  } finally {
    db.release();
    await sql.end();
  }
}
