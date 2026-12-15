import { readFile } from 'node:fs/promises';
import { normalizeName, parseCsv } from '@mtg/core/parse';
import { connect } from '../lib/db';
import { refreshWebCacheTags, type CacheTag } from '../lib/web-app';

/**
 * `cli import:game-changers <csv> [--apply --source <url>]` (T141): Wizards' Game Changer list → public.game_changer_cards,
 * then cards.game_changer through apply_game_changers(). The CSV (`name,category`) lives under MTG_DATA_DIR, never in the
 * repo. Without --apply it only prints the difference. Any name that names no card, or several, or a category we don't
 * have, stops it before anything is written, so the list in force stays as it is.
 */

/** The header the CSV must start with. */
const CSV_HEADER = ['name', 'category'];

/**
 * The `card_names` kinds a list may use: a card's full name or one face's (split and modal cards). Flavor, printed and
 * Alchemy names are not how Wizards names a card, so a list naming one is more likely a typo than meant.
 */
const LIST_NAME_KINDS = ['full', 'face'] as const;

/**
 * Web caches that show `cards.game_changer`: cached swap pools (`recs`) leave Game Changers out at brackets 1 and 2,
 * and card pages (`catalog`) show the flag.
 */
const CACHES_A_GAME_CHANGER_FEEDS: readonly CacheTag[] = ['recs', 'catalog'];

/** A source URL longer than this is refused (game_changer_cards.source_url's check). */
const MAX_SOURCE_URL_LENGTH = 500;

export interface GameChangerEntry {
  name: string;
  category: string;
}

/** A `card_names` row of a live card. */
export interface CardNameRow {
  name_normalized: string;
  kind: string;
  card_id: number;
}

export interface CategoryRow {
  key: string;
  name: string;
}

/**
 * The CSV's rows. Throws on a missing header, a row without both fields, or no rows at all: an empty list would take
 * every card off the list and clear every Game Changer flag.
 */
export function parseGameChangerCsv(text: string): GameChangerEntry[] {
  const [header, ...rows] = parseCsv(text);
  if (!header || header.map((h) => h.toLowerCase()).join(',') !== CSV_HEADER.join(','))
    throw new Error(`The file must start with the header ${CSV_HEADER.join(',')}.`);
  if (rows.length === 0) throw new Error('The file lists no cards.');
  return rows.map((row, i) => {
    const [name = '', category = ''] = row;
    // Row 1 is the header.
    if (!name || !category || row.length !== CSV_HEADER.length) throw new Error(`row ${i + 2}: needs a name and a category`);
    return { name, category };
  });
}

/**
 * The list as card id → category key, and every problem with it, in file order: a name that names no card or several
 * (at its strongest kind, a full name beating a face's), an unknown category (by key or by name, case ignored), or a
 * card the list already named. Names resolve whether or not the card is legal: a list can name a banned card.
 */
export function resolveGameChangers(
  entries: readonly GameChangerEntry[],
  names: readonly CardNameRow[],
  categories: readonly CategoryRow[],
): { cards: Map<number, string>; problems: string[] } {
  const byName = new Map<string, Map<string, Set<number>>>();
  for (const row of names) {
    const kinds = byName.get(row.name_normalized) ?? new Map<string, Set<number>>();
    byName.set(row.name_normalized, kinds);
    const ids = kinds.get(row.kind) ?? new Set<number>();
    kinds.set(row.kind, ids);
    ids.add(row.card_id);
  }
  const categoryKey = new Map<string, string>();
  for (const c of categories) {
    categoryKey.set(c.key.toLowerCase(), c.key);
    categoryKey.set(c.name.toLowerCase(), c.key);
  }

  const cards = new Map<number, string>();
  const namedAs = new Map<number, string>();
  const problems: string[] = [];
  for (const entry of entries) {
    const kinds = byName.get(normalizeName(entry.name));
    const ids = LIST_NAME_KINDS.map((k) => kinds?.get(k)).find((s) => s !== undefined && s.size > 0);
    const key = categoryKey.get(entry.category.toLowerCase());
    if (!ids) problems.push(`${entry.name}: names no card`);
    else if (ids.size > 1) problems.push(`${entry.name}: names ${ids.size} cards`);
    if (!key) problems.push(`${entry.name}: unknown category "${entry.category}"`);
    const [id] = ids?.size === 1 ? [...ids] : [];
    if (id === undefined || !key) continue;
    const earlier = namedAs.get(id);
    if (earlier !== undefined) {
      problems.push(`${entry.name}: the same card as ${earlier}`);
      continue;
    }
    namedAs.set(id, entry.name);
    cards.set(id, key);
  }
  return { cards, problems };
}

export interface GameChangerDiff {
  added: { card_id: number; category_key: string }[];
  removed: number[];
  recategorised: { card_id: number; category_key: string; from: string }[];
}

/** What turns the live list into the next one. */
export function diffGameChangers(next: ReadonlyMap<number, string>, live: ReadonlyMap<number, string>): GameChangerDiff {
  const diff: GameChangerDiff = { added: [], removed: [], recategorised: [] };
  for (const [card_id, category_key] of next) {
    const from = live.get(card_id);
    if (from === undefined) diff.added.push({ card_id, category_key });
    else if (from !== category_key) diff.recategorised.push({ card_id, category_key, from });
  }
  for (const card_id of live.keys()) if (!next.has(card_id)) diff.removed.push(card_id);
  return diff;
}

function checkSource(source: string | undefined): string {
  if (!source) throw new Error('--apply needs --source <url>: the announcement the list comes from.');
  let url: URL;
  try {
    url = new URL(source);
  } catch {
    throw new Error(`--source must be a URL; got ${source}.`);
  }
  if (url.protocol !== 'https:' || source.length > MAX_SOURCE_URL_LENGTH)
    throw new Error(`--source must be an https URL of at most ${MAX_SOURCE_URL_LENGTH} characters.`);
  return source;
}

export async function importGameChangers(opts: { file: string; apply: boolean; source?: string }): Promise<void> {
  const source = opts.apply ? checkSource(opts.source) : undefined;
  const entries = parseGameChangerCsv(await readFile(opts.file, 'utf8'));
  const sql = connect();
  try {
    const categories = await sql<(CategoryRow & { sort: number })[]>`
      select key, name, sort from public.game_changer_categories order by sort
    `;
    const names = await sql<CardNameRow[]>`
      select n.name_normalized, n.kind::text as kind, n.card_id
      from public.card_names n join public.cards c on c.id = n.card_id
      where c.deleted_at is null and n.kind = any(${[...LIST_NAME_KINDS]})
    `;
    const { cards: next, problems } = resolveGameChangers(entries, names, categories);
    if (problems.length > 0)
      throw new Error(`The list has ${problems.length} problem(s); nothing was written:\n  ${problems.join('\n  ')}`);

    const liveRows = await sql<{ card_id: number; category_key: string }[]>`
      select card_id, category_key from public.game_changer_cards
    `;
    const live = new Map(liveRows.map((r) => [r.card_id, r.category_key]));
    const flags = await sql<{ id: number; name: string; game_changer: boolean; scryfall_game_changer: boolean }[]>`
      select id, name, game_changer, scryfall_game_changer from public.cards
      where game_changer or scryfall_game_changer or id = any(${[...next.keys(), ...live.keys()]})
    `;
    const nameOf = new Map(flags.map((f) => [f.id, f.name]));
    const label = (id: number) => nameOf.get(id) ?? `card ${id}`;
    const categoryName = new Map(categories.map((c) => [c.key, c.name]));

    const diff = diffGameChangers(next, live);
    const list = (title: string, lines: string[]) =>
      console.log(`${title} (${lines.length})${lines.length > 0 ? `:\n  ${lines.sort().join('\n  ')}` : ''}`);
    list(
      'Added',
      diff.added.map((a) => `${label(a.card_id)}: ${categoryName.get(a.category_key)}`),
    );
    list(
      'Removed',
      diff.removed.map((id) => `${label(id)} (was ${categoryName.get(live.get(id) ?? '')})`),
    );
    list(
      'Recategorised',
      diff.recategorised.map((r) => `${label(r.card_id)}: ${categoryName.get(r.from)} → ${categoryName.get(r.category_key)}`),
    );
    console.log(`Totals: ${next.size} Game Changers`);
    for (const c of categories) console.log(`  ${c.name}: ${[...next.values()].filter((k) => k === c.key).length}`);
    list(
      'On this list, not Scryfall Game Changers',
      [...next.keys()].filter((id) => !flags.find((f) => f.id === id)?.scryfall_game_changer).map(label),
    );
    list(
      'Scryfall Game Changers not on this list',
      flags.filter((f) => f.scryfall_game_changer && !next.has(f.id)).map((f) => f.name),
    );
    const flagChanges = flags.filter((f) => f.game_changer !== next.has(f.id)).length;
    console.log(`cards.game_changer changes on ${flagChanges} card(s).`);

    if (!source) {
      console.log('Dry run: nothing written. Rerun with --apply --source <url> to write it.');
      return;
    }
    const changed = diff.added.length + diff.removed.length + diff.recategorised.length;
    const flagged = await sql.begin(async (tx) => {
      if (diff.removed.length > 0) await tx`delete from public.game_changer_cards where card_id = any(${diff.removed})`;
      for (const r of diff.recategorised)
        await tx`
          update public.game_changer_cards
          set category_key = ${r.category_key}, source_url = ${source}, updated_at = now(), updated_by = null
          where card_id = ${r.card_id}
        `;
      if (diff.added.length > 0)
        await tx`
          insert into public.game_changer_cards ${tx(
            diff.added.map((a) => ({ ...a, source_url: source })),
            'card_id',
            'category_key',
            'source_url',
          )}
        `;
      // In the same transaction, so the flags never follow a list that didn't land.
      const [row] = await tx<{ n: number }[]>`select public.apply_game_changers() as n`;
      return row?.n ?? 0;
    });
    console.log(`Applied: ${changed} list row(s) written, cards.game_changer set on ${flagged} card(s).`);
    if (changed + flagged > 0) await refreshWebCacheTags('import:game-changers', CACHES_A_GAME_CHANGER_FEEDS);
  } finally {
    await sql.end();
  }
}
