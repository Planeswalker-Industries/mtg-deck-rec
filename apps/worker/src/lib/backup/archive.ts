import { createHash } from 'node:crypto';
import { gunzipSync, gzipSync } from 'node:zlib';
import { Decrypter, Encrypter } from 'age-encryption';
import type { ReservedSql, Sql } from '../db';
import { packTar, unpackTar } from './tar';
import { BACKUP_TABLES } from './tables';

/**
 * A backup is a tar of one file a table, as Postgres's COPY writes it, and a manifest; gzipped, then encrypted with age to
 * a public key. Only the private key opens it, and the worker never has that. `age -d`, `tar` and `\copy` alone are enough
 * to get everything back (deploy/RECOVERY.md).
 */

const FORMAT = 1;
const MANIFEST = 'manifest.json';
/** What a public key looks like. A private one must never be given to the worker. */
const RECIPIENT = /^age1[0-9a-z]{58,}$/;

export interface TableEntry {
  name: string;
  columns: string[];
  rows: number;
  sha256: string;
}
export interface Manifest {
  format: number;
  takenAt: string;
  /** The newest migration the database had: restore into a schema at least this new. */
  schema: string;
  tables: TableEntry[];
}
export interface Backup {
  manifest: Manifest;
  data: Map<string, Uint8Array>;
}

const sha256 = (data: Uint8Array) => createHash('sha256').update(data).digest('hex');
/** COPY's text format writes a newline inside a value as \n, so each line is one row. */
const rowsIn = (data: Uint8Array) => data.reduce((rows, byte) => rows + (byte === 0x0a ? 1 : 0), 0);
export const quoted = (name: string) =>
  name
    .split('.')
    .map((part) => `"${part}"`)
    .join('.');

/**
 * What COPY sends for a query. postgres.js 3.4 pauses its socket when a chunk fills the stream's buffer and resumes it on
 * the next read; when that chunk was the last there is no next read, and the connection's next query never hears its
 * answer. Asking for one more read once the stream has ended resumes it.
 */
async function copyOut(db: ReservedSql, query: string): Promise<Buffer> {
  const stream = await db.unsafe(`copy (${query}) to stdout`).readable();
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(chunk as Buffer);
  stream._read(0);
  return Buffer.concat(chunks);
}

/** A table's columns in order, without those the database works out itself. */
export async function columnsOf(db: Sql, table: string): Promise<string[]> {
  const columns = await db<{ name: string }[]>`
    select attname as name from pg_attribute
    where attrelid = ${table}::regclass and attnum > 0 and not attisdropped and attgenerated = '' order by attnum
  `;
  return columns.map((column) => column.name);
}

/** Reads every table of the backup. Call it inside `fromOneMoment`, or a deck could be there without its cards. */
export async function readBackup(db: ReservedSql): Promise<Backup> {
  const [at] = await db<{ taken_at: Date; schema: string }[]>`
    select now() as taken_at, (select max(version) from supabase_migrations.schema_migrations) as schema
  `;
  if (!at) throw new Error('backup: the database gave no time');
  const manifest: Manifest = { format: FORMAT, takenAt: at.taken_at.toISOString(), schema: at.schema, tables: [] };
  const data = new Map<string, Uint8Array>();
  for (const { name, blank = [] } of BACKUP_TABLES) {
    const columns = await columnsOf(db, name);
    for (const column of blank) if (!columns.includes(column)) throw new Error(`backup: ${name} has no ${column} to leave out`);
    const selected = columns.map((column) => (blank.includes(column) ? `''::text as "${column}"` : `"${column}"`));
    const rows = await copyOut(db, `select ${selected.join(', ')} from ${quoted(name)}`);
    data.set(name, rows);
    manifest.tables.push({ name, columns, rows: rowsIn(rows), sha256: sha256(rows) });
  }
  return { manifest, data };
}

export function checkRecipient(recipient: string): void {
  if (!RECIPIENT.test(recipient)) throw new Error('backup: BACKUP_AGE_RECIPIENT is not an age public key (age1…)');
}

export async function encrypt(plain: Uint8Array, recipient: string): Promise<Uint8Array> {
  checkRecipient(recipient);
  const encrypter = new Encrypter();
  encrypter.addRecipient(recipient);
  return encrypter.encrypt(plain);
}

export async function decrypt(sealed: Uint8Array, identity: string): Promise<Uint8Array> {
  const decrypter = new Decrypter();
  decrypter.addIdentity(identity);
  return decrypter.decrypt(sealed);
}

export function seal({ manifest, data }: Backup, recipient: string): Promise<Uint8Array> {
  const files = manifest.tables.map(({ name }) => ({ name: `${name}.copy`, data: data.get(name) ?? new Uint8Array() }));
  const text = Buffer.from(JSON.stringify(manifest, null, 2));
  return encrypt(gzipSync(packTar([{ name: MANIFEST, data: text }, ...files], new Date(manifest.takenAt))), recipient);
}

/**
 * What the owner keeps of a stored copy, in the daily email: outside the database, the worker and Backblaze, so a copy that
 * somebody else put there can't pass for it.
 */
export interface Receipt {
  takenAt: string;
  fileId: string;
  sha256: string;
  rows: number;
}
const RECEIPT = /^taken (\S+) file (\S+) sha256 ([0-9a-f]{64}) rows (\d+)$/;

const rowsOf = (manifest: Manifest) => manifest.tables.reduce((sum, table) => sum + table.rows, 0);

export const receiptLine = (manifest: Manifest, sealed: Uint8Array, fileId: string): string =>
  `taken ${manifest.takenAt} file ${fileId} sha256 ${sha256(sealed)} rows ${rowsOf(manifest)}`;

export function parseReceipt(line: string): Receipt {
  const [, takenAt, fileId, hash, rows] = RECEIPT.exec(line.trim().replace(/^- /, '')) ?? [];
  if (!takenAt || !fileId || !hash || !rows)
    throw new Error('restore: that is not a receipt. Paste the whole line from the daily email, from "taken" on.');
  return { takenAt, fileId, sha256: hash, rows: Number(rows) };
}

/**
 * Opens a backup and proves it whole: the file the receipt describes, and every table the manifest names, with the rows and
 * the hash it had when taken. `receipt` is null only when somebody chose to go on without one.
 */
export async function unseal(sealed: Uint8Array, identity: string, receipt: Receipt | null): Promise<Backup> {
  if (receipt && sha256(sealed) !== receipt.sha256)
    throw new Error('restore: this is not the file the receipt describes (its SHA-256 differs)');
  const files = new Map(unpackTar(gunzipSync(await decrypt(sealed, identity))).map((file) => [file.name, file.data]));
  const text = files.get(MANIFEST);
  if (!text) throw new Error('restore: the archive has no manifest');
  const manifest = JSON.parse(Buffer.from(text).toString('utf8')) as Manifest;
  if (manifest.format !== FORMAT) throw new Error(`restore: format ${manifest.format}; this reads ${FORMAT}`);
  if (receipt && (manifest.takenAt !== receipt.takenAt || rowsOf(manifest) !== receipt.rows))
    throw new Error(
      `restore: the receipt says taken ${receipt.takenAt} with ${receipt.rows} rows; the copy says ${manifest.takenAt} with ${rowsOf(manifest)}`,
    );
  const data = new Map<string, Uint8Array>();
  for (const table of manifest.tables) {
    const rows = files.get(`${table.name}.copy`);
    if (!rows) throw new Error(`restore: ${table.name} is missing from the archive`);
    if (sha256(rows) !== table.sha256 || rowsIn(rows) !== table.rows) throw new Error(`restore: ${table.name} is damaged`);
    data.set(table.name, rows);
  }
  return { manifest, data };
}
