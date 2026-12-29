import { generateX25519Identity, identityToRecipient } from 'age-encryption';
import type { TransactionSql } from 'postgres';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { backupPlayers, keepDeletions, runBackups, type BackupStore } from '../src/jobs/backup';
import { deletionsSince, listBackups, restorePlayers } from '../src/jobs/restore';
import { b2 } from '../src/lib/backup/b2';
import { parseReceipt, readBackup, seal, unseal, type TableEntry } from '../src/lib/backup/archive';
import { BACKUP_TABLES } from '../src/lib/backup/tables';
import { connect, fromOneMoment, type Sql } from '../src/lib/db';
import { fakeB2 } from './fake-b2';

/** A night's backup, a disaster, and the site put back into an empty database. The players are made up. */
if (!process.env.DATABASE_URL?.endsWith('/worker_checks')) throw new Error('Run these with `yarn workspace @mtg/worker test:db`.');

const sql = connect();
const empty = connect(`${process.env.DATABASE_URL}_empty`);
let cloud: Awaited<ReturnType<typeof fakeB2>>;
let identity: string;
let to: () => BackupStore;
const reader = () => b2(cloud.settings('reader'));

const ANN = '11111111-0000-4000-8000-000000000001';
const BEN = '11111111-0000-4000-8000-000000000002';
const CAT = '11111111-0000-4000-8000-000000000003';
/** Everything COPY has to escape, and what players really type. */
const AWKWARD = 'Tabs\tand\nnew lines, \\N, \\., "quotes" and Æther 🐉';

/** Runs `work` with foreign keys and triggers off, in a transaction of its own so that no other statement is. */
const unchecked = (db: Sql, work: (tx: TransactionSql) => Promise<unknown>) =>
  db.begin(async (tx) => {
    await tx`set local session_replication_role = replica`;
    await work(tx);
  });
/** What the scratch database keeps between tests: its cards and settings. */
const KEPT = ['public.cards', 'public.app_config', 'public.game_changer_categories', 'public.commander_keys'];
const clear = (db: Sql, everything: boolean) =>
  unchecked(db, async (tx) => {
    for (const { name } of BACKUP_TABLES) if (everything || !KEPT.includes(name)) await tx.unsafe(`delete from ${name}`);
  });
const contents = async (db: Sql) => {
  const held: Record<string, unknown> = {};
  for (const { name, blank = [] } of BACKUP_TABLES) {
    const [row] = await db.unsafe<{ n: number; hash: string }[]>(
      `select count(*)::int as n, md5(coalesce(string_agg(j::text, '' order by j::text), '')) as hash
       from (select to_jsonb(x) - '{${[...blank, 'stored_at'].join(',')}}'::text[] as j from ${name} x) t`,
    );
    held[name] = [row?.n, row?.hash];
  }
  return held;
};

beforeAll(async () => {
  cloud = await fakeB2();
  identity = await generateX25519Identity();
  const recipient = await identityToRecipient(identity);
  to = () => ({ store: b2({ ...cloud.settings('writer'), addsOnly: true }), recipient });
});
afterAll(async () => {
  await Promise.all([sql.end({ timeout: 5 }), empty.end({ timeout: 5 }), cloud.close()]);
});

beforeEach(async () => {
  cloud.versions.length = 0;
  cloud.trouble.length = 0;
  await clear(sql, false);
  await clear(empty, true);
  await sql`delete from public.sync_runs where job = 'player_backup'`;
  await empty`update crawl.state set disabled = false`;
  await sql`update public.app_config set value = value || '{"enabled": true, "hourUtc": 0}' where key = 'backup'`;
  for (const [id, email] of [
    [ANN, 'ann@test.invalid'],
    [BEN, 'ben@test.invalid'],
    [CAT, 'cat@test.invalid'],
  ] as const)
    await sql`
      insert into auth.users (id, instance_id, aud, role, email, encrypted_password, recovery_token, created_at, updated_at)
      values (${id}, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', ${email}, 'a-hash', ${`token-of-${email}`}, now(), now())
    `;
  const [card] = await sql<{ id: number }[]>`select id from public.cards where name = 'Liesa, Forgotten Archangel'`;
  for (const id of [ANN, BEN]) {
    const [deck] = await sql<{ id: string }[]>`
      insert into public.decks (user_id, name, commander_1) values (${id}, ${AWKWARD}, ${card?.id ?? 0}) returning id
    `;
    await sql`insert into public.deck_cards (deck_id, card_id, quantity, section) select ${deck?.id ?? ''}, id, 1, 'main' from public.cards limit 5`;
    await sql`insert into public.collection_items (user_id, card_id, quantity, finish, condition, lang) select ${id}, id, 2, 'nonfoil', 'near_mint', 'en' from public.cards limit 7`;
  }
  await sql`insert into public.audit_log (actor, action, payload) values (${ANN}, 'test', ${sql.json({ note: AWKWARD })})`;
});

/** The line the daily email carries. */
const receiptOf = async () => {
  const [run] = await sql<{ receipt: string }[]>`
    select metrics ->> 'receipt' as receipt from public.sync_runs where job = 'player_backup' and metrics ? 'receipt' order by id desc limit 1
  `;
  return parseReceipt(`- ${run?.receipt}`);
};
/** The last copy, as a restore gets at it: by its receipt. */
const newest = async () => {
  const receipt = await receiptOf();
  return unseal(await reader().download(receipt.fileId), identity, receipt);
};

describe('a restore', () => {
  it('brings back every row as it was, without sign-in secrets, and counts ids on from there', async () => {
    expect(await backupPlayers(sql, to)).toBe('succeeded');
    const done = await restorePlayers(empty, await newest(), []);
    expect(await contents(empty)).toEqual(await contents(sql));
    expect(done.deletedAgain).toBe(0);
    // The crawl's own switch isn't in the copy, so a source that had refused us must not start again by itself.
    expect(await empty`select 1 from crawl.state where not disabled`).toHaveLength(0);
    const secrets = await empty<
      { encrypted_password: string; recovery_token: string }[]
    >`select distinct encrypted_password, recovery_token from auth.users`;
    expect([...secrets]).toEqual([{ encrypted_password: '', recovery_token: '' }]);
    const [next] = await empty<{ ok: boolean }[]>`
      insert into public.audit_log (actor, action, payload) values (${ANN}, 'after', '{}') returning id > (select max(id) from public.audit_log) as ok
    `;
    expect(next?.ok).toBe(true);
  });

  it('deletes again the accounts deleted since the copy, though the record of one was hidden', async () => {
    await backupPlayers(sql, to);
    await sql`delete from auth.users where id = ${BEN}`;
    expect(await keepDeletions(sql, to)).toBe(1);
    cloud.hide(cloud.versions.at(-1)?.fileName ?? '');
    await sql`delete from auth.users where id = ${CAT}`;
    expect(await keepDeletions(sql, to)).toBe(1);
    expect(await keepDeletions(sql, to)).toBe(0);
    // Not one of ours: it is named, and stops nothing.
    cloud.replace('deletions/zz.json.age', Buffer.from('anything at all'));
    const files = await deletionsSince(reader(), new Date().toISOString(), identity);
    expect(files.map((file) => file.deletions?.length ?? 'unreadable').sort()).toEqual([1, 1, 'unreadable']);
    const deletions = files.flatMap((file) => file.deletions ?? []);
    // More than anybody expected may be somebody else's list: nothing is restored until it was looked at.
    await expect(restorePlayers(empty, await newest(), deletions, { maxDeletedAgain: 1 })).rejects.toThrow(/2 accounts would be deleted/);
    expect(await empty`select 1 from auth.users`).toHaveLength(0);
    const done = await restorePlayers(empty, await newest(), deletions);
    expect(done.deletedAgain).toBe(2);
    expect((await empty<{ id: string }[]>`select id from auth.users`).map((user) => user.id)).toEqual([ANN]);
    expect(await empty`select 1 from public.decks where user_id = ${BEN}`).toHaveLength(0);
    expect(await empty`select 1 from public.collection_items where user_id = ${BEN}`).toHaveLength(0);
  });

  it('finds a copy whose name was hidden or uploaded again', async () => {
    await backupPlayers(sql, to);
    const [stored] = cloud.versions;
    cloud.replace(stored?.fileName ?? '', Buffer.from('not a backup'));
    cloud.hide(stored?.fileName ?? '');
    const copies = await listBackups(reader());
    expect(copies.map(({ fileId, hidden, superseded }) => [fileId === stored?.fileId, hidden, superseded])).toEqual([
      [false, true, false],
      [true, true, true],
    ]);
    expect((await restorePlayers(empty, await newest(), [])).rows).toBeGreaterThan(0);
  });

  it('opens only the file its receipt describes', async () => {
    await backupPlayers(sql, to);
    const receipt = await receiptOf();
    const good = Buffer.from(await reader().download(receipt.fileId));
    await expect(unseal(good.subarray(0, -200), identity, null)).rejects.toThrow();
    await expect(unseal(good, await generateX25519Identity(), receipt)).rejects.toThrow();
    // Anybody with the public key can make a copy that opens and is whole. It isn't the one in the email.
    await sql`update public.decks set name = 'Forged'`;
    const forged = await seal(await fromOneMoment(sql, readBackup), to().recipient);
    expect((await unseal(forged, identity, null)).manifest.tables).toHaveLength(BACKUP_TABLES.length);
    await expect(unseal(forged, identity, receipt)).rejects.toThrow(/not the file the receipt describes/);
  });

  it('writes nothing when the copy names other tables or columns than the database has, or into one in use', async () => {
    await backupPlayers(sql, to);
    const good = await newest();
    const [users, ...others] = good.manifest.tables;
    if (!users) throw new Error('no tables');
    const shaped = (tables: TableEntry[]) => ({ ...good, manifest: { ...good.manifest, tables } });
    for (const [wrong, says] of [
      [shaped([users, ...others, { ...users, name: 'public.sync_runs' }]), /public\.sync_runs is no table/],
      [shaped(others), /auth\.users is not in it once/],
      [shaped([{ ...users, columns: users.columns.slice(1) }, ...others]), /auth\.users differs in instance_id/],
    ] as const)
      await expect(restorePlayers(empty, wrong, [])).rejects.toThrow(says);
    expect(await empty`select 1 from auth.users`).toHaveLength(0);
    await expect(restorePlayers(sql, good, [])).rejects.toThrow(/already holds/);
  });

  it('waits for the schema the copy was taken from, newer ones too', async () => {
    await backupPlayers(sql, to);
    await empty`insert into supabase_migrations.schema_migrations (version) values ('29990101000000')`;
    try {
      await expect(restorePlayers(empty, await newest(), [])).rejects.toThrow(/Apply the migrations up to that one/);
    } finally {
      await empty`delete from supabase_migrations.schema_migrations where version = '29990101000000'`;
    }
  });

  it('says so, and does not hang, when the database refuses a row', async () => {
    await backupPlayers(sql, to);
    await empty.unsafe(`alter table public.decks add constraint no_ann check (user_id <> '${ANN}')`);
    try {
      await expect(restorePlayers(empty, await newest(), [])).rejects.toThrow(/no_ann/);
    } finally {
      await empty`alter table public.decks drop constraint no_ann`;
    }
  });

  it('is all or nothing: a copy whose rows point at nothing is refused whole', async () => {
    await unchecked(sql, (tx) => tx`delete from public.decks where user_id = ${ANN}`);
    await backupPlayers(sql, to);
    await expect(restorePlayers(empty, await newest(), [])).rejects.toThrow(/point at nothing: public\.deck_cards/);
    expect(await empty`select 1 from auth.users`).toHaveLength(0);
  });
});

describe('the nightly run', () => {
  const runs = async () =>
    (await sql<{ status: string }[]>`select status from public.sync_runs where job = 'player_backup' order by id`).map((run) => run.status);

  it('sends nothing until it is switched on, then one copy a day', async () => {
    await sql`update public.app_config set value = value || '{"enabled": false}' where key = 'backup'`;
    await sql`delete from auth.users where id = ${CAT}`;
    await runBackups(sql, to);
    await expect(backupPlayers(sql, to)).rejects.toThrow(/switched off/);
    await expect(keepDeletions(sql, to)).rejects.toThrow(/switched off/);
    expect(cloud.versions).toHaveLength(0);
    await sql`update public.app_config set value = value || '{"enabled": true}' where key = 'backup'`;
    await runBackups(sql, to);
    await runBackups(sql, to);
    expect(cloud.versions.map((version) => version.fileName.split('/')[0])).toEqual(['deletions', 'nightly']);
    expect(await runs()).toEqual(['succeeded']);
  });

  it('lets a stored deletion go after 40 days, and one that was never stored never', async () => {
    await sql`
      insert into public.account_deletions (user_id, deleted_at, stored_at)
      values (${BEN}, now() - interval '41 days', now() - interval '41 days'), (${CAT}, now() - interval '41 days', null)
    `;
    expect(await keepDeletions(sql, to)).toBe(1);
    expect(await sql`select 1 from public.account_deletions`).toHaveLength(0);
    expect(cloud.versions).toHaveLength(1);
  });

  it('refuses a key that can do more than add, and reports a bucket whose lock is off, with the copy stored', async () => {
    const master = () => ({ ...to(), store: b2({ ...cloud.settings('master'), addsOnly: true }) });
    await expect(backupPlayers(sql, master)).rejects.toThrow(/more than add files \(deleteFiles\)/);
    expect(cloud.versions).toHaveLength(0);
    cloud.bucket.fileLockConfiguration.value.isFileLockEnabled = false;
    try {
      expect(await backupPlayers(sql, to)).toBe('failed_sanity');
    } finally {
      cloud.bucket.fileLockConfiguration.value.isFileLockEnabled = true;
    }
    expect(cloud.versions).toHaveLength(1);
  });

  it('tries a busy store again, and calls a copy stored wrong a failure', async () => {
    cloud.trouble.push('busy', 'garbled');
    expect(await backupPlayers(sql, to)).toBe('succeeded');
    cloud.trouble.push('garbled', 'garbled', 'garbled', 'garbled', 'garbled');
    await expect(backupPlayers(sql, to)).rejects.toThrow(/Sha1 did not match/);
    expect(await runs()).toEqual(['succeeded', 'failed']);
    await sql`delete from auth.users where id = ${CAT}`;
    cloud.trouble.push('busy', 'busy', 'busy', 'busy', 'busy');
    await expect(keepDeletions(sql, to)).rejects.toThrow(/503/);
    expect(await sql`select 1 from public.account_deletions where stored_at is null`).toHaveLength(1);
  });
});
