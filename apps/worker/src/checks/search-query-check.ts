/**
 * Runs the shared searches (@mtg/core/search-cases) against a real catalog, as the public key, and times them.
 *
 *   yarn workspace @mtg/worker tsx src/checks/search-query-check.ts [--migration <file.sql>] [--bulk]
 *
 * Everything happens in one transaction that is rolled back, against DATABASE_URL (the local database unless set).
 * --migration applies that SQL first, for a database that doesn't have the functions yet. --bulk gives the cards the
 * cases name what the next sync would (printings.rarity, double-faced colors), from the downloaded all_cards file.
 * Adding the rarity column locks public.printings until the rollback, so the file is read before the transaction.
 */
import { readFile } from 'node:fs/promises';
import { normalizeName } from '@mtg/core/parse';
import { parseSearch, type SearchNode } from '@mtg/core/search';
import { CODE_CASES, NAME_CASES } from '@mtg/core/search-cases';
import { latestBulkFile } from '../lib/bulk';
import { connect, reserve, type ReservedSql } from '../lib/db';
import { readJsonl } from '../lib/jsonl';
import { rarityCode, toCardRows, type ScryfallPrinting } from '../lib/scryfall-card';

/** The rows search_cards_query answers at most. */
const PAGE_ROWS = 60;
/** The public key's own limit, so a search too slow for a player fails here too. */
const PLAYER_TIMEOUT = '3s';

/** Searches timed for their cost rather than their answers: the broadest and the longest a player can write. */
const TIMED = [
  'o:e',
  'o:"draw a card"',
  'o:~',
  'o:"when ~ enters"',
  'otag:removal',
  't:dragon id:gruul',
  '-t:creature -o:draw -o:the',
  's:mh3 r>=r',
  '-s:lea is:frenchvanilla',
  'is:modal or is:frenchvanilla or is:hybrid or is:phyrexian or is:party or is:outlaw or is:bear or is:vanilla',
  Array.from({ length: 20 }, (_, i) => `o:q${i}`).join(' or '),
];

interface Fill {
  printings: { id: string; rarity: number }[];
  colors: Map<string, number>;
}

const namesIn = (node: SearchNode): string[] => {
  if ('op' in node) return node.op === 'not' ? namesIn(node.of) : node.of.flatMap(namesIn);
  return node.f === 'name' ? [node.v] : [];
};

/** What the next sync would fill for the cards the cases name. */
async function readFill(): Promise<Fill> {
  const file = await latestBulkFile('all_cards');
  if (!file) throw new Error('No all_cards file has been downloaded: run `cli bulk:download` first, or leave out --bulk.');
  const named = CODE_CASES.filter((c) => c.needsSync).flatMap((c) => {
    const parsed = parseSearch(c.q);
    return parsed.kind === 'query' && parsed.tree ? namesIn(parsed.tree) : [];
  });
  const wanted = (name: string) => named.some((part) => normalizeName(name).includes(part));
  const fill: Fill = { printings: [], colors: new Map() };
  for await (const p of readJsonl<ScryfallPrinting>(file)) {
    if (p.digital || p.lang !== 'en' || !(p.games ?? []).includes('paper') || !wanted(p.name)) continue;
    const rarity = rarityCode(p.rarity);
    if (rarity !== null) fill.printings.push({ id: p.id, rarity });
    const card = toCardRows(p, new Date().toISOString())?.card;
    if (card?.colors != null) fill.colors.set(card.oracle_id, card.colors);
  }
  return fill;
}

async function namesOf(db: ReservedSql, ids: number[]): Promise<Set<string>> {
  const rows = await db<{ name: string }[]>`select name from public.cards where id in (select unnest(${ids}::integer[]))`;
  return new Set(rows.map((r) => r.name));
}

/** Every match of a tree: all of them as ids, or page by page as the results page reads them. */
async function matches(db: ReservedSql, tree: SearchNode, results: boolean): Promise<number[]> {
  const json = db.json(tree as unknown as Parameters<typeof db.json>[0]);
  if (!results) {
    const [row] = await db<{ ids: number[] }[]>`select public.search_card_ids(${json}::jsonb) as ids`;
    return row?.ids ?? [];
  }
  const ids: number[] = [];
  for (;;) {
    const page = await db<
      { card_id: number }[]
    >`select card_id from public.search_cards_query(${json}::jsonb, null, ${PAGE_ROWS}, ${ids.length})`;
    ids.push(...page.map((r) => r.card_id));
    if (page.length < PAGE_ROWS) return ids;
  }
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const migration = args.includes('--migration') ? args[args.indexOf('--migration') + 1] : undefined;
  const fill = args.includes('--bulk') ? await readFill() : null;
  const failures: string[] = [];
  const sql = connect();
  const db = await reserve(sql);
  try {
    await db`begin`;
    await db`set local lock_timeout = '2s'`;
    if (migration) await db.unsafe(await readFile(migration, 'utf8')).simple();
    if (fill) {
      for (const { id, rarity } of fill.printings) await db`update public.printings set rarity = ${rarity} where id = ${id}`;
      for (const [oracleId, colors] of fill.colors) {
        await db`update public.cards set colors = ${colors} where oracle_id = ${oracleId} and colors is null`;
      }
    }
    await db`set local role anon`;
    await db`select set_config('statement_timeout', ${PLAYER_TIMEOUT}, true)`;

    for (const c of CODE_CASES) {
      if (c.needsSync && !fill) {
        console.log(`SKIP  ${c.q} (needs --bulk)`);
        continue;
      }
      const parsed = parseSearch(c.q);
      if (parsed.kind !== 'query' || !parsed.tree || parsed.ignored.length > 0) {
        failures.push(`${c.q}: not read whole`);
        continue;
      }
      const started = performance.now();
      const ids = await matches(db, parsed.tree, c.results === true);
      const ms = Math.round(performance.now() - started);
      const names = await namesOf(db, ids);
      const missing = c.finds.filter((name) => !names.has(name));
      const extra = c.omits.filter((name) => names.has(name));
      const ok = missing.length === 0 && extra.length === 0;
      if (!ok) failures.push(`${c.q}: missing ${JSON.stringify(missing)}, should not hold ${JSON.stringify(extra)}`);
      console.log(`${ok ? 'PASS' : 'FAIL'}  ${c.q}  (${ids.length} cards, ${ms} ms)`);
    }

    for (const c of NAME_CASES) {
      const rows = await db<{ name: string }[]>`
        select cards.name from public.search_cards(${normalizeName(c.q)}, false, 20) s join public.cards on cards.id = s.card_id`;
      const names = new Set(rows.map((r) => r.name));
      const ok = parseSearch(c.q).kind === 'name' && c.finds.every((name) => names.has(name));
      if (!ok) failures.push(`${c.q}: not found as a name`);
      console.log(`${ok ? 'PASS' : 'FAIL'}  name ${c.q}`);
    }

    // The deckbuilder's pills ask some of the same questions; they read the front face, a code reads either.
    const pills = await db<{ name: string }[]>`
      select cards.name from generate_series(0, 19) as page,
        lateral public.search_cards_filtered('', 24::smallint, array['creature'], array[5], 7, 60, page * 60) s
        join public.cards on cards.id = s.card_id`;
    const coded = parseSearch('id:gruul t:creature mv:5');
    if (coded.kind === 'query' && coded.tree) {
      const names = await namesOf(db, await matches(db, coded.tree, true));
      // Twenty pages is all the pills were asked for; past that only one direction can be judged.
      const beyond = pills.length < 1200 ? [...names].filter((name) => !pills.some((p) => p.name === name) && !name.includes(' // ')) : [];
      const absent = pills.filter((p) => !names.has(p.name)).map((p) => p.name);
      const ok = beyond.length === 0 && absent.length === 0;
      if (!ok) failures.push(`pills: only coded ${JSON.stringify(beyond.slice(0, 5))}, only pills ${JSON.stringify(absent.slice(0, 5))}`);
      console.log(`${ok ? 'PASS' : 'FAIL'}  codes agree with the pills (${names.size} coded, ${pills.length} by pills)`);
    }

    console.log('\nFirst page, as the public key:');
    for (const q of TIMED) {
      const parsed = parseSearch(q);
      if (parsed.kind !== 'query' || !parsed.tree) continue;
      const json = db.json(parsed.tree as unknown as Parameters<typeof db.json>[0]);
      const started = performance.now();
      const [row] = await db<{ total: number }[]>`select total from public.search_cards_query(${json}::jsonb) limit 1`;
      console.log(`${String(Math.round(performance.now() - started)).padStart(5)} ms  ${row?.total ?? 0} cards  ${q.slice(0, 60)}`);
    }
  } finally {
    await db`rollback`;
    db.release();
    await sql.end();
  }
  console.log(failures.length === 0 ? '\nAll searches answered as expected.' : `\n${failures.length} failed:\n${failures.join('\n')}`);
  if (failures.length > 0) process.exitCode = 1;
}

await main();
