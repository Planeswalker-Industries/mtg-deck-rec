#!/usr/bin/env node
// Runs every check in supabase/tests against a database: `yarn test:sql [name …]`. The local one unless SQL_CHECKS_DB
// names another container. Each check runs in a transaction of its own that is rolled back.
//
// Psql ends well even when a check wrote down a failure, so this reads the check's results itself, before the rollback:
// an error, a result that is not ok, and a file that checked nothing all fail the run.

import { execFileSync, spawnSync } from "node:child_process";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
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

/** Two older checks raise on a failure and count what held in a table of their own. */
const ASSERTIONS_TABLE = /^create temp table assertions \(name text\)/m;
/** The statements psql itself runs: no comments, and no function bodies, whose `end;` ends no transaction. */
const statements = (sql) => sql.replace(/^\s*--.*$/gm, "").replace(/\$(\w*)\$[\s\S]*?\$\1\$/g, "");

/** The script to send for one check: the fixture, the check, and its results read back before it rolls back. */
export function script(sql, fixture) {
  const text = statements(sql);
  if (!FINAL_ROLLBACK.test(sql)) throw new Error("does not end in a rollback");
  if (/^\s*(commit|end)\s*;/im.test(text)) throw new Error("commits, so its rows would stay");
  if (text.slice(text.lastIndexOf("\nrollback;") + "\nrollback;".length).trim()) throw new Error("goes on after its last rollback");
  if (/^\s*\\q/m.test(text)) throw new Error("quits part way");
  const count = RESULTS_TABLE.test(sql) ? "t" : ASSERTIONS_TABLE.test(sql) ? "assertions" : null;
  const report = [
    ...(count ? ["reset role;"] : []),
    ...(count === "t"
      ? [`select '${MARK} failed ' || name || coalesce(': ' || nullif(detail, ''), '') from t where not coalesce(ok, false);`]
      : []),
    ...(count ? [`select '${MARK} ran ' || count(*) from ${count};`] : []),
  ].join("\n");
  return {
    sql: `begin;\n${fixture}\n${sql.replace(FINAL_ROLLBACK, () => `${report}\nrollback;\n`)}`,
    before: 1 + fixture.split("\n").length,
  };
}

/**
 * What is wrong with a finished check. An error names the check's own line, so a known one can be told from any other;
 * `before` is how many lines the script puts ahead of the check.
 */
export function problemsOf(sql, { status, output, before = 0 }) {
  const lines = output.split("\n").map((line) => line.trim());
  const failed = lines.filter((line) => line.startsWith(`${MARK} failed `)).map((line) => line.slice(MARK.length + 8));
  if (status !== 0) {
    const [, at, error] = output.match(/^psql:<stdin>:(\d+): (?!NOTICE|WARNING)(.*)$/m) ?? [];
    return [...failed, at ? `line ${Number(at) - before}: ${error.replace(/\s+/g, " ").trim()}` : `psql ended with ${status}`];
  }
  if (!RESULTS_TABLE.test(sql) && !ASSERTIONS_TABLE.test(sql))
    return ["records no results, so nobody can tell whether it checked anything"];
  const ran = Number(
    lines
      .find((line) => line.startsWith(`${MARK} ran `))
      ?.split(" ")
      .at(-1) ?? 0,
  );
  return ran > 0 ? failed : ["checked nothing"];
}

/**
 * Sorts results into failures and skips. A check may be left out only by name, for a stated reason, and only while it has
 * exactly the problems on record: any other in the same file is a failure like everywhere else.
 */
export function verdict(results, authorized) {
  const allowed = new Map(authorized.flatMap((group) => Object.entries(group.tests)));
  const errors = authorized
    .filter((group) => !group.reason?.trim() || !group.unlock?.trim())
    .map(() => "an authorized group has no reason or no way to unlock it");
  const names = new Set(results.map((result) => result.name));
  for (const name of allowed.keys()) if (!names.has(name)) errors.push(`authorized but not in supabase/tests: ${name}`);
  const skipped = [];
  for (const { name, problems } of results) {
    const known = allowed.get(name) ?? [];
    errors.push(...problems.filter((problem) => !known.includes(problem)).map((problem) => `${name}: ${problem}`));
    errors.push(
      ...known
        .filter((problem) => !problems.includes(problem))
        .map((problem) => `${name}: no longer has this problem, so take it off the list: ${problem}`),
    );
    if (known.length > 0) skipped.push(name);
  }
  return { errors, skipped };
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
    "-f",
    "-",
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
    const name = file.replace(".sql", "");
    try {
      const { sql: input, before } = script(sql, fixture);
      const run = spawnSync("docker", [...psql, "-f", "-"], { input, encoding: "utf8" });
      return { name, problems: problemsOf(sql, { status: run.status, output: `${run.stdout}\n${run.stderr}`, before }) };
    } catch (error) {
      return { name, problems: [error.message] };
    }
  });
  // The list says what an empty database can't show; a full catalog, or a check asked for by name, gets no such leave.
  const { errors, skipped } = verdict(results, empty && only.length === 0 ? JSON.parse(readFileSync(AUTHORIZED, "utf8")) : []);
  for (const error of errors) console.log(process.env.CI ? `::error::${error}` : `✖ ${error}`);
  const summary = `${files.length} database checks on ${empty ? "an empty database with the fixture" : "the full catalog"}: ${files.length - skipped.length} held to every result, ${skipped.length} known not to run here, ${errors.length} problems.`;
  console.log(summary);
  // CI's verdict looks for this, so a step that stopped running can't go unnoticed.
  if (process.env.SQL_CHECKS_REPORT && errors.length === 0) writeFileSync(process.env.SQL_CHECKS_REPORT, `${summary}\n`);
  if (errors.length > 0) process.exitCode = 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main(process.argv.slice(2));
