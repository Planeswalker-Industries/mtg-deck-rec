#!/usr/bin/env node
// Runs every check in supabase/tests against a database: `yarn test:sql [name …]`. The local one unless SQL_CHECKS_DB
// names another container. Each check runs in a transaction of its own that is rolled back.
//
// Psql ends well even when a check wrote down a failure, so this reads the check's results itself, before the rollback:
// an error, a result that is not ok, and a file that checked nothing all fail the run.

import { execFileSync, spawnSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const TESTS = join(root, "supabase/tests");
const FIXTURE = join(TESTS, "fixtures/catalog.sql");
const AUTHORIZED = join(root, "testing/authorized-sql-skips.json");
const MARK = "sql-checks:";
const RESULTS_TABLE = /^create temp(?:orary)? table t \(name text, ok boolean, detail text\)/m;
const FINAL_ROLLBACK = /^rollback;\s*$(?![\s\S]*^rollback;)/m;
/** A check that waits on a lock or a slow plan is broken; the slowest takes half a second. */
const STATEMENT_TIMEOUT = "60s";

/** The script to send for one check: the fixture, the check, and its results read back before it rolls back. */
export function script(sql, fixture) {
  if (!FINAL_ROLLBACK.test(sql)) throw new Error("does not end in a rollback");
  const report = RESULTS_TABLE.test(sql)
    ? [
        "reset role;",
        `select '${MARK} failed ' || name || coalesce(': ' || nullif(detail, ''), '') from t where not coalesce(ok, false);`,
        `select '${MARK} ran ' || count(*) from t;`,
      ].join("\n")
    : "";
  return `begin;\n${fixture}\n${sql.replace(FINAL_ROLLBACK, () => `${report}\nrollback;\n`)}`;
}

/** What is wrong with a finished check. One without the results table must raise by itself, and say so in its text. */
export function problemsOf(sql, { status, output }) {
  const lines = output.split("\n").map((line) => line.trim());
  const failed = lines.filter((line) => line.startsWith(`${MARK} failed `)).map((line) => line.slice(MARK.length + 8));
  if (status !== 0) {
    const error = lines.find((line) => /\b(ERROR|FATAL):/.test(line)) ?? `psql ended with ${status}`;
    return [...failed, error];
  }
  if (!RESULTS_TABLE.test(sql))
    return /\braise exception\b/i.test(sql) ? [] : ["has no results table and raises nothing, so it can't fail"];
  const ran = Number(
    lines
      .find((line) => line.startsWith(`${MARK} ran `))
      ?.split(" ")
      .at(-1) ?? 0,
  );
  return ran > 0 ? failed : ["checked nothing"];
}

/** Sorts results into failures and skips: a check may only be left out by name, for a stated reason, while it still fails. */
export function verdict(results, authorized) {
  const allowed = new Map(authorized.flatMap((group) => group.tests.map((name) => [name, group])));
  const errors = authorized
    .filter((group) => !group.reason?.trim() || !group.unlock?.trim())
    .map(() => "an authorized group has no reason or no way to unlock it");
  const names = new Set(results.map((result) => result.name));
  for (const name of allowed.keys()) if (!names.has(name)) errors.push(`authorized but not in supabase/tests: ${name}`);
  for (const { name, problems } of results) {
    if (allowed.has(name)) {
      if (problems.length === 0) errors.push(`${name}: passes now, so take it off the list`);
    } else errors.push(...problems.map((problem) => `${name}: ${problem}`));
  }
  return { errors, skipped: results.filter((result) => allowed.has(result.name)).map((result) => result.name) };
}

function main(only) {
  const project = readFileSync(join(root, "supabase/config.toml"), "utf8").match(/^project_id = "([^"]+)"/m)[1];
  const container = process.env.SQL_CHECKS_DB || `supabase_db_${project}`;
  const psql = [
    "exec",
    "-i",
    "-e",
    `PGOPTIONS=-c statement_timeout=${STATEMENT_TIMEOUT}`,
    container,
    "psql",
    "-X",
    "-q",
    "-At",
    "-U",
    "postgres",
    "-d",
    "postgres",
    "-v",
    "ON_ERROR_STOP=1",
  ];
  const empty =
    execFileSync("docker", [...psql, "-c", "select not exists (select 1 from public.cards)"], { encoding: "utf8" }).trim() === "t";
  const fixture = empty ? readFileSync(FIXTURE, "utf8") : "";
  const loads = spawnSync("docker", psql, { input: `begin;\n${fixture}\nrollback;\n`, encoding: "utf8" });
  if (loads.status !== 0) throw new Error(`The fixture doesn't load: ${loads.stderr.trim().split("\n")[0]}`);
  const files = readdirSync(TESTS).filter(
    (name) => name.endsWith(".sql") && (only.length === 0 || only.includes(name.replace(".sql", ""))),
  );
  if (files.length === 0) throw new Error("No such check.");

  // One after another: most create the same helper in `public`, and two at once would wait on each other.
  const results = files.map((file) => {
    const sql = readFileSync(join(TESTS, file), "utf8");
    const run = spawnSync("docker", psql, { input: script(sql, fixture), encoding: "utf8" });
    return { name: file.replace(".sql", ""), problems: problemsOf(sql, { status: run.status, output: `${run.stdout}\n${run.stderr}` }) };
  });
  // The list says what an empty database can't show; a full catalog, or a check asked for by name, gets no such leave.
  const { errors, skipped } = verdict(results, empty && only.length === 0 ? JSON.parse(readFileSync(AUTHORIZED, "utf8")) : []);
  for (const error of errors) console.log(process.env.CI ? `::error::${error}` : `✖ ${error}`);
  console.log(
    `${files.length} database checks on ${empty ? "an empty database with the fixture" : "the full catalog"}: ${files.length - skipped.length - new Set(errors.map((e) => e.split(":")[0])).size} passed, ${skipped.length} can't run here, ${errors.length} problems.`,
  );
  if (errors.length > 0) process.exitCode = 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main(process.argv.slice(2));
