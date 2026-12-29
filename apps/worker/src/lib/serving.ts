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
import { reserve, type ReservedSql, type Sql } from './db';

/** What the precompute worker reads to build the serving tables (T055). */

/** Rows read from commander_card_stats per round trip. */
const STATS_CURSOR_ROWS = 20_000;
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
export async function loadServingSettings(sql: Sql | ReservedSql): Promise<CorpusSettings> {
  const [row] = await sql<{ value: unknown }[]>`select value from public.app_config where key = 'corpus'`;
  return parseCorpusSettings(row?.value);
}

/** A commander's (or pair's) EDHREC page as the prior reads it: its size, its floor, and the cards it lists. */
export interface PageRows {
  page: EdhrecPage;
  listings: Map<number, EdhrecListing>;
}

/** Which EDHREC collation the corpus holds. The collator moves it in the transaction that writes the pages. */
export interface EdhrecVersion {
  /** The fetch (sync_runs id) it was collated from. */
  fetchRunId: number;
  collatedAt: Date;
}

/** EDHREC's pages without their listings, and what the collation that wrote them counted. */
export interface EdhrecSnapshot {
  /** Null before the first collation. */
  version: EdhrecVersion | null;
  /** By commander cards ('c1:c2', c2 0 for one). */
  headers: Map<string, { id: number; deckCount: number; listedFloor: number | null }>;
  /** Null when that run's counts were never recorded (it stopped after its commit). */
  expected: { pages: number; listings: number } | null;
}

/**
 * EDHREC's page list and its version. Read it and the listings in one snapshot transaction (`readSnapshot`), or a
 * collation between the two could mix versions. Nothing is kept between passes, so no copy can go stale.
 */
export async function loadEdhrecSnapshot(sql: Sql | ReservedSql): Promise<EdhrecSnapshot> {
  const [[state], rows] = await Promise.all([
    sql<{ fetch_run_id: string; collated_at: Date; pages: number | null; listings: number | null }[]>`
      select s.fetch_run_id::text, s.collated_at, r.pages, r.listings
      from corpus.collate_state s
      left join lateral (
        select (r.metrics ->> 'edhrec.commanders')::int as pages, (r.metrics ->> 'edhrec.cardRows')::int as listings
        from public.sync_runs r
        where r.job = 'corpus_collate' and r.metrics ? 'edhrec.cardRows' and s.collated_at between r.started_at and r.finished_at
        order by r.id desc limit 1
      ) r on true
      where s.source = 'edhrec'
    `,
    sql<{ id: number; commander_1: number; commander_2: number; deck_count: number; listed_floor: number | null }[]>`
      select id, commander_1, coalesce(commander_2, 0) as commander_2, deck_count, listed_floor from corpus.edhrec_commanders
    `,
  ]);
  return {
    version: state ? { fetchRunId: Number(state.fetch_run_id), collatedAt: state.collated_at } : null,
    headers: new Map(
      rows.map((r) => [`${r.commander_1}:${r.commander_2}`, { id: r.id, deckCount: r.deck_count, listedFloor: r.listed_floor }]),
    ),
    expected: state && state.pages !== null && state.listings !== null ? { pages: state.pages, listings: state.listings } : null,
  };
}

/** A source the corpus doesn't hold whole. Trying again with fewer commanders can't help; writing it again does. */
export class IncompleteSourceError extends Error {}

/**
 * What is wrong with the pages the corpus holds, in words; null when they are what their collation wrote. `listings` is
 * the corpus's whole count.
 */
export function edhrecGap({ expected, headers, version }: EdhrecSnapshot, listings: number): string | null {
  if (headers.size > 0 && !version) return `${headers.size} pages with no collation on record`;
  if (!expected) return null;
  if (headers.size !== expected.pages) return `${headers.size} pages where the collation wrote ${expected.pages}`;
  if (listings !== expected.listings) return `${listings} listings where the collation wrote ${expected.listings}`;
  return null;
}

/**
 * The pages of these commander sets with their listings, or of every page without `keys`. The whole set is 1.8 million
 * rows that change once a week, so a pass over a few commanders asks for theirs alone. The floor is the page's
 * listed_floor, or its lowest listed rate where the collator hasn't filled that in yet.
 *
 * Throws when the corpus doesn't hold what its collation wrote (`edhrecGap`): scores worked out without part of the prior
 * look like real changes and would be written over good ones. `acceptGap` (a forced run) logs it instead. A pass
 * over a few commanders has the database count the rest. A page none of whose cards resolved is left out, as if EDHREC
 * had none.
 */
export async function loadEdhrecPages(
  sql: Sql | ReservedSql,
  { snapshot: given, keys, acceptGap = false }: { snapshot?: EdhrecSnapshot; keys?: readonly string[]; acceptGap?: boolean } = {},
): Promise<Map<string, PageRows>> {
  const snapshot = given ?? (await loadEdhrecSnapshot(sql));
  const wanted = keys ? keys.filter((key) => snapshot.headers.has(key)) : [...snapshot.headers.keys()];
  const pages = new Map<string, PageRows>();
  const byId = new Map<number, PageRows>();
  for (const key of wanted) {
    const header = snapshot.headers.get(key);
    if (!header) continue;
    const page = {
      page: { deckCount: header.deckCount, floor: header.listedFloor ?? Number.POSITIVE_INFINITY },
      listings: new Map(),
    } satisfies PageRows;
    pages.set(key, page);
    byId.set(header.id, page);
  }
  const floorless = new Set(wanted.flatMap((key) => (snapshot.headers.get(key)?.listedFloor === null ? [key] : [])));
  let listings = 0;
  if (byId.size > 0) {
    const cursor = sql<{ edhrec_commander_id: number; card_id: number; decks_with: number; potential_decks: number }[]>`
      select edhrec_commander_id, card_id, decks_with, potential_decks from corpus.edhrec_commander_cards
      ${keys ? sql`where edhrec_commander_id = any (${[...byId.keys()]}::int[])` : sql``}
    `.cursor(STATS_CURSOR_ROWS);
    for await (const rows of cursor) {
      for (const r of rows) {
        listings++;
        byId
          .get(r.edhrec_commander_id)
          ?.listings.set(r.card_id, { rate: r.decks_with / Math.max(r.potential_decks, 1), potentialDecks: r.potential_decks });
      }
    }
  }
  for (const key of floorless) {
    const page = pages.get(key);
    if (page) for (const { rate } of page.listings.values()) page.page.floor = Math.min(page.page.floor, rate);
  }
  if (keys && snapshot.expected) {
    const [row] = await sql<{ n: number }[]>`select count(*)::int as n from corpus.edhrec_commander_cards`;
    listings = row?.n ?? 0;
  }
  const gap = edhrecGap(snapshot, listings);
  if (gap) {
    const message = `EDHREC's pages are incomplete: ${gap}`;
    if (!acceptGap)
      throw new IncompleteSourceError(`${message}. Nothing was scored; \`cli collate --only edhrec --force\` writes them again.`);
    console.warn(`${message}; going on because the run is forced.`);
  }
  for (const [key, page] of pages) if (page.listings.size === 0) pages.delete(key);
  return pages;
}

/**
 * Runs `read` over one unchanging picture of the database: a pass's inputs come from several tables the syncs and the
 * collator write, and must all be from the same moment.
 */
export async function readSnapshot<T>(sql: Sql, read: (db: ReservedSql) => Promise<T>): Promise<T> {
  const db = await reserve(sql);
  try {
    await db`begin isolation level repeatable read read only`;
    try {
      const value = await read(db);
      await db`commit`;
      return value;
    } catch (err) {
      await db`rollback`.catch(() => {});
      throw err;
    }
  } finally {
    db.release();
  }
}

/** Each card's mana value and whether its front face is a land, for curve profiles (T062). */
export interface CardShape {
  manaValue: number;
  isLand: boolean;
}

export async function loadCardShapes(sql: Sql | ReservedSql): Promise<Map<number, CardShape>> {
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
export async function loadScoringConfig(sql: Sql | ReservedSql): Promise<ScoringConfig> {
  const [row] = await sql<{ value: unknown }[]>`select value from public.app_config where key = 'scoring'`;
  return parseScoringConfig(row?.value);
}

/** Every commander key, with its decks when it has any (a key whose decks are gone keeps its page row). */
export interface KeyRow extends CorpusKey {
  /** Whether either commander can take a partner (partner, friends forever, a background, ...). */
  partners: boolean;
}

export async function loadKeys(sql: Sql | ReservedSql): Promise<KeyRow[]> {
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

/** commander_card_stats, grouped by key. */
export async function loadKeyRows(sql: Sql | ReservedSql, keyIds?: readonly number[]): Promise<Map<number, KeyRows>> {
  type StatsRow = {
    commander_key_id: number;
    card_id: number;
    decks_with: number;
    eligible_decks: number | null;
    band_decks_with: number[] | null;
  };
  const grouped = new Map<number, { cardIds: number[]; decksWith: number[]; eligible: number[]; bands: number[] }>();
  const cursor = (
    keyIds
      ? sql<StatsRow[]>`
          select commander_key_id, card_id, decks_with, eligible_decks, band_decks_with from public.commander_card_stats
          where commander_key_id = any (${keyIds as number[]}::int[])
        `
      : sql<StatsRow[]>`
          select commander_key_id, card_id, decks_with, eligible_decks, band_decks_with from public.commander_card_stats
        `
  ).cursor(STATS_CURSOR_ROWS);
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
export async function loadBaselines(sql: Sql | ReservedSql): Promise<Map<number, BaselineCounts>> {
  const rows = await sql<{ card_id: number; decks_with: number; eligible_decks: number; rate: number }[]>`
    select card_id, decks_with, eligible_decks, rate from public.card_global_stats
  `;
  return new Map(rows.map((r) => [r.card_id, { rate: r.rate, decksWith: r.decks_with, eligibleDecks: r.eligible_decks }]));
}

/** Colours and release month of every card, live or not: a deck can still hold a card the catalog has since dropped. */
export async function loadCardFacts(sql: Sql | ReservedSql): Promise<Map<number, CardFacts>> {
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
export async function loadPairPoolDepth(sql: Sql | ReservedSql): Promise<number> {
  const [row] = await sql<{ depth: number | null }[]>`
    select (value ->> 'pairPoolDepth')::integer as depth from public.app_config where key = 'precompute'
  `;
  return Math.max(row?.depth ?? 0, 0);
}

/** The cards an add pool may hold, under the filters every pool read applies (cards_rec_pool): name and colours by id. */
export async function loadPoolCards(sql: Sql | ReservedSql): Promise<Map<number, { name: string; identity: number }>> {
  const rows = await sql<{ id: number; name: string; color_identity: number }[]>`
    select c.id, c.name, c.color_identity from public.cards c
    where c.deleted_at is null and c.legal_commander = 'legal' and not c.is_basic_land
  `;
  return new Map(rows.map((r) => [r.id, { name: r.name, identity: r.color_identity }]));
}

/** corpus_identity_stats: decks per month for each colour identity. */
export async function loadIdentityMonths(sql: Sql | ReservedSql): Promise<Map<number, Record<string, number>>> {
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
