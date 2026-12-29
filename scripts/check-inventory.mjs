#!/usr/bin/env node
// Every table the migrations leave standing has a line in docs/data/inventory.json that says who writes it, who reads it,
// how it is rebuilt and how long its rows are kept; and no line outlives its table. `yarn lint` reads the tables from the
// migrations' text; with `--database` (CI) it asks the migrated local database, and checks that reading too.
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { blankSql, blankSqlComments } from "./check-rules.mjs";

const FIELDS = ["kind", "writers", "readers", "rebuild", "keep"];
const NAME = String.raw`(?:(\w+)\s*\.\s*)?(\w+)`;
const IF_EXISTS = String.raw`(?:if\s+exists\s+)?`;
const TAIL = String.raw`(?:\s+(?:cascade|restrict))?\s*(?:;|$)`;
const named = (schema, table) => `${schema ?? "public"}.${table}`.toLowerCase();
const listed = (names) => names.split(",").map((one) => new RegExp(`^\\s*${NAME}`).exec(one) ?? []);
const move = (tables, from, to) => {
  if (tables.delete(from)) tables.add(to);
};

/** What each statement does to the set of tables. Quotes are gone by the time these run (`blankSql`). */
const EFFECTS = [
  [
    String.raw`create\s+(?:unlogged\s+)?table\s+(?:if\s+not\s+exists\s+)?${NAME}`,
    (tables, [, schema, table]) => tables.add(named(schema, table)),
  ],
  [
    String.raw`drop\s+table\s+${IF_EXISTS}([^;]+?)${TAIL}`,
    (tables, [, names]) => listed(names).forEach(([, schema, table]) => tables.delete(named(schema, table))),
  ],
  [
    String.raw`alter\s+table\s+${IF_EXISTS}(?:only\s+)?${NAME}\s+rename\s+to\s+(\w+)`,
    (tables, [, schema, table, to]) => move(tables, named(schema, table), named(schema, to)),
  ],
  [
    String.raw`alter\s+table\s+${IF_EXISTS}${NAME}\s+set\s+schema\s+(\w+)`,
    (tables, [, schema, table, to]) => move(tables, named(schema, table), named(to, table)),
  ],
  [
    String.raw`drop\s+schema\s+${IF_EXISTS}([^;]+?)${TAIL}`,
    (tables, [, names]) => {
      for (const [, , schema] of listed(names)) for (const table of tables) if (table.startsWith(`${schema}.`)) tables.delete(table);
    },
  ],
  [
    String.raw`alter\s+schema\s+(\w+)\s+rename\s+to\s+(\w+)`,
    (tables, [, from, to]) => {
      for (const table of [...tables]) if (table.startsWith(`${from}.`)) move(tables, table, `${to}.${table.slice(from.length + 1)}`);
    },
  ],
].map(([pattern, effect]) => [new RegExp(pattern, "gi"), effect]);

/** A `do` block runs as the migration does, so its statements count; a function's body runs later and doesn't. */
const DO_BLOCK = /\bdo\s+(?:language\s+\w+\s+)?(\$\w*\$)([\s\S]*?)\1/gi;

/** The tables standing after these migrations, in order. */
export function standingTables(migrations) {
  const tables = new Set();
  for (const sql of migrations) {
    const blocks = [...blankSqlComments(sql).matchAll(DO_BLOCK)].map(([, , body]) => body);
    for (const text of [sql, ...blocks]) {
      const plain = blankSql(text);
      const steps = EFFECTS.flatMap(([pattern, effect]) =>
        [...plain.matchAll(pattern)].map((match) => ({ at: match.index, match, effect })),
      );
      for (const { match, effect } of steps.sort((a, b) => a.at - b.at)) effect(tables, match);
    }
  }
  return tables;
}

/** Schemas Supabase, not our migrations, fills. A schema a migration adds is ours, so it is never on this list. */
const SUPABASES_OWN = [
  "auth",
  "storage",
  "realtime",
  "_realtime",
  "extensions",
  "graphql",
  "graphql_public",
  "vault",
  "pgbouncer",
  "pgsodium",
  "net",
  "cron",
  "supabase_migrations",
  "supabase_functions",
  "_analytics",
  "_supavisor",
];

/** The tables a migrated database really has, whatever made them. Parts of a partitioned table count as the whole. */
function databaseTables(root) {
  const project = readFileSync(join(root, "supabase/config.toml"), "utf8").match(/^project_id = "([^"]+)"/m)[1];
  const query = `select n.nspname || '.' || c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where c.relkind in ('r', 'p', 'm', 'f') and not c.relispartition and n.nspname !~ '^pg_' and n.nspname <> 'information_schema'
      and n.nspname <> all ('{${SUPABASES_OWN.join(",")}}') order by 1`;
  const container = process.env.SQL_CHECKS_DB || `supabase_db_${project}`;
  const out = execFileSync(
    "docker",
    ["exec", container, "psql", "-X", "-At", "-U", "postgres", "-d", "postgres", "-v", "ON_ERROR_STOP=1", "-c", query],
    { encoding: "utf8" },
  );
  return new Set(
    out
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean),
  );
}

/** Where what the migrations' text says and what they did differ: the reading in `standingTables` missed a statement. */
export function readingFindings(read, real) {
  return [
    ...[...real]
      .filter((table) => !read.has(table))
      .map((table) => `${table} is in the database, but no migration was read as making it (standingTables)`),
    ...[...read]
      .filter((table) => !real.has(table))
      .map((table) => `${table} was read from the migrations, but the database hasn't got it (standingTables)`),
  ];
}

/** What is wrong with the inventory, one line each. */
export function inventoryFindings(tables, inventory) {
  const findings = [];
  for (const table of tables)
    if (!inventory[table]) findings.push(`${table} has no line: say who writes and reads it, how it is rebuilt and how long rows are kept`);
  for (const [table, line] of Object.entries(inventory)) {
    if (!tables.has(table)) findings.push(`${table} is gone: remove its line`);
    for (const field of FIELDS) if (!line[field]) findings.push(`${table} has no "${field}"`);
  }
  return findings;
}

function main() {
  const root = dirname(dirname(fileURLToPath(import.meta.url)));
  const dir = join(root, "supabase/migrations");
  const migrations = readdirSync(dir)
    .filter((file) => file.endsWith(".sql"))
    .sort()
    .map((file) => readFileSync(join(dir, file), "utf8"));
  const inventory = JSON.parse(readFileSync(join(root, "docs/data/inventory.json"), "utf8"));
  const read = standingTables(migrations);
  // `--database`, in CI: the migrated database has the last word, and the reading above has to agree with it.
  const real = process.argv.includes("--database") ? databaseTables(root) : null;
  if (real?.size === 0) throw new Error("the database has no tables of ours: is it migrated?");
  const findings = real ? [...inventoryFindings(real, inventory), ...readingFindings(read, real)] : inventoryFindings(read, inventory);
  for (const finding of findings) console.log(`docs/data/inventory.json  data-inventory  ${finding}`);
  if (real && findings.length === 0) console.log(`${real.size} tables in the database, each with its line in the inventory.`);
  if (findings.length > 0) process.exitCode = 1;
}

const runAsScript = process.argv[1] && resolve(process.argv[1]).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase();
if (runAsScript) main();
