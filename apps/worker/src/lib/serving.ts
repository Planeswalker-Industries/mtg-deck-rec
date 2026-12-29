import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import {
  curveBucket,
  isFrontLand,
  parseCorpusSettings,
  parseScoringConfig,
  type BaselineCounts,
  type CardFacts,
  type CorpusKey,
  type CorpusSettings,
  type EdhrecListing,
  type EdhrecPage,
  type ScoringConfig,
} from '@mtg/core/scoring';
import { BRACKET_BANDS } from '@mtg/core/commander';
import type { ReservedSql, Sql } from './db';

/** What the precompute worker reads to build the serving tables (T055). */

/** Rows read from commander_card_stats per round trip. */
const STATS_CURSOR_ROWS = 20_000;
/** Keys read at once where a row is a whole key: up to 9,000 cards each. */
const KEYS_CURSOR_ROWS = 50;
/** commander_card_stats.eligible_decks is null on rows from before release-aware counting. */
const NO_ELIGIBLE_COUNT = -1;
/** commander_card_stats.band_decks_with is null on rows the precompute hasn't filled since T114. */
export const NO_BAND_COUNT = -1;
/** COPY rows are sent in chunks of about this many characters. */
const COPY_CHUNK_CHARS = 1 << 16;

/** One key's commander_card_stats rows, as parallel arrays (a million and a half rows don't fit as objects). */
/**
 * JSON with every object's keys sorted, for comparing settings with what was stored: key order doesn't survive a round
 * trip through jsonb, so a plain JSON.stringify of the two never matches.
 */
export const canonicalJson = (value: unknown): string =>
  JSON.stringify(value, (_key, v: unknown) =>
    v && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : v,
  );

export interface KeyRows {
  cardIds: Int32Array;
  decksWith: Int32Array;
  /** NO_ELIGIBLE_COUNT where the row has none. */
  eligible: Int32Array;
  /**
   * Band counts, BRACKET_BANDS.length per row in its order ([low, mid, high, cedh]); NO_BAND_COUNT throughout where the
   * row has none. A row written before the cedh group (T139) reads as no cEDH decks.
   */
  bands: Int32Array;
}

export const eligibleAt = (rows: KeyRows, i: number): number | null => {
  const n = rows.eligible[i] ?? NO_ELIGIBLE_COUNT;
  return n === NO_ELIGIBLE_COUNT ? null : n;
};

/** app_config.corpus's scoring settings (required). */
export async function loadServingSettings(sql: Sql): Promise<CorpusSettings> {
  const [row] = await sql<{ value: unknown }[]>`select value from public.app_config where key = 'corpus'`;
  return parseCorpusSettings(row?.value);
}

/** A commander's (or pair's) EDHREC page as the prior reads it: its size, its floor, and the cards it lists. */
export interface PageRows {
  page: EdhrecPage;
  listings: Map<number, EdhrecListing>;
}

/** What the corpus holds of EDHREC, beside what its collation wrote. */
export interface EdhrecRecord {
  /** The fetch (sync_runs id) the pages were collated from; null before the first collation. */
  fetchRunId: number | null;
  /** What that collation wrote, recorded in its own transaction; null when there is no such record. */
  wrote: { pages: number; listings: number } | null;
  holds: { pages: number; listings: number };
}

export async function loadEdhrecRecord(sql: Sql): Promise<EdhrecRecord> {
  const [row] = await sql<
    { fetch_run_id: string | null; pages: number | null; listings: number | null; held_pages: number; held_listings: number }[]
  >`
    select s.fetch_run_id::text, s.pages, s.listings,
           (select count(*)::int from corpus.edhrec_commanders) as held_pages,
           (select count(*)::int from corpus.edhrec_commander_cards) as held_listings
    from (select 1) one
    left join corpus.collate_state s on s.source = 'edhrec'
  `;
  return {
    fetchRunId: row?.fetch_run_id ? Number(row.fetch_run_id) : null,
    wrote: row && row.pages !== null && row.listings !== null ? { pages: row.pages, listings: row.listings } : null,
    holds: { pages: row?.held_pages ?? 0, listings: row?.held_listings ?? 0 },
  };
}

/** Why the pages the corpus holds can't be trusted to be whole, in words; null when they can, or when there are none yet. */
export function edhrecGap({ fetchRunId, wrote, holds }: EdhrecRecord): string | null {
  if (fetchRunId === null && !wrote && holds.pages === 0 && holds.listings === 0) return null;
  if (!wrote) return `no record of what the collation of its ${holds.pages} pages wrote`;
  if (holds.pages !== wrote.pages) return `${holds.pages} pages where the collation wrote ${wrote.pages}`;
  if (holds.listings !== wrote.listings) return `${holds.listings} listings where the collation wrote ${wrote.listings}`;
  return null;
}

/** EDHREC's pages aren't whole. Trying again with fewer commanders can't help: the next collation writes them again. */
export class IncompleteSourceError extends Error {
  constructor(gap: string) {
    super(`EDHREC's pages can't be read: ${gap}. The next collation writes them again (\`cli collate --only edhrec\` does it now).`);
  }
}

/** The pages that list a card we know, by commander cards ('c1:c2', c2 0 for one). A page that lists none counts as no page. */
export type EdhrecHeaders = Map<string, { id: number; deckCount: number; listedFloor: number | null }>;

/**
 * EDHREC's page list, once the corpus is proven to hold what its collation wrote. Always throws when it doesn't
 * (`edhrecGap`), a forced run's included: scores worked out without part of the prior look like real changes and would be
 * written over good ones. Call it and `loadEdhrecPages` inside one `fromOneMoment`. Nothing is kept between passes, so no
 * copy can go stale.
 */
export async function loadEdhrecHeaders(sql: Sql): Promise<{ fetchRunId: number | null; headers: EdhrecHeaders }> {
  const record = await loadEdhrecRecord(sql);
  const gap = edhrecGap(record);
  if (gap) throw new IncompleteSourceError(gap);
  const rows = await sql<{ id: number; commander_1: number; commander_2: number; deck_count: number; listed_floor: number | null }[]>`
    select e.id, e.commander_1, coalesce(e.commander_2, 0) as commander_2, e.deck_count, e.listed_floor
    from corpus.edhrec_commanders e
    where exists (select 1 from corpus.edhrec_commander_cards c where c.edhrec_commander_id = e.id)
  `;
  return {
    fetchRunId: record.fetchRunId,
    headers: new Map(
      rows.map((r) => [`${r.commander_1}:${r.commander_2}`, { id: r.id, deckCount: r.deck_count, listedFloor: r.listed_floor }]),
    ),
  };
}

/**
 * The pages of these commander sets with their listings, or of every page without `keys`. The whole set is 1.8 million
 * rows that change once a week, so a pass over a few commanders asks for theirs alone. The floor is the page's
 * listed_floor, or its lowest listed rate where the collator hasn't filled that in yet.
 */
export async function loadEdhrecPages(sql: Sql, headers: EdhrecHeaders, keys?: readonly string[]): Promise<Map<string, PageRows>> {
  const pages = new Map<string, PageRows>();
  const byId = new Map<number, PageRows>();
  for (const key of keys ?? headers.keys()) {
    const header = headers.get(key);
    if (!header) continue;
    const page: PageRows = {
      page: { deckCount: header.deckCount, floor: header.listedFloor ?? Number.POSITIVE_INFINITY },
      listings: new Map(),
    };
    pages.set(key, page);
    byId.set(header.id, page);
  }
  if (byId.size === 0) return pages;
  const cursor = sql<{ edhrec_commander_id: number; card_id: number; decks_with: number; potential_decks: number }[]>`
    select edhrec_commander_id, card_id, decks_with, potential_decks from corpus.edhrec_commander_cards
    ${keys ? sql`where edhrec_commander_id = any (${[...byId.keys()]}::int[])` : sql``}
  `.cursor(STATS_CURSOR_ROWS);
  for await (const rows of cursor) {
    for (const r of rows)
      byId
        .get(r.edhrec_commander_id)
        ?.listings.set(r.card_id, { rate: r.decks_with / Math.max(r.potential_decks, 1), potentialDecks: r.potential_decks });
  }
  for (const [key, page] of pages) {
    if (headers.get(key)?.listedFloor !== null) continue;
    for (const { rate } of page.listings.values()) page.page.floor = Math.min(page.page.floor, rate);
  }
  return pages;
}

/** Each card's mana value and whether its front face is a land, for curve profiles (T062). */
export interface CardShape {
  manaValue: number;
  isLand: boolean;
}

export async function loadCardShapes(sql: Sql): Promise<Map<number, CardShape>> {
  const rows = await sql<{ id: number; mana_value: number; type_line: string }[]>`
    select id, mana_value::double precision as mana_value, type_line from public.cards where deleted_at is null
  `;
  return new Map(rows.map((r) => [r.id, { manaValue: r.mana_value, isLand: isFrontLand(r.type_line) }]));
}

/** Two places: the profiles are averages of card counts. */
const round2 = (n: number) => Math.round(n * 100) / 100;

/**
 * EDHREC's role and curve profiles for a page (T062): the summed inclusion of its listed cards in each tracked role and,
 * for nonland cards, at each mana value bucket. Summed inclusion is the expected number of such cards per deck; pages
 * are trimmed, so it runs a little under.
 */
export function edhrecProfiles(
  page: PageRows,
  rolesByCard: ReadonlyMap<number, readonly string[]>,
  shapes: ReadonlyMap<number, CardShape>,
): { roles: Record<string, number>; curve: Record<string, number> } {
  const roles: Record<string, number> = {};
  const curve: Record<string, number> = {};
  for (const [cardId, listing] of page.listings) {
    for (const role of rolesByCard.get(cardId) ?? []) roles[role] = (roles[role] ?? 0) + listing.rate;
    const shape = shapes.get(cardId);
    if (shape && !shape.isLand) {
      const bucket = curveBucket(shape.manaValue);
      curve[bucket] = (curve[bucket] ?? 0) + listing.rate;
    }
  }
  const rounded = (profile: Record<string, number>) =>
    Object.fromEntries(
      Object.entries(profile)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([k, v]) => [k, round2(v)]),
    );
  return { roles: rounded(roles), curve: rounded(curve) };
}

/** app_config.scoring (required): the weights and thresholds the stored scores are computed with. */
export async function loadScoringConfig(sql: Sql): Promise<ScoringConfig> {
  const [row] = await sql<{ value: unknown }[]>`select value from public.app_config where key = 'scoring'`;
  return parseScoringConfig(row?.value);
}

/** Every commander key, with its decks when it has any (a key whose decks are gone keeps its page row). */
export interface KeyRow extends CorpusKey {
  /** Whether either commander can take a partner (partner, friends forever, a background, ...). */
  partners: boolean;
}

export async function loadKeys(sql: Sql): Promise<KeyRow[]> {
  const rows = await sql<
    {
      id: number;
      commander_1: number;
      commander_2: number | null;
      color_identity: number;
      deck_count: number | null;
      deck_months: Record<string, number> | null;
      partners: boolean;
    }[]
  >`
    select k.id, k.commander_1, k.commander_2, k.color_identity, s.deck_count, s.deck_months,
           (c1.partner_kind is not null or c2.partner_kind is not null) as partners
    from public.commander_keys k
    left join public.commander_stats s on s.commander_key_id = k.id
    join public.cards c1 on c1.id = k.commander_1
    left join public.cards c2 on c2.id = k.commander_2
    order by k.id
  `;
  return rows.map((r) => ({
    id: r.id,
    commander1: r.commander_1,
    commander2: r.commander_2,
    identity: r.color_identity,
    deckCount: r.deck_count ?? 0,
    deckMonths: r.deck_months ?? {},
    partners: r.partners,
  }));
}

/** A key's stats as one row: its cards by id, and each count in that same order, which every aggregate asks for itself. */
type KeyArrays = { commander_key_id: number; card_ids: number[]; decks_with: number[]; eligible: number[] } & Record<
  `band_${number}`,
  number[]
>;

const keyRowsOf = (r: KeyArrays): KeyRows => {
  const bands = new Int32Array(r.card_ids.length * BRACKET_BANDS.length);
  BRACKET_BANDS.forEach((_, b) => (r[`band_${b}`] ?? []).forEach((n, i) => (bands[i * BRACKET_BANDS.length + b] = n)));
  return { cardIds: Int32Array.from(r.card_ids), decksWith: Int32Array.from(r.decks_with), eligible: Int32Array.from(r.eligible), bands };
};

/**
 * commander_card_stats, grouped by key. A few keys come grouped by Postgres, which sends half the bytes of a row a card. Every key at once stays a row a card: grouping those reads the table through its
 * index, two to four times as long as reading it straight through (2026-12-29).
 */
export async function loadKeyRows(sql: Sql | ReservedSql, keyIds?: readonly number[]): Promise<Map<number, KeyRows>> {
  if (keyIds) {
    const read = new Map<number, KeyRows>();
    const cursor = sql<KeyArrays[]>`
      select commander_key_id, array_agg(card_id order by card_id) as card_ids, array_agg(decks_with order by card_id) as decks_with,
             array_agg(coalesce(eligible_decks, ${NO_ELIGIBLE_COUNT}::int) order by card_id) as eligible
             ${BRACKET_BANDS.map(
               (_, b) => sql`, array_agg(case when band_decks_with is null then ${NO_BAND_COUNT}::int
                                              else coalesce(band_decks_with[${b + 1}::int], 0) end order by card_id) as ${sql(`band_${b}`)}`,
             )}
      from public.commander_card_stats
      where commander_key_id = any (${keyIds as number[]}::int[])
      group by commander_key_id
    `.cursor(KEYS_CURSOR_ROWS);
    for await (const rows of cursor) for (const r of rows) read.set(r.commander_key_id, keyRowsOf(r));
    return read;
  }
  const grouped = new Map<number, { cardIds: number[]; decksWith: number[]; eligible: number[]; bands: number[] }>();
  const cursor = sql<
    { commander_key_id: number; card_id: number; decks_with: number; eligible_decks: number | null; band_decks_with: number[] | null }[]
  >`
    select commander_key_id, card_id, decks_with, eligible_decks, band_decks_with from public.commander_card_stats
  `.cursor(STATS_CURSOR_ROWS);
  for await (const rows of cursor) {
    for (const r of rows) {
      let key = grouped.get(r.commander_key_id);
      if (!key) {
        key = { cardIds: [], decksWith: [], eligible: [], bands: [] };
        grouped.set(r.commander_key_id, key);
      }
      key.cardIds.push(r.card_id);
      key.decksWith.push(r.decks_with);
      key.eligible.push(r.eligible_decks ?? NO_ELIGIBLE_COUNT);
      const bands = r.band_decks_with;
      for (let b = 0; b < BRACKET_BANDS.length; b++) key.bands.push(bands ? (bands[b] ?? 0) : NO_BAND_COUNT);
    }
  }
  return new Map(
    [...grouped].map(([id, k]) => [
      id,
      {
        cardIds: Int32Array.from(k.cardIds),
        decksWith: Int32Array.from(k.decksWith),
        eligible: Int32Array.from(k.eligible),
        bands: Int32Array.from(k.bands),
      },
    ]),
  );
}

/** card_global_stats: each card's baseline. */
export async function loadBaselines(sql: Sql): Promise<Map<number, BaselineCounts>> {
  const rows = await sql<{ card_id: number; decks_with: number; eligible_decks: number; rate: number }[]>`
    select card_id, decks_with, eligible_decks, rate from public.card_global_stats
  `;
  return new Map(rows.map((r) => [r.card_id, { rate: r.rate, decksWith: r.decks_with, eligibleDecks: r.eligible_decks }]));
}

/** Colours and release month of every card, live or not: a deck can still hold a card the catalog has since dropped. */
export async function loadCardFacts(sql: Sql): Promise<Map<number, CardFacts>> {
  const rows = await sql<{ id: number; color_identity: number; release_month: string | null }[]>`
    -- First printing, not cards.released_at: Oracle Cards dates a card by its representative (often latest) printing.
    select c.id, c.color_identity, to_char(coalesce(st.first_printed_at, c.released_at), 'YYYY-MM') as release_month
    from public.cards c
    left join public.card_stats st on st.card_id = c.id
  `;
  return new Map(rows.map((r) => [r.id, { identity: r.color_identity, releaseMonth: r.release_month }]));
}

/**
 * app_config.precompute.pairPoolDepth: how many of a derived pair's pool cards are stored (T070). Absent or 0 means no
 * pair is derived, which is also how the worker behaves against a database the migration hasn't reached.
 */
export async function loadPairPoolDepth(sql: Sql): Promise<number> {
  const [row] = await sql<{ depth: number | null }[]>`
    select (value ->> 'pairPoolDepth')::integer as depth from public.app_config where key = 'precompute'
  `;
  return Math.max(row?.depth ?? 0, 0);
}

/** The cards an add pool may hold, under the filters every pool read applies (cards_rec_pool): name and colours by id. */
export async function loadPoolCards(sql: Sql): Promise<Map<number, { name: string; identity: number }>> {
  const rows = await sql<{ id: number; name: string; color_identity: number }[]>`
    select c.id, c.name, c.color_identity from public.cards c
    where c.deleted_at is null and c.legal_commander = 'legal' and not c.is_basic_land
  `;
  return new Map(rows.map((r) => [r.id, { name: r.name, identity: r.color_identity }]));
}

/** corpus_identity_stats: decks per month for each colour identity. */
export async function loadIdentityMonths(sql: Sql): Promise<Map<number, Record<string, number>>> {
  const rows = await sql<{ color_identity: number; deck_months: Record<string, number> }[]>`
    select color_identity, deck_months from public.corpus_identity_stats
  `;
  return new Map(rows.map((r) => [r.color_identity, r.deck_months]));
}

/** A value for a COPY text row: \N for null, everything else as text with its specials escaped. */
function copyField(value: number | string | boolean | null): string {
  if (value === null) return '\\N';
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : '\\N';
  if (typeof value === 'boolean') return value ? 't' : 'f';
  return value.replace(/\\/g, '\\\\').replace(/\t/g, '\\t').replace(/\n/g, '\\n').replace(/\r/g, '\\r');
}

/**
 * Streams rows into a table with COPY: millions of rows in seconds, where multi-row inserts take minutes. `table` and
 * `columns` are written into the statement, so they must be code, never input.
 */
export async function copyRows(
  db: ReservedSql,
  table: string,
  columns: readonly string[],
  rows: Iterable<readonly (number | string | boolean | null)[]>,
): Promise<number> {
  let count = 0;
  // Lines go out in chunks: one write per row would cost a stream round per row.
  const lines = (function* () {
    let chunk = '';
    for (const row of rows) {
      count++;
      chunk += `${row.map(copyField).join('\t')}\n`;
      if (chunk.length >= COPY_CHUNK_CHARS) {
        yield chunk;
        chunk = '';
      }
    }
    if (chunk.length > 0) yield chunk;
  })();
  const query = db.unsafe(`copy ${table} (${columns.join(', ')}) from stdin`);
  // postgres.js 3.4 never settles a COPY the server rejects (a NULL in a not-null column, say): the error arrives after
  // the query promise has resolved to the stream, and the stream's final callback is never called, so the pipeline
  // waits forever (T094). The rejection still reaches the query's own reject, which is caught here.
  const failed = new Promise<never>((_, reject) => {
    const pending = query as unknown as { reject: (err: unknown) => unknown };
    const original = pending.reject;
    pending.reject = (err: unknown) => {
      reject(err instanceof Error ? err : new Error(String(err)));
      return original(err);
    };
  });
  failed.catch(() => {});
  const writable = await query.writable();
  await Promise.race([pipeline(Readable.from(lines), writable), failed]);
  return count;
}
