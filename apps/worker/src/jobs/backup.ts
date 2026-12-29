import { randomUUID } from 'node:crypto';
import { fromOneMoment, type Sql } from '../lib/db';
import { checkRecipient, encrypt, readBackup, receiptLine, seal } from '../lib/backup/archive';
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
/** After a failed copy, how long until the next try. */
const RETRY_HOURS = 2;
/** After a deletion couldn't be stored, how long until the next try: a store that is down isn't asked on every pass. */
const DELETIONS_RETRY_MS = 10 * 60_000;
/** A deletion older than any copy can be needs no repeating (`deletions/` is kept as long). */
const DELETIONS_KEPT_DAYS = 40;

export interface BackupStore {
  store: Pick<B2, 'upload' | 'problems'>;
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
      addsOnly: true,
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

/** Every way to send anything goes through here, the command line's too. */
async function requireSwitchedOn(sql: Sql): Promise<void> {
  const [row] = await sql<{ on: boolean }[]>`
    select coalesce((value ->> 'enabled')::boolean, false) as on from public.app_config where key = 'backup'
  `;
  if (!row?.on) throw new Error('backup: app_config.backup is switched off, so nothing is sent');
}

/** One encrypted copy of everything in `BACKUP_TABLES`. */
export async function backupPlayers(sql: Sql, from: () => BackupStore = storeFromEnv): Promise<'succeeded' | 'failed_sanity'> {
  await requireSwitchedOn(sql);
  const start = await startRun(sql, 'player_backup', { uri: 'postgres:players', updatedAt: new Date().toISOString() }, true);
  if (start.kind === 'skipped') return 'succeeded';
  try {
    // Inside the run, so a worker without its key shows as a failed run and not as silence.
    const { store, recipient } = from();
    // The last copy that was stored, whether or not it was reported: a real drop is news once, not every night.
    const [last] = await sql<{ metrics: SyncMetrics }[]>`
      select metrics from public.sync_runs where job = 'player_backup' and metrics ? 'bytes' order by id desc limit 1
    `;
    const backup = await fromOneMoment(sql, readBackup);
    const sealed = await seal(backup, recipient);
    const { takenAt, tables } = backup.manifest;
    const { fileId } = await store.upload(`${NIGHTLY_PREFIX}${takenAt.replace(/[:.]/g, '-')}.tar.gz.age`, sealed);
    const rows = tables.reduce((sum, table) => sum + table.rows, 0);
    const metrics: SyncMetrics = {
      bytes: sealed.length,
      tables: tables.length,
      ...Object.fromEntries(tables.map((table) => [rowsKey(table.name), table.rows])),
    };
    const wrong = [...lostRows(metrics, last?.metrics ?? null), ...(await store.problems())];
    const status = wrong.length > 0 ? 'failed_sanity' : 'succeeded';
    await finishRun(sql, start.runId, status, {
      rowsRead: rows,
      // The daily email carries the receipt (admin_alerts_digest).
      metrics: { ...metrics, receipt: receiptLine(backup.manifest, sealed, fileId) },
      ...(wrong.length > 0 ? { error: `The copy is stored, but: ${wrong.join('; ')}.` } : {}),
      summary: `player_backup: ${rows} rows of ${tables.length} tables, ${sealed.length} bytes encrypted`,
    });
    return status;
  } catch (err) {
    await finishRun(sql, start.runId, 'failed', { rowsRead: 0, error: err instanceof Error ? err.message : String(err) }).catch(() => {});
    throw err;
  }
}

/** Stores the account deletions no copy outside has yet. Each is marked only once it is stored. */
export async function keepDeletions(sql: Sql, from: () => BackupStore = storeFromEnv): Promise<number> {
  await requireSwitchedOn(sql);
  const waiting = await sql<{ user_id: string; deleted_at: Date }[]>`
    select user_id, deleted_at from public.account_deletions where stored_at is null order by deleted_at
  `;
  if (waiting.length > 0) {
    const { store, recipient } = from();
    const text = JSON.stringify(waiting.map(({ user_id, deleted_at }) => ({ userId: user_id, deletedAt: deleted_at.toISOString() })));
    // The name says when, never who.
    await store.upload(
      `${DELETIONS_PREFIX}${new Date().toISOString().replace(/[:.]/g, '-')}-${randomUUID()}.json.age`,
      await encrypt(Buffer.from(text), recipient),
    );
    await sql`update public.account_deletions set stored_at = now() where user_id = any (${waiting.map((row) => row.user_id)}::uuid[])`;
  }
  await sql`
    delete from public.account_deletions
    where stored_at is not null and deleted_at < now() - make_interval(days => ${DELETIONS_KEPT_DAYS})
  `;
  return waiting.length;
}

let deletionsAfter = 0;

/**
 * The worker's part of it: one short read unless something is due. It runs beside the loop, since a store that stalls can
 * take minutes to say so, and a copy that fails doesn't hold up the deletions, nor they it.
 */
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
  if (!row) return;
  const failures: unknown[] = [];
  // With the nightly copy at the latest, so old deletions are let go even when none is waiting.
  if ((row.deletions && Date.now() >= deletionsAfter) || row.due)
    await keepDeletions(sql, from).catch((err: unknown) => {
      deletionsAfter = Date.now() + DELETIONS_RETRY_MS;
      failures.push(err);
    });
  if (row.due) await backupPlayers(sql, from).catch((err: unknown) => failures.push(err));
  if (failures.length > 0) throw failures[0];
}
