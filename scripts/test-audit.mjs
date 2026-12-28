#!/usr/bin/env node
// Rebuilds the test ledger in `testing/ledger` from the suites themselves.
//
//   yarn test:audit                    finds every test and reports what the ledger lacks, or still lists after it went
//   yarn test:audit --write            also writes that, with fresh costs; a new test arrives as "unreviewed"
//   yarn test:audit --e2e <dir>        takes end-to-end times from CI reports: gh run download <run> -p "e2e-report-*" -D <dir>
//
// A row's judgement (guarantees, value, disposition, why) is written by people and kept; only its cost and the list of
// rows come from here. A test that went moves to `testing/removed.jsonl`, where `provenBy` must say what showed it safe to
// drop, or its new name's id. Ids are given once and never reused, since rows name each other by them.

import { execFile } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { readTests } from "./e2e-report.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const LEDGER = "testing/ledger";
/** Rows of tests that went, each with the proof that let it go (`provenBy`): their ids stay taken. */
const REMOVED = "testing/removed.jsonl";
/** A cost on record stands until the new one is this many times off and by this much: less is the machine's noise. */
const COST_CHANGE_RATIO = 2;
const COST_CHANGE_MS = 200;
const MAX_OUTPUT_BYTES = 256 * 1024 * 1024;

/** Tests as `{ layer, file, test, costMs }`, a repeated name numbered so that each row stays one test. */
export function numberRepeats(tests) {
  const seen = new Map();
  return tests.map((test) => {
    const key = keyOf(test);
    const times = (seen.get(key) ?? 0) + 1;
    seen.set(key, times);
    return times === 1 ? test : { ...test, test: `${test.test} (${times})` };
  });
}

export const keyOf = ({ file, test }) => `${file} › ${test}`;

function costToKeep(known, found) {
  if (!(found >= 1)) return known;
  if (known === undefined) return Math.round(found);
  const noise = Math.max(known, found) < Math.min(known, found) * COST_CHANGE_RATIO || Math.abs(known - found) < COST_CHANGE_MS;
  return noise ? known : Math.round(found);
}

/** The ledger brought up to `found`: `{ rows, added, removed }`. A test found without a cost keeps the one on record. */
export function reconcile(ledger, found, gone = []) {
  const known = new Map(ledger.map((row) => [keyOf(row), row]));
  let next = Math.max(0, ...[...ledger, ...gone].map((row) => Number(row.id.slice(1)))) + 1;
  const added = [];
  const rows = found.map(({ layer, file, test, costMs }) => {
    const row = known.get(keyOf({ file, test }));
    const kept = costToKeep(row?.costMs, costMs);
    const cost = kept === undefined ? {} : { costMs: kept };
    if (row) return { ...row, layer, ...cost };
    const fresh = {
      id: `T${String(next++).padStart(4, "0")}`,
      file,
      test,
      guarantees: [],
      value: "",
      disposition: "unreviewed",
      layer,
      ...cost,
    };
    added.push(fresh);
    return fresh;
  });
  const present = new Set(found.map(keyOf));
  return { rows, added, removed: ledger.filter((row) => !present.has(keyOf(row))) };
}

/** The test cases of a node:test JUnit report, each with its suites' names. */
export function readJunit(xml) {
  const text = (value) =>
    value.replace(/&(lt|gt|quot|apos|amp|#10);/g, (_, name) => ({ lt: "<", gt: ">", quot: '"', apos: "'", amp: "&", "#10": "\n" })[name]);
  const cases = [];
  const suites = [];
  for (const [tag, close, kind, attributes] of xml.matchAll(/<(\/?)(testsuite|testcase)\b((?:[^>"]|"[^"]*")*)>/g)) {
    const name = text(attributes.match(/\bname="([^"]*)"/)?.[1] ?? "");
    if (kind === "testcase" && !close) {
      cases.push({ test: [...suites, name].join(" > "), costMs: Number(attributes.match(/\btime="([^"]*)"/)?.[1] ?? 0) * 1000 });
    } else if (kind === "testsuite") {
      if (close) suites.pop();
      else if (!tag.endsWith("/>")) suites.push(name);
    }
  }
  return cases;
}

/** Runs a command to its end and returns its output. A suite with a failing test still lists all its tests. */
const run = (command, args, cwd = root) =>
  new Promise((done, fail) => {
    const shell = process.platform === "win32" && command !== process.execPath;
    execFile(command, args, { cwd, shell, maxBuffer: MAX_OUTPUT_BYTES }, (error, stdout) =>
      error && !stdout ? fail(error) : done(stdout),
    );
  });

const repoPath = (path) => relative(root, path).replaceAll("\\", "/");

async function vitest(layer, workspace) {
  const out = join(mkdtempSync(join(tmpdir(), "audit-")), "report.json");
  await run("yarn", ["vitest", "run", "--reporter=json", `--outputFile=${out}`], join(root, workspace));
  const files = JSON.parse(readFileSync(out, "utf8")).testResults;
  const broken = files.find((file) => file.assertionResults.length === 0);
  if (broken) throw new Error(`${repoPath(broken.name)} could not be loaded.`);
  return files.flatMap((file) =>
    file.assertionResults.map((t) => ({
      layer,
      file: repoPath(file.name),
      test: [...t.ancestorTitles, t.title].join(" > "),
      costMs: t.duration ?? 0,
    })),
  );
}

/** The node:test files of a package's scripts that need the tsx loader, as the scripts themselves run them. */
export function tsxFiles(scripts) {
  return new Set(
    Object.values(scripts)
      .flatMap((script) => script.split("&&"))
      .filter((command) => command.includes("--import tsx"))
      .flatMap((command) => command.match(/[\w.-]+\.test\.mjs/g) ?? []),
  );
}

async function nodeTests(layer, dir) {
  const manifest = join(root, dir, "package.json");
  const tsx = tsxFiles(existsSync(manifest) ? JSON.parse(readFileSync(manifest, "utf8")).scripts : {});
  const files = readdirSync(join(root, dir)).filter((name) => name.endsWith(".test.mjs"));
  const found = await Promise.all(
    files.map(async (name) => {
      const loader = tsx.has(name) ? ["--import", "tsx"] : [];
      const cases = readJunit(await run(process.execPath, [...loader, "--test", "--test-reporter=junit", name], join(root, dir)));
      // A file that crashes on load is reported as one failed test under its own name.
      if (cases.length === 0 || cases.some((test) => test.test === name)) throw new Error(`${dir}/${name} could not be loaded.`);
      return cases.map((test) => ({ layer, file: `${dir}/${name}`, ...test }));
    }),
  );
  return found.flat();
}

async function goTests() {
  const events = (await run("go", ["test", "-json", "./..."], join(root, "services/search-api")))
    .split("\n")
    .filter((line) => line.startsWith("{"))
    .map((line) => JSON.parse(line));
  const tested = new Set(events.filter((event) => event.Test).map((event) => event.Package));
  const broken = events.find((event) => event.Action === "fail" && !tested.has(event.Package ?? event.ImportPath));
  if (broken) throw new Error(`${broken.Package ?? broken.ImportPath} does not build.`);
  return events
    .filter((event) => event.Test && ["pass", "fail", "skip"].includes(event.Action))
    .map((event) => ({
      layer: "unit-go",
      file: `services/search-api/${event.Package.split("search-api/").at(-1)}`,
      test: event.Test,
      costMs: (event.Elapsed ?? 0) * 1000,
    }));
}

async function playwright(reports) {
  const list = async (env) => {
    const out = await new Promise((done, fail) =>
      execFile(
        "yarn",
        ["playwright", "test", "--list", "--reporter=json"],
        { cwd: join(root, "apps/web"), env: { ...process.env, ...env }, shell: process.platform === "win32", maxBuffer: MAX_OUTPUT_BYTES },
        (error, stdout) => (error && !stdout ? fail(error) : done(stdout)),
      ),
    );
    const report = JSON.parse(out);
    if (report.errors?.length > 0) throw new Error(`Playwright could not list the tests: ${report.errors[0].message}`);
    return readTests(report);
  };
  const costs = new Map(
    (reports ? readdirSync(reports) : [])
      .map((dir) => join(reports, dir, "report.json"))
      .filter(existsSync)
      .flatMap((path) => readTests(JSON.parse(readFileSync(path, "utf8"))))
      .filter((test) => test.status !== "skipped")
      .map((test) => [test.name, test.ms]),
  );
  const [e2e, smoke] = await Promise.all([list({ E2E_SMOKE: "" }), list({ E2E_SMOKE: "1", E2E_BASE_URL: "http://localhost" })]);
  return [
    ...e2e.map((t) => ({ layer: "e2e", file: `apps/web/e2e/${t.file}`, test: t.title, costMs: costs.get(t.name) ?? 0 })),
    ...smoke.map((t) => ({ layer: "smoke", file: `apps/web/e2e/smoke/${basename(t.file)}`, test: t.title, costMs: 0 })),
  ];
}

const sqlTests = () =>
  readdirSync(join(root, "supabase/tests"))
    .filter((name) => name.endsWith(".sql"))
    .map((name) => ({ layer: "sql", file: `supabase/tests/${name}`, test: basename(name, ".sql"), costMs: 0 }));

const readLedger = () =>
  readdirSync(join(root, LEDGER)).flatMap((name) =>
    readFileSync(join(root, LEDGER, name), "utf8")
      .split("\n")
      .filter(Boolean)
      .map((line) => ({ ...JSON.parse(line), layer: basename(name, ".jsonl") })),
  );

const readRemoved = () =>
  readFileSync(join(root, REMOVED), "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));

function writeLedger(rows, gone) {
  writeFileSync(join(root, REMOVED), gone.map((row) => `${JSON.stringify(row)}\n`).join(""));
  for (const layer of new Set(rows.map((row) => row.layer))) {
    // By id, not by the order the suites finished in, so that a diff shows only what changed.
    const lines = rows
      .filter((row) => row.layer === layer)
      .sort((a, b) => Number(a.id.slice(1)) - Number(b.id.slice(1)))
      .map(({ layer: _, ...row }) => JSON.stringify(row));
    writeFileSync(join(root, LEDGER, `${layer}.jsonl`), `${lines.join("\n")}\n`);
  }
}

async function main() {
  const { values } = parseArgs({ options: { write: { type: "boolean" }, e2e: { type: "string" } } });
  const layers = await Promise.all([
    vitest("unit-core", "packages/core"),
    vitest("unit-worker", "apps/worker"),
    goTests(),
    nodeTests("unit-web", "apps/web"),
    nodeTests("rules", "scripts"),
    playwright(values.e2e && resolve(values.e2e)),
    sqlTests(),
  ]);
  for (const layer of layers) if (layer.length === 0) throw new Error("A suite listed no tests, so nothing was compared.");
  const gone = readRemoved();
  const { rows, added, removed } = reconcile(readLedger(), numberRepeats(layers.flat()), gone);
  for (const row of added) console.log(`new      ${row.id} ${keyOf(row)}`);
  for (const row of removed) console.log(`gone     ${row.id} ${keyOf(row)}`);
  const unreviewed = rows.filter((row) => row.disposition === "unreviewed").length;
  console.log(`${rows.length} tests: ${added.length} new, ${removed.length} gone, ${unreviewed} without a judgement.`);
  if (values.write) writeLedger(rows, [...gone, ...removed.map((row) => ({ ...row, provenBy: "" }))]);
  else if (added.length + removed.length > 0) process.exitCode = 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
