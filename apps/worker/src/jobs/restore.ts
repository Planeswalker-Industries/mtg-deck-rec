import { columnsOf, decrypt, quoted, type Backup, type Manifest } from '../lib/backup/archive';
import type { B2, FileVersion } from '../lib/backup/b2';
import { BACKUP_TABLES } from '../lib/backup/tables';
import { reserve, type ReservedSql, type Sql } from '../lib/db';
import { copyIn } from '../lib/serving';
import { DELETIONS_PREFIX, NIGHTLY_PREFIX } from './backup';

/**
 * Puts a backup into an empty database that has the migrations, then deletes again every account deleted since it was
 * taken. All of it is one transaction: it is whole, checked and committed, or nothing happened. deploy/RECOVERY.md is
 * the procedure around it.
 */

/** Deletions stored shortly before the copy may be newer than what it read. */
const DELETIONS_OVERLAP_MS = 24 * 60 * 60 * 1000;
/**
 * More accounts than this deleted again, and the restore stops for somebody to look. The lists are encrypted to a public
 * key, so whoever holds the worker's store key could have added one of their own.
 */
export const MAX_DELETED_AGAIN = 25;

export interface Deletion {
  userId: string;
  deletedAt: string;
}

/** One stored list of deletions; `deletions` is null for a file that isn't one. */
export interface DeletionFile {
  name: string;
  uploadedAt: Date;
  deletions: Deletion[] | null;
}

export interface Restored {
  manifest: Manifest;
  rows: number;
  /** Accounts in the copy that were deleted after it was taken, and are deleted again. */
  deletedAgain: number;
  /** References to rows only the syncs bring, by constraint: gone once the catalog is synced. */
  waitingForCatalog: Record<string, number>;
}

/**
 * The copies there are, newest first. Read from the versions, never from the names: whoever holds the worker's key can hide
 * a name or upload it again, but the version underneath stays, locked.
 */
export async function listBackups(store: Pick<B2, 'versions'>): Promise<(FileVersion & { hidden: boolean; superseded: boolean })[]> {
  const versions = await store.versions(NIGHTLY_PREFIX);
  return versions
    .filter((version) => version.action === 'upload')
    .map((version) => {
      const later = versions.filter((other) => other.name === version.name && other.uploadedAt > version.uploadedAt);
      return {
        ...version,
        hidden: later.some((other) => other.action === 'hide'),
        superseded: later.some((other) => other.action === 'upload'),
      };
    });
}

/**
 * Every list of deletions stored since shortly before `takenAt`, hidden and superseded versions included. One that can't be
 * read is named and passed over: anything may have been put there, and it must not keep the others from being repeated.
 */
export async function deletionsSince(store: Pick<B2, 'versions' | 'download'>, takenAt: string, identity: string): Promise<DeletionFile[]> {
  const from = new Date(takenAt).getTime() - DELETIONS_OVERLAP_MS;
  const files = (await store.versions(DELETIONS_PREFIX)).filter((v) => v.action === 'upload' && v.uploadedAt.getTime() >= from);
  return Promise.all(
    files.map(async ({ fileId, name, uploadedAt }) => {
      // Outside the guard: a store that fails is no unreadable file, and the restore must not go on without it.
      const data = await store.download(fileId);
      return { name, uploadedAt, deletions: await readDeletions(data, identity) };
    }),
  );
}

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

async function readDeletions(data: Uint8Array, identity: string): Promise<Deletion[] | null> {
  try {
    const list = JSON.parse(Buffer.from(await decrypt(data, identity)).toString('utf8')) as Deletion[];
    return Array.isArray(list) && list.every((one) => UUID.test(one.userId)) ? list : null;
  } catch {
    return null;
  }
}

async function requireEmpty(db: ReservedSql, manifest: Manifest): Promise<void> {
  const [row] = await db<{ players: number; schema: string }[]>`
    select (select count(*) from auth.users)::int + (select count(*) from public.decks)::int + (select count(*) from public.cards)::int as players,
           (select max(version) from supabase_migrations.schema_migrations) as schema
  `;
  if (!row || row.players > 0) throw new Error('restore: this database already holds accounts, decks or cards. Restore into a new one.');
  // Neither older nor newer: a newer migration may have added a setting or filled a column, and this puts the old rows back
  // over it, with the migration on record as done.
  if (row.schema !== manifest.schema)
    throw new Error(
      `restore: the backup is from schema ${manifest.schema} and this database has ${row.schema}. Apply the migrations up to that one, restore, then apply the rest.`,
    );
}

/** Every table and column the copy names must be one of ours and none may be left out: checked before anything is written. */
async function requireShape(db: Sql, manifest: Manifest): Promise<void> {
  const problems: string[] = [];
  const named = manifest.tables.map((table) => table.name);
  const ours = BACKUP_TABLES.map((table) => table.name);
  for (const name of named) if (!ours.includes(name)) problems.push(`${name} is no table a backup holds`);
  for (const name of ours) if (named.filter((one) => one === name).length !== 1) problems.push(`${name} is not in it once`);
  for (const { name, columns } of manifest.tables.filter((table) => ours.includes(table.name))) {
    const has = new Set(await columnsOf(db, name));
    const odd = [...columns.filter((column) => !has.has(column)), ...[...has].filter((column) => !columns.includes(column))];
    if (odd.length > 0 || new Set(columns).size !== columns.length)
      problems.push(`${name} differs in ${odd.join(', ') || 'a repeated column'}`);
  }
  if (problems.length > 0)
    throw new Error(`restore: the copy doesn't fit this database: ${problems.join('; ')}. Check out the release it was taken by.`);
}

/** References between tables with nothing at the other end, by constraint. */
async function orphans(db: Sql, tables: readonly string[]): Promise<{ constraint: string; target: string; rows: number }[]> {
  const keys = await db<{ name: string; child: string; parent: string; cols: string[]; refs: string[] }[]>`
    select c.conname as name, cn.nspname || '.' || cr.relname as child, pn.nspname || '.' || pr.relname as parent,
           (select array_agg(a.attname::text order by k.ord) from unnest(c.conkey) with ordinality k (num, ord)
              join pg_attribute a on a.attrelid = c.conrelid and a.attnum = k.num) as cols,
           (select array_agg(a.attname::text order by k.ord) from unnest(c.confkey) with ordinality k (num, ord)
              join pg_attribute a on a.attrelid = c.confrelid and a.attnum = k.num) as refs
    from pg_constraint c
    join pg_class cr on cr.oid = c.conrelid join pg_namespace cn on cn.oid = cr.relnamespace
    join pg_class pr on pr.oid = c.confrelid join pg_namespace pn on pn.oid = pr.relnamespace
    where c.contype = 'f' and cn.nspname || '.' || cr.relname = any (${[...tables]}::text[])
  `;
  const found: { constraint: string; target: string; rows: number }[] = [];
  for (const key of keys) {
    const [row] = await db.unsafe<{ n: number }[]>(
      `select count(*)::int as n from ${quoted(key.child)} x where ${key.cols.map((c) => `x."${c}" is not null`).join(' and ')}
         and not exists (select 1 from ${quoted(key.parent)} p where ${key.cols.map((c, i) => `p."${key.refs[i]}" = x."${c}"`).join(' and ')})`,
    );
    if (row && row.n > 0) found.push({ constraint: `${key.child} ${key.name}`, target: key.parent, rows: row.n });
  }
  return found;
}

/** References from the restored tables that still point at nothing: after the syncs there should be none. */
export const looseReferences = (sql: Sql) =>
  orphans(
    sql,
    BACKUP_TABLES.map((table) => table.name),
  );

export async function restorePlayers(
  sql: Sql,
  { manifest, data }: Backup,
  deletions: readonly Deletion[],
  { maxDeletedAgain = MAX_DELETED_AGAIN }: { maxDeletedAgain?: number } = {},
): Promise<Restored> {
  const names = manifest.tables.map((table) => table.name);
  const db = await reserve(sql);
  try {
    await db`begin`;
    try {
      await requireEmpty(db, manifest);
      await requireShape(db, manifest);
      // Rows go in as they were: no trigger makes a second profile, and tables that point at each other can load in any
      // order. What foreign keys would have checked is checked below.
      await db`set local session_replication_role = replica`;
      for (const name of [...names].reverse()) await db.unsafe(`delete from ${quoted(name)}`);
      let total = 0;
      for (const table of manifest.tables) {
        await copyIn(
          db,
          quoted(table.name),
          table.columns.map((column) => `"${column}"`),
          [data.get(table.name) ?? new Uint8Array()],
        );
        const [held] = await db.unsafe<{ n: number }[]>(`select count(*)::int as n from ${quoted(table.name)}`);
        if (held?.n !== table.rows) throw new Error(`restore: ${table.name} has ${held?.n} rows where the backup has ${table.rows}`);
        total += table.rows;
      }
      // Numbered ids go on after the highest one restored.
      const counters = await db<{ sequence: string; child: string; column: string }[]>`
        select s.oid::regclass::text as sequence, n.nspname || '.' || t.relname as child, a.attname as column
        from pg_depend d join pg_class s on s.oid = d.objid and s.relkind = 'S'
        join pg_class t on t.oid = d.refobjid join pg_namespace n on n.oid = t.relnamespace
        join pg_attribute a on a.attrelid = t.oid and a.attnum = d.refobjsubid
        where d.classid = 'pg_class'::regclass and d.deptype in ('a', 'i') and n.nspname || '.' || t.relname = any (${names}::text[])
      `;
      for (const { sequence, child, column } of counters)
        await db.unsafe(`select setval('${sequence}', greatest(coalesce((select max("${column}") from ${quoted(child)}), 0), 1))`);
      await db`set local session_replication_role = origin`;

      // The site's own deletion, trigger and cascades included. The copy's own list is there too, for a deletion that ran
      // while it was being taken.
      const again = await db<{ id: string }[]>`
        delete from auth.users u
        where u.id = any (${deletions.map((deletion) => deletion.userId)}::uuid[]) or exists (select 1 from public.account_deletions d where d.user_id = u.id)
        returning u.id
      `;
      if (again.length > maxDeletedAgain)
        throw new Error(
          `restore: ${again.length} accounts would be deleted again, more than ${maxDeletedAgain}. Look at the lists named above; if they are ours, run it again with --max-deletions ${again.length}.`,
        );
      // A source that had refused us is switched off in a table of the crawl's own, which is not in the copy.
      await db`
        update crawl.state set disabled = true, disabled_at = now(), disabled_reason = 'Restored from a backup: check that this source had not refused us'
        where not disabled
      `;
      const loose = await orphans(db, names);
      const broken = loose.filter(({ target }) => names.includes(target));
      if (broken.length > 0)
        throw new Error(`restore: rows point at nothing: ${broken.map(({ constraint, rows }) => `${constraint} (${rows})`).join(', ')}`);
      await db`commit`;
      return {
        manifest,
        rows: total,
        deletedAgain: again.length,
        waitingForCatalog: Object.fromEntries(loose.map(({ constraint, rows }) => [constraint, rows])),
      };
    } catch (err) {
      await db`rollback`.catch(() => {});
      throw err;
    }
  } finally {
    db.release();
  }
}
