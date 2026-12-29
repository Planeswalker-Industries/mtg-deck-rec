#!/usr/bin/env node
// Runs the worker's database checks (`yarn workspace @mtg/worker test:db`): the real jobs, against a scratch database
// with the local one's schema and settings and the small catalog of supabase/tests. Never a database that holds data:
// it makes its own, and drops it when done.
import { execFileSync, spawnSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const worker = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const root = resolve(worker, '../..');
const DATABASE = 'worker_checks';
/** The same schema and settings with no cards and no players, for a restore to fill. */
const EMPTY = 'worker_checks_empty';
const SCHEMAS = ['supabase_migrations', 'auth', 'public', 'corpus', 'crawl', 'archidekt', 'topdeck', 'edhrec', 'spellbook', 'moxfield'];
const DUMP_MAX_BYTES = 256 * 1024 * 1024;

const config = readFileSync(join(root, 'supabase/config.toml'), 'utf8');
const container = process.env.SQL_CHECKS_DB || `supabase_db_${config.match(/^project_id = "([^"]+)"/m)[1]}`;
const port = config.match(/^\[db\]\s*$[\s\S]*?^port = (\d+)/m)[1];

const psql = (database, args, input) =>
  execFileSync(
    'docker',
    ['exec', '-i', container, 'psql', '-X', '-q', '-U', 'postgres', '-d', database, '-v', 'ON_ERROR_STOP=1', ...args],
    {
      input,
      encoding: 'utf8',
      stdio: ['pipe', 'pipe', 'inherit'],
    },
  );
const dump = (...args) =>
  execFileSync('docker', ['exec', container, 'pg_dump', '-U', 'postgres', '-d', 'postgres', '--no-owner', '--no-privileges', ...args], {
    encoding: 'utf8',
    maxBuffer: DUMP_MAX_BYTES,
  });
const drop = () => {
  for (const name of [DATABASE, EMPTY]) psql('postgres', ['-c', `drop database if exists ${name} with (force)`]);
};

drop();
let status = 1;
try {
  psql('postgres', ['-c', `create database ${DATABASE}`]);
  psql(DATABASE, [
    '-c',
    'drop schema public; create schema extensions; create extension pg_trgm schema extensions; create extension pgcrypto schema extensions;',
  ]);
  psql(DATABASE, [], dump('-s', ...SCHEMAS.flatMap((schema) => ['-n', schema])));
  // What the migrations seed, which a schema alone leaves out.
  psql(DATABASE, [], dump('-a', '-t', 'public.app_config', '-t', 'public.game_changer_categories'));
  // This branch's migrations that the local database hasn't had: applied here alone, so other branches' stays as it is.
  const newest = psql('postgres', ['-At', '-c', 'select max(version) from supabase_migrations.schema_migrations']).trim();
  const migrations = join(root, 'supabase/migrations');
  for (const file of readdirSync(migrations).sort())
    if (file.split('_')[0] > newest) psql(DATABASE, [], readFileSync(join(migrations, file), 'utf8'));
  const last = readdirSync(migrations).sort().at(-1).split('_')[0];
  psql(DATABASE, ['-c', `insert into supabase_migrations.schema_migrations (version) values ('${last}')`]);
  psql('postgres', ['-c', `create database ${EMPTY} template ${DATABASE}`]);
  psql(DATABASE, [], readFileSync(join(root, 'supabase/tests/fixtures/catalog.sql'), 'utf8'));

  const env = { ...process.env, DATABASE_URL: `postgresql://postgres:postgres@127.0.0.1:${port}/${DATABASE}` };
  // A finished job tells the search index and the site: neither may hear of these.
  for (const name of ['SEARCH_API_URL', 'SEARCH_API_ADMIN_TOKEN', 'WEB_APP_URL', 'REVALIDATE_SECRET']) delete env[name];
  const vitest = join(root, 'node_modules/vitest/vitest.mjs');
  status =
    spawnSync(process.execPath, [vitest, 'run', '--config', 'db/vitest.config.ts', ...process.argv.slice(2)], {
      cwd: worker,
      env,
      stdio: 'inherit',
    }).status ?? 1;
} finally {
  drop();
}
process.exitCode = status;
