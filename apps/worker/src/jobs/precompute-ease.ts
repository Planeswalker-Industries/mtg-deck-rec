import { createHash } from 'node:crypto';
import { EASE_MAX_ITEMS, packedEaseRows, type EaseModel, type EaseOptions } from '@mtg/core/scoring';
import { IDENTITIES, loadUncountedSources } from '../lib/corpus';
import { reserve, type ReservedSql, type Sql } from '../lib/db';
import { EasePool } from '../lib/ease-pool';
import { copyRows } from '../lib/serving';
import { finishRun, heartbeat, startRun, SYNC_RUN_STALE_AFTER } from '../lib/sync-runs';

const JOB = 'precompute_ease';
/** Keep CPU and the number of resident Gram matrices bounded on the serving worker. */
const MAX_FIT_WORKERS = 2;
const WEIGHT_COLUMNS = ['card_id', 'weights'];

export interface EaseSettings {
  enabled: boolean;
  scheduled: boolean;
  generation: number;
  links: number;
  ridgeShare: number;
  maxItems: number;
  minSupport: number;
  minDecks: number;
  refreshDays: number;
}

export type ModelKey =
  { commanderKey: number; commanders: number[]; identity: null } | { commanderKey: null; commanders: null; identity: number };

interface ModelRow {
  id: number;
  deck_hash: Buffer;
}

interface DeckRow {
  card_ids: number[];
  content_hash: string;
  source: string;
}

interface ModelWork {
  key: ModelKey;
  prior: ModelRow | null;
}

type FitResult =
  | { kind: 'unchanged'; prior: ModelRow }
  | { kind: 'removed'; prior: ModelRow | null }
  | { kind: 'fit'; key: ModelKey; prior: ModelRow | null; model: EaseModel; hash: Buffer };

async function loadSettings(sql: Sql): Promise<EaseSettings | null> {
  const [row] = await sql<{ value: Partial<EaseSettings> | null }[]>`select value from public.app_config where key = 'ease'`;
  if (!row?.value) return null;
  const { enabled, scheduled, generation, links, ridgeShare, maxItems, minSupport, minDecks, refreshDays } = row.value;
  if (
    typeof enabled !== 'boolean' ||
    typeof scheduled !== 'boolean' ||
    generation === undefined ||
    !Number.isSafeInteger(generation) ||
    generation < 0 ||
    links === undefined ||
    !Number.isSafeInteger(links) ||
    links < 1 ||
    links > EASE_MAX_ITEMS ||
    ridgeShare === undefined ||
    !Number.isFinite(ridgeShare) ||
    ridgeShare <= 0 ||
    maxItems === undefined ||
    !Number.isSafeInteger(maxItems) ||
    maxItems < 2 ||
    maxItems > EASE_MAX_ITEMS ||
    minSupport === undefined ||
    !Number.isSafeInteger(minSupport) ||
    minSupport < 1 ||
    minDecks === undefined ||
    !Number.isSafeInteger(minDecks) ||
    minDecks < 1 ||
    refreshDays === undefined ||
    !Number.isSafeInteger(refreshDays) ||
    refreshDays < 1
  )
    throw new Error('Invalid app_config.ease settings');
  return { enabled, scheduled, generation, links, ridgeShare, maxItems, minSupport, minDecks, refreshDays };
}

const sourceUri = ({ generation }: EaseSettings) => `postgres:corpus.decks?easeGeneration=${generation}`;

export async function scheduledEase(sql: Sql, retryHours: number): Promise<EaseSettings | null> {
  const settings = await loadSettings(sql);
  if (!settings?.scheduled) return null;
  const uri = sourceUri(settings);
  const [row] = await sql<{ due: boolean }[]>`
    select not exists (
      select 1 from public.sync_runs where job = ${JOB} and source_uri = ${uri} and status = 'succeeded'
        and finished_at > now() - make_interval(days => ${settings.refreshDays})
    ) and not exists (
      select 1 from public.sync_runs where job = ${JOB} and (
        (status = 'running' and heartbeat_at >= now() - ${SYNC_RUN_STALE_AFTER}::interval)
        or (source_uri = ${uri} and status = 'failed' and finished_at > now() - make_interval(hours => ${retryHours}))
      )
    ) as due
  `;
  return row?.due ? settings : null;
}

/** The same first-source rule as key pairs, keeping multiple copies from the winning source. */
export function easeFitDecks(rows: readonly DeckRow[], catalog: ReadonlySet<number>): number[][] {
  const firstSource = new Map<string, string>();
  const decks: number[][] = [];
  for (const row of rows) {
    const first = firstSource.get(row.content_hash);
    if (first !== undefined && first !== row.source) continue;
    if (first === undefined) firstSource.set(row.content_hash, row.source);
    decks.push(row.card_ids.filter((id) => catalog.has(id)).sort((a, b) => a - b));
  }
  return decks;
}

/** Model inputs are unordered sets of cards, with one row per counted deck including repeated rows. */
export function easeFitHash(decks: readonly (readonly number[])[], options: EaseOptions, generation: number, links: number | null): Buffer {
  const hash = createHash('sha256');
  hash.update(JSON.stringify([generation, links, options.lambdaShare, options.minSupport, options.maxItems]));
  for (const deck of decks.map((cards) => cards.join(',')).sort()) hash.update(`\n${deck}`);
  return hash.digest();
}

export type EaseFitPlan = { kind: 'removed' } | { kind: 'unchanged' } | { kind: 'fit'; options: EaseOptions; hash: Buffer };

/**
 * What a model's decks call for: a commander under `minDecks` loses its model (the colour model takes over), the same
 * inputs as the published model keep it, anything else is fitted. Colour models have no deck floor.
 */
export function easeFitPlan(
  decks: readonly (readonly number[])[],
  key: ModelKey,
  prior: { deck_hash: Buffer } | null,
  settings: EaseSettings,
): EaseFitPlan {
  if (key.commanderKey !== null && decks.length < settings.minDecks) return { kind: 'removed' };
  const options = { lambdaShare: settings.ridgeShare, minSupport: settings.minSupport, maxItems: settings.maxItems };
  const hash = easeFitHash(decks, options, settings.generation, key.commanderKey === null ? null : settings.links);
  return prior?.deck_hash.equals(hash) ? { kind: 'unchanged' } : { kind: 'fit', options, hash };
}

/**
 * Fits `size` targets at a time and merges each batch in order. A stop is seen between merges, never inside one, so
 * every published model stays whole; what was not merged stays due for the next run.
 */
export async function runEaseBatches<W, R>(
  work: readonly W[],
  size: number,
  fit: (target: W) => Promise<R>,
  merge: (result: R) => Promise<void>,
  { signal, afterBatch }: { signal?: AbortSignal; afterBatch?: () => Promise<void> } = {},
): Promise<void> {
  for (let i = 0; i < work.length && !signal?.aborted; i += size) {
    const results = await Promise.allSettled(work.slice(i, i + size).map(fit));
    for (const result of results) {
      if (result.status === 'rejected') throw result.reason;
      if (signal?.aborted) return;
      await merge(result.value);
    }
    await afterBatch?.();
  }
}

async function workDue(db: ReservedSql, settings: EaseSettings, force: boolean): Promise<ModelWork[]> {
  const rows = await db<
    {
      commander_key: number | null;
      commanders: number[] | null;
      identity: number | null;
      model_id: number | null;
      deck_hash: Buffer | null;
    }[]
  >`
    with targets as (
      select k.id as commander_key,
             case when k.commander_2 is null then array[k.commander_1] else array[k.commander_1, k.commander_2] end as commanders,
             null::integer as identity, m.id as model_id, m.deck_hash, m.checked_at, m.generation, m.links,
             ${settings.links}::int as wanted_links
      from public.commander_keys k
      left join public.commander_stats s on s.commander_key_id = k.id
      left join public.ease_models m on m.commander_key_id = k.id
      where s.deck_count >= ${settings.minDecks} or m.id is not null
      union all
      select null, null, g.identity, m.id, m.deck_hash, m.checked_at, m.generation, m.links, null
      from generate_series(0, ${IDENTITIES - 1}::int) as g(identity)
      left join public.ease_models m on m.color_identity = g.identity
    )
    select commander_key, commanders, identity, model_id, deck_hash from targets
    where ${force} or model_id is null or generation <> ${settings.generation}
      or links is distinct from wanted_links
      or checked_at <= now() - make_interval(days => ${settings.refreshDays})
    order by commander_key nulls last, identity
  `;
  return rows.map((row) => ({
    key:
      row.commander_key === null
        ? { commanderKey: null, commanders: null, identity: row.identity! }
        : { commanderKey: row.commander_key, commanders: row.commanders!, identity: null },
    prior: row.model_id === null ? null : { id: row.model_id, deck_hash: row.deck_hash! },
  }));
}

async function fitModel(
  db: ReservedSql,
  { key, prior }: ModelWork,
  settings: EaseSettings,
  excludeSources: string[],
  catalog: ReadonlySet<number>,
  pool: EasePool,
): Promise<FitResult> {
  const target = key.commanders === null ? db`color_identity = ${key.identity}` : db`commander_card_ids = ${key.commanders}::int[]`;
  const rows = await db<DeckRow[]>`
    select corpus.counted_card_ids(card_ids, app_placed_card_ids) as card_ids, encode(content_hash, 'hex') as content_hash, source
    from corpus.decks where ${target} and source <> all(${excludeSources}::text[])
    order by id
  `;
  const decks = easeFitDecks(rows, catalog);
  const plan = easeFitPlan(decks, key, prior, settings);
  if (plan.kind !== 'fit') return plan.kind === 'unchanged' ? { kind: 'unchanged', prior: prior! } : { kind: 'removed', prior };
  const model = await pool.fit(decks, plan.options);
  return model ? { kind: 'fit', key, prior, model, hash: plan.hash } : { kind: 'removed', prior };
}

async function mergeModel(db: ReservedSql, result: FitResult, settings: EaseSettings): Promise<number> {
  if (result.kind === 'unchanged') {
    await db`update public.ease_models set checked_at = now() where id = ${result.prior.id}`;
    return 0;
  }
  if (result.kind === 'removed') {
    if (!result.prior) return 0;
    await db`delete from public.ease_models where id = ${result.prior.id}`;
    return 1;
  }

  const { key, model, prior, hash } = result;
  const links = key.commanderKey === null ? null : settings.links;
  const cards = Array.from(model.items);
  const weights = packedEaseRows(model, cards, links);
  await db`begin`;
  try {
    // A new model needs its parent for the weight rows. The enclosing transaction makes both visible together.
    const id =
      prior?.id ??
      (
        await db<{ id: number }[]>`
      insert into public.ease_models (commander_key_id, color_identity, card_ids, deck_hash, generation, links)
      values (${key.commanderKey}, ${key.identity}, ${cards}::int[], ${hash}, ${settings.generation}, ${links})
      returning id
    `
      )[0]!.id;
    await db`truncate stg_ease_weights`;
    await copyRows(
      db,
      'stg_ease_weights',
      WEIGHT_COLUMNS,
      Array.from(weights, ([card, bytes]) => [card, `\\x${Buffer.from(bytes).toString('hex')}`] as const),
    );
    const updated = await db`
      update public.ease_weights w set weights = s.weights
      from stg_ease_weights s
      where w.model_id = ${id} and w.card_id = s.card_id and w.weights is distinct from s.weights
    `;
    const inserted = await db`
      insert into public.ease_weights (model_id, card_id, weights)
      select ${id}, s.card_id, s.weights from stg_ease_weights s
      where not exists (select 1 from public.ease_weights w where w.model_id = ${id} and w.card_id = s.card_id)
    `;
    const removed = await db`
      delete from public.ease_weights w where w.model_id = ${id}
        and not exists (select 1 from stg_ease_weights s where s.card_id = w.card_id)
    `;
    if (prior) {
      await db`
        update public.ease_models
        set card_ids = ${cards}::int[], deck_hash = ${hash}, generation = ${settings.generation}, links = ${links},
            fitted_at = now(), checked_at = now()
        where id = ${id}
      `;
    }
    await db`commit`;
    return updated.count + inserted.count + removed.count + 1;
  } catch (error) {
    await db`rollback`.catch(() => {});
    throw error;
  }
}

export async function precomputeEase(
  sql: Sql,
  { force = false, signal, settings: supplied }: { force?: boolean; signal?: AbortSignal; settings?: EaseSettings } = {},
): Promise<void> {
  const settings = supplied ?? (await loadSettings(sql));
  if (!settings) throw new Error('precompute_ease needs the app_config.ease migration');
  const start = await startRun(sql, JOB, { uri: sourceUri(settings), updatedAt: new Date().toISOString() }, true);
  if (start.kind === 'skipped') return;
  let db: ReservedSql | undefined;
  let pool: EasePool | undefined;
  let checked = 0;
  let changed = 0;
  let fitted = 0;
  try {
    const [excludeSources, cards] = await Promise.all([loadUncountedSources(sql), sql<{ id: number }[]>`select id from public.cards`]);
    const catalog = new Set(cards.map(({ id }) => id));
    db = await reserve(sql);
    const conn = db;
    const work = await workDue(conn, settings, force);
    await db`create temp table if not exists stg_ease_weights (card_id integer primary key, weights bytea not null)`;
    const fitting = new EasePool(Math.min(MAX_FIT_WORKERS, EasePool.recommendedSize()));
    pool = fitting;
    await runEaseBatches(
      work,
      fitting.size,
      (target) => fitModel(conn, target, settings, excludeSources, catalog, fitting),
      async (result) => {
        changed += await mergeModel(conn, result, settings);
        if (result.kind === 'fit') fitted++;
        checked++;
      },
      { ...(signal ? { signal } : {}), afterBatch: async () => void (await heartbeat(sql, start.runId, checked)) },
    );
    await finishRun(sql, start.runId, signal?.aborted ? 'abandoned' : 'succeeded', {
      rowsRead: checked,
      rowsChanged: changed,
      metrics: { checked, fitted, changed, generation: settings.generation },
      summary: `${JOB}: ${checked} models checked, ${fitted} fitted (${changed} rows changed)`,
      ...(signal?.aborted ? { error: 'stopped when the worker shut down' } : {}),
    });
  } catch (error) {
    await finishRun(sql, start.runId, 'failed', { rowsRead: checked, rowsChanged: changed, error: String(error) }).catch(() => {});
    throw error;
  } finally {
    db?.release();
    await pool?.close();
  }
}
