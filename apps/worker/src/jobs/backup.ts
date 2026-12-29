import { randomUUID } from 'node:crypto';
import { fromOneMoment, type Sql } from '../lib/db';
import { checkRecipient, encrypt, readBackup, seal } from '../lib/backup/archive';
import { b2, type B2 } from '../lib/backup/b2';
import { finishRun, startRun, type SyncMetrics } from '../lib/sync-runs';

/**
 * What a rebuild can't bring back, kept outside Supabase: an encrypted copy every night, and each account deletion within
 * minutes, so a restore can delete again what was deleted since its copy. Off until `app_config.backup.enabled` is true.
 * deploy/RECOVERY.md says how to get it back.
 */

export const NIGHTLY_PREFIX = 'nightly/';
export const DELETIONS_PREFIX = 'deletions/';
/** A table that lost more than this share of its rows since the last copy is reported. The copy is kept all the same. */
const MAX_LOST_SHARE = 0.2;
/** Below this many rows a few deletions are a large share. */
const MIN_ROWS_JUDGED = 50;
/** After a failure, how long until the next try. */
const RETRY_HOURS = 2;

export interface BackupStore {
  store: Pick<B2, 'upload'>;
  /** The age public key everything is encrypted to. */
  recipient: string;
}

/** The store the worker's environment names. Throws when it isn't all there. */
export function storeFromEnv(env: NodeJS.ProcessEnv = process.env): BackupStore {
  const need = (name: string) => {
    const value = env[name];
    if (!value) throw new Error(`backup: ${name} is not set`);
    return value;
  };
  const recipient = need('BACKUP_AGE_RECIPIENT');
  checkRecipient(recipient);
  return {
    recipient,
    store: b2({
      keyId: need('BACKUP_B2_KEY_ID'),
      key: need('BACKUP_B2_KEY'),
      bucket: need('BACKUP_B2_BUCKET'),
      ...(env.BACKUP_B2_API_URL ? { apiUrl: env.BACKUP_B2_API_URL } : {}),
    }),
  };
}

const rowsKey = (table: string) => `rows.${table}`;

/** Tables that lost too many rows since the last copy, in words. */
export function lostRows(now: SyncMetrics, before: SyncMetrics | null): string[] {
  return Object.entries(before ?? {}).flatMap(([key, had]) => {
    const has = now[key] ?? 0;
    return key.startsWith(rowsKey('')) && had >= MIN_ROWS_JUDGED && has < had * (1 - MAX_LOST_SHARE)
      ? [`${key.slice(rowsKey('').length)} has ${has} rows, from ${had}`]
      : [];
  });
}

/** One encrypted copy of everything in `BACKUP_TABLES`. */
export async function backupPlayers(sql: Sql, { store, recipient }: BackupStore): Promise<'succeeded' | 'failed_sanity'> {
  const start = await startRun(sql, 'player_backup', { uri: 'postgres:players', updatedAt: new Date().toISOString() }, true);
  if (start.kind === 'skipped') return 'succeeded';
  try {
    // The last copy that was stored, whether or not it was reported: a real drop is news once, not every night.
    const [last] = await sql<{ metrics: SyncMetrics }[]>`
      select metrics from public.sync_runs where job = 'player_backup' and metrics ? 'bytes' order by id desc limit 1
    `;
    const backup = await fromOneMoment(sql, readBackup);
    const sealed = await seal(backup, recipient);
    const { takenAt, tables } = backup.manifest;
    await store.upload(`${NIGHTLY_PREFIX}${takenAt.replace(/[:.]/g, '-')}.tar.gz.age`, sealed);
    const rows = tables.reduce((sum, table) => sum + table.rows, 0);
    const metrics: SyncMetrics = {
      bytes: sealed.length,
      tables: tables.length,
      ...Object.fromEntries(tables.map((table) => [rowsKey(table.name), table.rows])),
    };
    const lost = lostRows(metrics, last?.metrics ?? null);
    const status = lost.length > 0 ? 'failed_sanity' : 'succeeded';
    await finishRun(sql, start.runId, status, {
      rowsRead: rows,
      metrics,
      ...(lost.length > 0 ? { error: `The copy is stored, but tables shrank: ${lost.join('; ')}. The earlier copies are locked.` } : {}),
      summary: `player_backup: ${rows} rows of ${tables.length} tables, ${sealed.length} bytes encrypted`,
    });
    return status;
  } catch (err) {
    await finishRun(sql, start.runId, 'failed', { rowsRead: 0, error: err instanceof Error ? err.message : String(err) }).catch(() => {});
    throw err;
  }
}

/** Stores the account deletions no copy outside has yet. Each is marked only once it is stored. */
export async function keepDeletions(sql: Sql, { store, recipient }: BackupStore): Promise<number> {
  const waiting = await sql<{ user_id: string; deleted_at: Date }[]>`
    select user_id, deleted_at from public.account_deletions where stored_at is null order by deleted_at
  `;
  if (waiting.length === 0) return 0;
  const text = JSON.stringify(waiting.map(({ user_id, deleted_at }) => ({ userId: user_id, deletedAt: deleted_at.toISOString() })));
  // The name says when, never who.
  await store.upload(
    `${DELETIONS_PREFIX}${new Date().toISOString().replace(/[:.]/g, '-')}-${randomUUID()}.json.age`,
    await encrypt(Buffer.from(text), recipient),
  );
  await sql`update public.account_deletions set stored_at = now() where user_id = any (${waiting.map((row) => row.user_id)}::uuid[])`;
  return waiting.length;
}

/** The worker's part of it, on every pass: one short read unless something is due. */
export async function runBackups(sql: Sql, from: () => BackupStore = storeFromEnv): Promise<void> {
  const [row] = await sql<{ due: boolean; deletions: boolean }[]>`
    select exists (select 1 from public.account_deletions where stored_at is null) as deletions,
           extract(hour from now() at time zone 'utc') >= coalesce((c.value ->> 'hourUtc')::int, 0)
             and not exists (
               select 1 from public.sync_runs r
               where r.job = 'player_backup' and r.status in ('succeeded', 'failed_sanity')
                 and r.started_at >= date_trunc('day', now() at time zone 'utc') at time zone 'utc'
             )
             and not exists (
               select 1 from public.sync_runs r
               where r.job = 'player_backup' and r.started_at > now() - make_interval(hours => ${RETRY_HOURS})
             ) as due
    from public.app_config c where c.key = 'backup' and (c.value ->> 'enabled')::boolean
  `;
  if (!row || (!row.due && !row.deletions)) return;
  const to = from();
  // Deletions first: a copy that fails must not hold them up.
  if (row.deletions) await keepDeletions(sql, to);
  if (row.due) await backupPlayers(sql, to);
}
