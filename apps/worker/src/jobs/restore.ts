import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { decrypt, quoted, unseal, type Manifest } from '../lib/backup/archive';
import type { B2, FileVersion } from '../lib/backup/b2';
import { reserve, type ReservedSql, type Sql } from '../lib/db';
import { DELETIONS_PREFIX, NIGHTLY_PREFIX } from './backup';

/**
 * Puts a backup into an empty database that has the migrations, then deletes again every account deleted since it was
 * taken. All of it is one transaction: it is whole, checked and committed, or nothing happened. deploy/RECOVERY.md is
 * the procedure around it.
 */

/** Deletions stored shortly before the copy may be newer than what it read. */
const DELETIONS_OVERLAP_MS = 24 * 60 * 60 * 1000;

export interface Deletion {
  userId: string;
  deletedAt: string;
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

/** Every deletion stored since shortly before `takenAt`, hidden and superseded versions included. */
export async function deletionsSince(store: Pick<B2, 'versions' | 'download'>, takenAt: string, identity: string): Promise<Deletion[]> {
  const from = new Date(takenAt).getTime() - DELETIONS_OVERLAP_MS;
  const files = (await store.versions(DELETIONS_PREFIX)).filter((v) => v.action === 'upload' && v.uploadedAt.getTime() >= from);
  const lists = await Promise.all(
    files.map(
      async (file) => JSON.parse(Buffer.from(await decrypt(await store.download(file.fileId), identity)).toString('utf8')) as Deletion[],
    ),
  );
  return lists.flat();
}

async function requireEmpty(db: ReservedSql, manifest: Manifest): Promise<void> {
  const [row] = await db<{ players: number; schema: string }[]>`
    select (select count(*) from auth.users)::int + (select count(*) from public.decks)::int + (select count(*) from public.cards)::int as players,
           (select max(version) from supabase_migrations.schema_migrations) as schema
  `;
  if (!row || row.players > 0) throw new Error('restore: this database already holds accounts, decks or cards. Restore into a new one.');
  if (!row.schema || row.schema < manifest.schema)
    throw new Error(
      `restore: the backup is from schema ${manifest.schema} and this database has ${row.schema}. Apply the migrations first.`,
    );
}

/** References between tables with nothing at the other end, by constraint. */
async function orphans(db: ReservedSql, tables: readonly string[]): Promise<{ constraint: string; target: string; rows: number }[]> {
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

export async function restorePlayers(sql: Sql, sealed: Uint8Array, identity: string, deletions: readonly Deletion[]): Promise<Restored> {
  const { manifest, data } = await unseal(sealed, identity);
  const names = manifest.tables.map((table) => table.name);
  const db = await reserve(sql);
  try {
    await db`begin`;
    try {
      await requireEmpty(db, manifest);
      // Rows go in as they were: no trigger makes a second profile, and tables that point at each other can load in any
      // order. What foreign keys would have checked is checked below.
      await db`set local session_replication_role = replica`;
      for (const name of [...names].reverse()) await db.unsafe(`delete from ${quoted(name)}`);
      let total = 0;
      for (const table of manifest.tables) {
        const columns = table.columns.map((column) => `"${column}"`).join(', ');
        const into = await db.unsafe(`copy ${quoted(table.name)} (${columns}) from stdin`).writable();
        await pipeline(Readable.from([Buffer.from(data.get(table.name) ?? [])]), into);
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
