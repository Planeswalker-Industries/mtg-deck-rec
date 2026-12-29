import { SHARED_SWAP_POOL } from '@mtg/core/scoring';
import { workerSchedule, type StoredWorkerSchedule } from '@mtg/core/worker';
import { reserve, type Sql } from '../lib/db';
import { copyRows } from '../lib/serving';
import { finishRun, heartbeat, startRun, type SyncMetrics } from '../lib/sync-runs';

/**
 * card_substitutes (T055): each card's substitutes, computed by precompute_substitutes (the functional tag similarity
 * the retired rec_swap_candidates scored, over every card; the first `substitutesDepth` inside every colour identity
 * that can hold the card) and written only where a list changed.
 *
 * A card is rebuilt when it is new, when what its similarity rests on moved (its functional tags and their idf to two
 * places, its colours, mana value and functional twin, the depth, the functional tag config, the pool order's
 * weights: `tags_hash`), when a tag near its own was switched on or off, and every `substitutesRebuildDays`, which
 * catches what reaches a list only through its candidates: a new or changed card near it, staple scores, legality, a tag
 * a candidate lost. A new or changed card does not clear the lists near it: its functional tags are broad, so 11
 * changed cards cleared 24,771 of 35,122 lists (2026-11-19), and rebuilding them changed 0.57% of their rows. After a
 * set release, clear every hash (`update public.substitute_targets set tags_hash = ''`) and the worker rebuilds them.
 */

/** Cards whose lists are computed and merged together. */
const BATCH_TARGETS = 64;
/**
 * Lists computed at once. The hosted database has 2 CPUs, and each list is one CPU-bound query: on a copy held to 2
 * CPUs (2026-11-18), 2 at once built 22.5 lists a second and 4 built 22.3, while a light read's p95 went from 3 ms to
 * 40. More than the CPUs only makes the site wait.
 */
const PARALLEL_LISTS = 2;
/** The depth when app_config.precompute has none: the shared swap pool's (migration 20261006000100 says why). */
const DEFAULT_DEPTHS = { substitutesDepth: SHARED_SWAP_POOL };
/**
 * A first batch where more than this share of the cards that had substitutes come back with none stops the run: that
 * is a broken tag config or hierarchy, not a week of tag edits.
 */
const MAX_EMPTIED_SHARE = 0.5;
/** Below this many cards that had substitutes, a first batch is too small to judge. */
const MIN_JUDGED_TARGETS = 20;
const SUBSTITUTES_URI = 'postgres:public.card_tags';
/**
 * Decimals of each tag's idf that go into a card's hash. Every new card nudges every idf (the tag sync writes moves of
 * 0.0001), so at four decimals a set release made every list due: hours of database time for lists that barely move.
 * At two, a list is rebuilt when its tags' weight really moved; the weekly rebuild catches the rest.
 */
const IDF_HASH_DECIMALS = 2;
/** Similarity moves smaller than this aren't written: the precompute worker's tolerance for stored scores. */
const SIMILARITY_TOLERANCE = 0.001;

interface Depths {
  substitutesDepth: number;
}

async function loadDepths(sql: Sql): Promise<{ depths: Depths; rebuildDays: number }> {
  const [precompute, worker] = await Promise.all([
    sql<{ value: Partial<Depths> }[]>`select value from public.app_config where key = 'precompute'`,
    sql<{ value: StoredWorkerSchedule }[]>`select value from public.app_config where key = 'worker'`,
  ]);
  return {
    depths: { ...DEFAULT_DEPTHS, ...precompute[0]?.value },
    rebuildDays: workerSchedule(worker[0]?.value).substitutesRebuildDays,
  };
}

/** A card whose list is due, and the hash it is rebuilt under; none for a card that left the catalog. */
interface DueList {
  card_id: number;
  tags_hash: string | null;
}

/**
 * The lists to rebuild: new and changed cards first, then the oldest ones past `rebuildDays` (`full`: all of them), and
 * the cards whose lists go. Each live card's hash of what its list rests on is compared with the stored one here, since
 * most passes find nothing due. The functional tag config goes in too, so changing the roots, the deny list or the
 * exclusive groups rebuilds every list.
 */
export async function dueLists(
  sql: Sql,
  { depths, rebuildDays, full }: { depths: Depths; rebuildDays: number; full: boolean },
): Promise<{ due: { id: number; hash: string }[]; gone: number[] }> {
  const rows = await sql<DueList[]>`
    with config as (
      select md5(coalesce(string_agg(key || '=' || value::text, ';' order by key), '')) as hash
      from public.app_config
      where key in ('functional_tag_roots', 'functional_tag_denied_roots', 'functional_tag_exclusive_groups')
    ),
    -- The pool order's weights (app_config.scoring): moving them reorders every list.
    pool_order as (
      select md5(coalesce((value #> '{weights,swap,collection_less}')::text, '') || coalesce(value #>> '{swap,manaValueFalloff}', '')) as hash
      from public.app_config
      where key = 'scoring'
    ),
    tagged as (
      select ct.card_id, string_agg(ct.tag_id::text || ':' || round(t.idf::numeric, ${IDF_HASH_DECIMALS})::text, ',' order by ct.tag_id) as tags
      from public.card_tags ct
      join public.functional_tags f on f.tag_id = ct.tag_id
      join public.tags t on t.id = ct.tag_id
      group by ct.card_id
    ),
    fresh as (
      select c.id as card_id,
             md5(concat_ws('|', 'by-identity', ${depths.substitutesDepth}::int, (select hash from config), (select hash from pool_order),
                           c.color_identity, c.mana_value, c.equivalence_base_id, coalesce(g.tags, ''))) as tags_hash
      from public.cards c
      left join tagged g on g.card_id = c.id
      where c.deleted_at is null
    )
    select coalesce(f.card_id, s.card_id) as card_id, f.tags_hash
    from fresh f
    full join public.substitute_targets s on s.card_id = f.card_id
    where ${full} or f.card_id is null or s.card_id is null or s.tags_hash <> f.tags_hash
       or s.built_at < now() - make_interval(days => ${rebuildDays}::int)
    order by s.tags_hash is not distinct from f.tags_hash, case when s.tags_hash = f.tags_hash then s.built_at end, 1
  `;
  return {
    due: rows.flatMap((r) => (r.tags_hash === null ? [] : [{ id: r.card_id, hash: r.tags_hash }])),
    gone: rows.flatMap((r) => (r.tags_hash === null ? [r.card_id] : [])),
  };
}

/**
 * Clears the stored hash of every list these tags can reach as a candidate: the cards carrying any tag within two
 * steps of a common ancestor of one, which is the walk precompute_substitutes makes. A cleared list is rebuilt even if
 * the pass that cleared it runs out of time. Returns how many lists it cleared.
 */
async function markNear(sql: Sql, tagIds: string[]): Promise<number> {
  if (tagIds.length === 0) return 0;
  const rows = await sql<{ card_id: number }[]>`
    with changed as (
      select unnest(${tagIds}::uuid[]) as id
    ),
    up as (
      select tc.ancestor_id as id from public.tag_closure tc join changed c on c.id = tc.descendant_id where tc.depth <= 2
    ),
    near as (
      select tc.descendant_id as id from public.tag_closure tc join up on up.id = tc.ancestor_id where tc.depth <= 2
    )
    update public.substitute_targets s set tags_hash = ''
    where s.card_id in (select ct.card_id from public.card_tags ct join near n on n.id = ct.tag_id)
      and s.tags_hash <> ''
    returning s.card_id
  `;
  return rows.length;
}

/**
 * Tags switched on or off since the last pass make the lists of cards near them stale, through their candidates.
 * Their hashes are cleared and the new kill-switch state is stored.
 */
async function markFlipped(sql: Sql): Promise<number> {
  const [now] = await sql<{ disabled: string[] }[]>`
    select coalesce(array_agg(id::text order by id), '{}') as disabled from public.tags where disabled or deleted_at is not null
  `;
  const disabled = now?.disabled ?? [];
  const [state] = await sql<{ version: { disabled?: string[] } }[]>`select version from public.precompute_state where part = 'substitutes'`;
  const before = state?.version.disabled;
  let marked = 0;
  if (before) {
    const was = new Set(before);
    const is = new Set(disabled);
    const flipped = [...disabled.filter((id) => !was.has(id)), ...before.filter((id) => !is.has(id))];
    marked = await markNear(sql, flipped);
  }
  await sql`
    insert into public.precompute_state (part, version) values ('substitutes', ${sql.json({ disabled })})
    on conflict (part) do update set version = excluded.version, updated_at = now()
  `;
  return marked;
}

export interface SubstitutesResult {
  status: 'succeeded' | 'failed_sanity' | 'nothing_to_do';
  done: number;
  remaining: number;
}

/**
 * Rebuilds the lists that are due, newest reason first: new cards and changed ones, then the oldest lists. `full`
 * rebuilds every list; `budgetMs` stops after the batch that crosses it, so the worker's other duties don't wait an
 * hour on the first build. What isn't done is picked up by the next pass.
 */
export async function precomputeSubstitutes(
  sql: Sql,
  { full = false, force = false, budgetMs }: { full?: boolean; force?: boolean; budgetMs?: number } = {},
): Promise<SubstitutesResult> {
  const started = Date.now();
  const { depths, rebuildDays } = await loadDepths(sql);
  const flipped = await markFlipped(sql);
  const { due, gone } = await dueLists(sql, { depths, rebuildDays, full });
  if (due.length === 0 && gone.length === 0) return { status: 'nothing_to_do', done: 0, remaining: 0 };

  const start = await startRun(sql, 'precompute_substitutes', { uri: SUBSTITUTES_URI, updatedAt: new Date().toISOString() }, true);
  if (start.kind === 'skipped') return { status: 'nothing_to_do', done: 0, remaining: due.length };
  const runId = start.runId;
  const metrics: SyncMetrics = { due: due.length, flipped, gone: gone.length, targets: 0, rows: 0, rowsWritten: 0, rowsRemoved: 0 };

  try {
    if (gone.length > 0) {
      // Cards that left the catalog: their lists go (substitutes of theirs are filtered out when read).
      await sql`delete from public.card_substitutes where card_id = any (${gone}::int[])`;
      await sql`delete from public.substitute_targets where card_id = any (${gone}::int[])`;
    }

    let done = 0;
    for (let i = 0; i < due.length; i += BATCH_TARGETS) {
      if (budgetMs !== undefined && Date.now() - started > budgetMs) break;
      const batch = due.slice(i, i + BATCH_TARGETS);
      const lists: { id: number; rows: { card_id: number; tag_similarity: number; is_functional_twin: boolean }[] }[] = [];
      let next = 0;
      await Promise.all(
        Array.from({ length: PARALLEL_LISTS }, async () => {
          while (next < batch.length) {
            const { id } = batch[next++]!;
            const rows = await sql<{ card_id: number; tag_similarity: number; is_functional_twin: boolean }[]>`
              select card_id, tag_similarity, is_functional_twin
              from public.precompute_substitutes(${id}, ${depths.substitutesDepth})
            `;
            lists.push({ id, rows });
          }
        }),
      );

      if (i === 0 && !force && !full) {
        const had = await sql<{ card_id: number }[]>`
          select distinct card_id from public.card_substitutes where card_id = any (${batch.map((b) => b.id)}::int[])
        `;
        const emptied = lists.filter((l) => l.rows.length === 0 && had.some((h) => h.card_id === l.id)).length;
        if (had.length >= MIN_JUDGED_TARGETS && emptied > had.length * MAX_EMPTIED_SHARE) {
          const error = `sanity gate: ${emptied} of ${had.length} cards lost every substitute`;
          await finishRun(sql, runId, 'failed_sanity', { rowsRead: 0, metrics, error });
          console.error(`precompute_substitutes: ${error}. Lists unchanged; check the functional tag config, or re-run with --force.`);
          process.exitCode = 1;
          return { status: 'failed_sanity', done: 0, remaining: due.length };
        }
      }

      const db = await reserve(sql);
      try {
        await db`
          create temp table if not exists stg_substitutes (
            card_id integer not null, substitute_id integer not null, tag_similarity real not null, is_functional_twin boolean not null
          )
        `;
        await db`create temp table if not exists stg_targets (card_id integer primary key, tags_hash text not null)`;
        await db`truncate stg_substitutes, stg_targets`;
        const staged = await copyRows(
          db,
          'stg_substitutes',
          ['card_id', 'substitute_id', 'tag_similarity', 'is_functional_twin'],
          lists.flatMap((l) => l.rows.map((r) => [l.id, r.card_id, r.tag_similarity, r.is_functional_twin])),
        );
        await copyRows(
          db,
          'stg_targets',
          ['card_id', 'tags_hash'],
          batch.map((b) => [b.id, b.hash]),
        );
        await db`begin`;
        try {
          const [removed] = await db<{ n: number }[]>`
            with gone as (
              delete from public.card_substitutes s
              using stg_targets t
              where s.card_id = t.card_id
                and not exists (select 1 from stg_substitutes n where n.card_id = s.card_id and n.substitute_id = s.substitute_id)
              returning 1
            )
            select count(*)::int as n from gone
          `;
          // Update what moved beyond the tolerance, then insert what is new: an upsert would lock and log every unchanged row too, and a few new
          // cards nudge every idf, so every similarity moves a little.
          const [updated] = await db<{ n: number }[]>`
            with changed as (
              update public.card_substitutes s set tag_similarity = n.tag_similarity, is_functional_twin = n.is_functional_twin
              from stg_substitutes n
              where n.card_id = s.card_id and n.substitute_id = s.substitute_id
                and (s.is_functional_twin <> n.is_functional_twin or abs(s.tag_similarity - n.tag_similarity) >= ${SIMILARITY_TOLERANCE})
              returning 1
            )
            select count(*)::int as n from changed
          `;
          const [inserted] = await db<{ n: number }[]>`
            with added as (
              insert into public.card_substitutes (card_id, substitute_id, tag_similarity, is_functional_twin)
              select card_id, substitute_id, tag_similarity, is_functional_twin from stg_substitutes
              on conflict (card_id, substitute_id) do nothing
              returning 1
            )
            select count(*)::int as n from added
          `;
          const written = { n: (updated?.n ?? 0) + (inserted?.n ?? 0) };
          await db`
            insert into public.substitute_targets as s (card_id, tags_hash, built_at)
            select card_id, tags_hash, now() from stg_targets
            on conflict (card_id) do update set tags_hash = excluded.tags_hash, built_at = excluded.built_at
          `;
          await db`commit`;
          metrics.rows = (metrics.rows ?? 0) + staged;
          metrics.rowsWritten = (metrics.rowsWritten ?? 0) + (written?.n ?? 0);
          metrics.rowsRemoved = (metrics.rowsRemoved ?? 0) + (removed?.n ?? 0);
        } catch (err) {
          await db`rollback`.catch(() => {});
          throw err;
        }
      } finally {
        db.release();
      }
      done += batch.length;
      metrics.targets = done;
      await heartbeat(sql, runId, done);
    }

    const remaining = due.length - done;
    metrics.remaining = remaining;
    await finishRun(sql, runId, 'succeeded', {
      rowsRead: done,
      rowsChanged: (metrics.rowsWritten ?? 0) + (metrics.rowsRemoved ?? 0),
      metrics,
      // A rebuild carried over many passes refreshes the web caches once, when it's done: every slice clearing them sent
      // visitors to a database already busy with the rebuild.
      refreshCaches: remaining === 0,
      summary:
        `precompute_substitutes: ${done} of ${due.length} cards rebuilt (${metrics.rowsWritten} rows written, ` +
        `${metrics.rowsRemoved} removed)${remaining > 0 ? `; ${remaining} left for the next pass` : ''}`,
    });
    return { status: 'succeeded', done, remaining };
  } catch (err) {
    await finishRun(sql, runId, 'failed', { rowsRead: 0, error: err instanceof Error ? err.message : String(err) }).catch(() => {});
    throw err;
  }
}
