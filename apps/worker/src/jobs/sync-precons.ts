import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createGunzip } from 'node:zlib';
import { deckFileKey, mtgjsonDeck, preconKey, withoutRepeats, type MtgjsonDeckResult, type MtgjsonPrecon } from '@mtg/core/parse';
import { connect, reserve } from '../lib/db';
import { politeFetch } from '../lib/http';
import { finishRun, heartbeat, startRun, type SyncMetrics } from '../lib/sync-runs';
import { tarFiles } from '../lib/tar';

/**
 * Every deck MTGJSON knows, gzipped (about 265 MB), rebuilt daily and MIT-licensed. Its robots.txt closes the single
 * `/api/v5/*.json` files; this archive is the documented bulk download and the only file we ask for (owner, 2026-12-29).
 */
const ARCHIVE_URL = 'https://mtgjson.com/api/v5/AllDeckFiles.tar.gz';

/** A run must read at least this share of the precons we hold, so a changed archive can't empty the lists. */
const MIN_PRECON_SHARE = 0.9;
const HEARTBEAT_EVERY = 500; // files read between heartbeats, out of about 2,900
/** Only a file that says this is parsed: nine in ten are other products, up to several MB each. */
const COMMANDER_MARK = Buffer.from('"Commander Deck"');

const readDeck = (body: Buffer): MtgjsonDeckResult => {
  try {
    return mtgjsonDeck(JSON.parse(body.toString('utf8')));
  } catch {
    return { kind: 'malformed', why: 'not JSON' };
  }
};

/** A row's set and list: what tells whether two decks are the same one. */
const listKey = (row: { set_code: string; card_ids: number[]; quantities: number[] }) =>
  `${row.set_code}|${row.card_ids.join()}|${row.quantities.join()}`;

/**
 * MTGJSON's deck archive → public.mtgjson_precons: Wizards' Commander precons, one row a deck, by our card ids. One
 * request a run, skipped when the archive is unchanged. A deck with a card the catalog lacks waits for the catalog
 * rather than being stored short. An archive with unreadable files proves nothing gone: in such a run a precon we hold
 * goes only when its own file was read as a precon under another name, and a missing file counts as a removal only once
 * every file reads. A file that is there but no longer typed as a Commander deck counts as unreadable. Same failure model
 * as the other syncs: stage, sanity-check, write only what differs.
 */
export async function syncPrecons({ force = false }: { force?: boolean } = {}): Promise<'succeeded' | 'skipped' | 'failed_sanity'> {
  const sql = connect();
  let runId: number | null = null;
  let filesRead = 0;

  try {
    const res = await politeFetch(ARCHIVE_URL, { accept: 'application/gzip, application/octet-stream' });
    if (!res.body) throw new Error(`${ARCHIVE_URL}: response had no body`);
    const lastModified = res.headers.get('last-modified');
    const updatedAt = lastModified ? new Date(lastModified).toISOString() : new Date().toISOString();
    const start = await startRun(sql, 'mtgjson_precons', { uri: ARCHIVE_URL, updatedAt }, force);
    if (start.kind === 'skipped') {
      await res.body.cancel();
      console.log('mtgjson_precons: the archive is unchanged since the last successful run. Use --force to re-run.');
      return 'skipped';
    }
    runId = start.runId;

    const stored = await sql<{ slug: string; set_code: string; card_ids: number[]; quantities: number[] }[]>`
      select slug, set_code, card_ids, quantities from public.mtgjson_precons
    `;
    const storedKeys = new Set(stored.map((row) => preconKey(row.slug)));
    const found: MtgjsonPrecon[] = [];
    const malformed: string[] = [];
    const readKeys = new Set<string>();
    const gunzip = createGunzip();
    const download = pipeline(Readable.fromWeb(res.body), gunzip);
    // A failed download also ends the loop below; without this it would surface as an unhandled rejection first.
    download.catch(() => {});
    for await (const file of tarFiles(gunzip)) {
      filesRead++;
      if (filesRead % HEARTBEAT_EVERY === 0) await heartbeat(sql, runId, filesRead);
      const key = deckFileKey(file.name);
      // The file of a precon we hold is read whatever it says: one that lost or changed its type is broken, not gone.
      if (!file.body.includes(COMMANDER_MARK) && !storedKeys.has(key)) continue;
      const result = readDeck(file.body);
      if (result.kind === 'malformed') {
        malformed.push(`${file.name}: ${result.why}`);
        continue;
      }
      // A printed precon doesn't become another product: a new type on one we hold is upstream's slip, so its row stays.
      if (result.kind === 'other' && storedKeys.has(key)) {
        malformed.push(`${file.name}: no longer typed as a Commander deck`);
        continue;
      }
      readKeys.add(key);
      if (result.kind === 'precon') {
        readKeys.add(preconKey(result.precon.slug));
        found.push(result.precon);
      }
    }
    // The archive ends before the stream's padding does.
    gunzip.resume();
    await download;

    const kept = malformed.length > 0 ? stored.filter((row) => !readKeys.has(preconKey(row.slug))) : [];
    const keptLists = new Set(kept.map(listKey));
    const decks = withoutRepeats(found);
    const oracleIds = [...new Set(decks.flatMap((deck) => deck.cards.map((card) => card.oracleId)))];
    const known = await sql<{ id: number; oracle_id: string }[]>`
      select id, oracle_id from public.cards where oracle_id = any(${oracleIds}::uuid[])
    `;
    const idOf = new Map(known.map((row) => [row.oracle_id, row.id]));
    const waiting: string[] = [];
    const resolved = decks.flatMap((deck) => {
      const missing = deck.cards.find((card) => !idOf.has(card.oracleId));
      if (missing) {
        waiting.push(`${deck.name} (${missing.name})`);
        return [];
      }
      const cards = deck.cards.map((card) => ({ id: idOf.get(card.oracleId)!, quantity: card.quantity })).sort((a, b) => a.id - b.id);
      return [
        {
          slug: deck.slug,
          name: deck.name,
          set_code: deck.setCode,
          released_on: deck.releasedOn,
          commander_ids: deck.commanders.map((id) => idOf.get(id)!),
          card_ids: cards.map((card) => card.id),
          quantities: cards.map((card) => card.quantity),
          source_url: deck.sourceUrl,
        },
      ];
    });

    // The same list under another name (a Collector's Edition) doesn't join the plain deck while that is kept.
    const rows = resolved.filter((row) => !keptLists.has(listKey(row)));

    const metrics: SyncMetrics = {
      files: filesRead,
      precons: rows.length,
      malformed: malformed.length,
      kept: kept.length,
      waiting: waiting.length,
    };
    if (malformed.length > 0) console.warn(`mtgjson_precons: could not read ${malformed.length}: ${malformed.slice(0, 5).join('; ')}`);
    if (waiting.length > 0) console.warn(`mtgjson_precons: ${waiting.length} wait for the catalog: ${waiting.slice(0, 5).join('; ')}`);
    // Against the table, not the last run: a few unreadable files a week would lower a run's own count bit by bit.
    if (!force && (rows.length === 0 || rows.length < stored.length * MIN_PRECON_SHARE)) {
      const error = `sanity gate: ${rows.length} precons read (${stored.length} held)`;
      await finishRun(sql, runId, 'failed_sanity', { rowsRead: filesRead, metrics, error });
      console.error(`mtgjson_precons: ${error}. The live table is unchanged; re-run with --force if this is expected.`);
      process.exitCode = 1;
      return 'failed_sanity';
    }

    const db = await reserve(sql);
    let written = 0;
    let removed = 0;
    try {
      await db`begin`;
      try {
        await db`create temp table stg_precons (like public.mtgjson_precons) on commit drop`;
        await db`insert into stg_precons ${db(rows)}`;
        const [upserted] = await db<{ n: number }[]>`
          with changed as (
            insert into public.mtgjson_precons as p (slug, name, set_code, released_on, commander_ids, card_ids, quantities, source_url)
            select slug, name, set_code, released_on, commander_ids, card_ids, quantities, source_url from stg_precons
            on conflict (slug) do update set
              name = excluded.name, set_code = excluded.set_code, released_on = excluded.released_on,
              commander_ids = excluded.commander_ids, card_ids = excluded.card_ids, quantities = excluded.quantities,
              source_url = excluded.source_url
            where (p.name, p.set_code, p.released_on, p.commander_ids, p.card_ids, p.quantities, p.source_url)
              is distinct from (excluded.name, excluded.set_code, excluded.released_on, excluded.commander_ids, excluded.card_ids,
                excluded.quantities, excluded.source_url)
            returning 1
          )
          select count(*)::int as n from changed
        `;
        // A deck waiting for the catalog keeps the row it has, and so does one kept above.
        const [gone] = await db<{ n: number }[]>`
          with removed as (
            delete from public.mtgjson_precons p
            where not exists (select 1 from stg_precons s where s.slug = p.slug) and not (p.slug = any(${[...decks, ...kept].map((d) => d.slug)}::text[]))
            returning 1
          )
          select count(*)::int as n from removed
        `;
        await db`commit`;
        written = upserted?.n ?? 0;
        removed = gone?.n ?? 0;
      } catch (err) {
        await db`rollback`.catch(() => {});
        throw err;
      }
    } finally {
      db.release();
    }

    await finishRun(sql, runId, 'succeeded', { rowsRead: filesRead, rowsChanged: written + removed, metrics });
    console.log(
      `mtgjson_precons: ${filesRead} deck files → ${rows.length} precons (${written} written, ${removed} removed, ${kept.length} kept without a readable file)`,
    );
    return 'succeeded';
  } catch (err) {
    if (runId !== null) {
      await finishRun(sql, runId, 'failed', { rowsRead: filesRead, error: err instanceof Error ? err.message : String(err) }).catch(
        () => {},
      );
    }
    throw err;
  } finally {
    await sql.end({ timeout: 5 });
  }
}
