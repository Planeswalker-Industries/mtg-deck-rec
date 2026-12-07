import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { parseCollectionCsv } from '@mtg/core/parse';
import { sample, seededRandom } from '@mtg/core/scoring';
import { DATA_DIR } from '../lib/config';
import { connect, reserve } from '../lib/db';
import { seedFor } from './eval-holdout';

/**
 * Real collections as test pools for the collection pass (`eval:ranker --rebuild --collections <file>`, T122 Task 6).
 *
 * `cli eval:collections [--manabox file]` reads them once into `MTG_DATA_DIR/eval-cache/collections-<date>.json`: the
 * hosted user collections (`public.collection_items`, card level) and a ManaBox export, printings mapped to card ids. Run
 * it against hosted with the read-only role (`--env-file=.env.hosted.readonly`): the card ids then match the hosted eval
 * snapshot. The file holds card id lists under neutral names, never a user id or an account, and stays under
 * MTG_DATA_DIR; reports built from it carry aggregates only.
 */

/** Hosted collections this close to the ManaBox export (Jaccard over card ids) are the owner's own copy, left out. */
export const DUPLICATE_JACCARD = 0.9;
/** The commanders a collection is built for are drawn from the seed under this salt, so every run draws the same. */
const COMMANDER_SALT = 'collection-commanders';

export interface EvalCollection {
  /** A neutral name: 'manabox', or 'hosted-<n>' in a stable order that reveals no account. */
  name: string;
  /** Card ids owned, one entry each, ascending. */
  cardIds: number[];
}

export interface CollectionsFile {
  takenAt: string;
  collections: EvalCollection[];
}

/** Jaccard similarity of two card id lists. */
export function jaccard(a: readonly number[], b: readonly number[]): number {
  const left = new Set(a);
  const right = new Set(b);
  let both = 0;
  for (const id of left) if (right.has(id)) both++;
  const either = left.size + right.size - both;
  return either === 0 ? 0 : both / either;
}

/**
 * Up to `count` commander keys for a collection, drawn in a seeded order and kept when `supports` holds: the same keys
 * for the same seed and collection, whatever order the keys come in.
 */
export function chooseCommanders(
  keys: readonly string[],
  supports: (key: string) => boolean,
  count: number,
  seed: number,
  collection: string,
): string[] {
  const order = sample([...keys].sort(), keys.length, seededRandom(seedFor(seed, COMMANDER_SALT, collection)));
  const chosen: string[] = [];
  for (const key of order) {
    if (chosen.length >= count) break;
    if (supports(key)) chosen.push(key);
  }
  return chosen;
}

export function loadCollections(file: string): CollectionsFile {
  const parsed = JSON.parse(readFileSync(file, 'utf8')) as CollectionsFile;
  if (!Array.isArray(parsed.collections)) throw new Error(`${file} is not a collections file from cli eval:collections.`);
  return parsed;
}

/** Reads the collections into the local file. Returns its path. */
export async function readCollections({ manabox }: { manabox?: string }): Promise<string> {
  const sql = connect();
  const db = await reserve(sql);
  try {
    const collections: EvalCollection[] = [];
    if (manabox) {
      const rows = parseCollectionCsv(readFileSync(manabox, 'utf8'));
      const ids = [...new Set(rows.flatMap((r) => (r.scryfallId ? [r.scryfallId.toLowerCase()] : [])))];
      const printed = await db<
        { id: string; card_id: number }[]
      >`select id::text, card_id from public.printings where id = any(${ids}::uuid[])`;
      // Rows without a Scryfall id, or one the catalog lacks, fall back to the card's name.
      const matched = new Set(printed.map((r) => r.id));
      const names = [
        ...new Set(rows.flatMap((r) => (r.name && !(r.scryfallId && matched.has(r.scryfallId.toLowerCase())) ? [r.name] : []))),
      ];
      const named = names.length > 0 ? await db<{ id: number }[]>`select id from public.cards where name = any(${names})` : [];
      const cardIds = [...new Set([...printed.map((r) => r.card_id), ...named.map((r) => r.id)])].sort((a, b) => a - b);
      console.log(`eval:collections: ManaBox export, ${rows.length} rows → ${cardIds.length} cards (${names.length} rows by name).`);
      collections.push({ name: 'manabox', cardIds });
    }
    // One list per account, in the order of a hash of the account: stable, and naming none.
    const hosted = await db<{ card_ids: number[] }[]>`
      select array_agg(distinct card_id order by card_id) as card_ids
      from public.collection_items
      group by user_id
      order by md5(user_id::text)`;
    const owner = collections[0]?.cardIds ?? null;
    let dropped = 0;
    for (const row of hosted) {
      if (owner && jaccard(owner, row.card_ids) >= DUPLICATE_JACCARD) {
        dropped++;
        continue;
      }
      collections.push({ name: `hosted-${collections.length - (owner ? 1 : 0) + 1}`, cardIds: row.card_ids });
    }
    console.log(
      `eval:collections: ${hosted.length} hosted collections, ${dropped} left out as copies of the ManaBox export; ${collections.length} in all.`,
    );
    const takenAt = new Date().toISOString();
    const dir = path.join(DATA_DIR, 'eval-cache');
    mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `collections-${takenAt.slice(0, 10)}.json`);
    writeFileSync(file, JSON.stringify({ takenAt, collections } satisfies CollectionsFile));
    console.log(`eval:collections: written to ${file}.`);
    return file;
  } finally {
    db.release();
    await sql.end();
  }
}
