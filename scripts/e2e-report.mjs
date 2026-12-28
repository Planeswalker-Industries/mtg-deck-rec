#!/usr/bin/env node
// Judges a sharded end-to-end run from its shards' JSON reports: every listed test ran in exactly one shard, only the
// skips `testing/authorized-skips.json` names were skipped, and the suite is inside `testing/e2e-budget.json`.

import { appendFileSync, existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));

/** Every test of a Playwright JSON report, in order: `ms` is its last try, `spentMs` all of them. */
export function readTests(report) {
  const tests = [];
  const walk = (suite, titles) => {
    for (const spec of suite.specs ?? []) {
      const title = [...titles, spec.title].join(" › ");
      for (const test of spec.tests) {
        const annotations = [...(test.annotations ?? []), ...test.results.flatMap((result) => result.annotations ?? [])];
        tests.push({
          id: spec.id,
          file: spec.file,
          title,
          name: `${spec.file} › ${title}`,
          status: test.status,
          ms: test.results.at(-1)?.duration ?? 0,
          spentMs: test.results.reduce((sum, result) => sum + result.duration, 0),
          reason: annotations.find((a) => a.type === "skip" || a.type === "fixme")?.description ?? "",
        });
      }
    }
    for (const child of suite.suites ?? []) walk(child, [...titles, child.title]);
  };
  for (const file of report.suites ?? []) walk(file, []);
  return tests;
}

/** Tests that no shard ran, that more than one ran, or that the list doesn't hold; and shards that listed other tests. */
export function inventoryProblems(lists, shards) {
  const problems = [];
  if (lists.length === 0 || lists[0].length === 0) return ["the test list is empty"];
  const ids = (tests) =>
    tests
      .map((test) => test.id)
      .sort()
      .join("\n");
  if (lists.some((list) => ids(list) !== ids(lists[0]))) problems.push("the shards listed different tests");
  const listed = new Map();
  for (const test of lists[0]) {
    if (listed.has(test.id)) problems.push(`listed twice: ${test.name}`);
    listed.set(test.id, test);
  }
  const ran = new Map();
  for (const test of shards.flat()) ran.set(test.id, { test, times: (ran.get(test.id)?.times ?? 0) + 1 });
  for (const [id, test] of listed) if (!ran.has(id)) problems.push(`in no shard: ${test.name}`);
  for (const [id, { test, times }] of ran) {
    if (times > 1) problems.push(`in ${times} shards: ${test.name}`);
    if (!listed.has(id)) problems.push(`ran but not listed: ${test.name}`);
  }
  return problems;
}

/** Skips nobody authorized, by name and by the reason the test gives, and authorizations no skipped test matches. */
export function skipProblems(tests, authorized) {
  const problems = [];
  const allowed = new Map();
  for (const group of authorized) {
    if (!group.reason?.trim() || !group.unlock?.trim()) problems.push("an authorized group has no reason or no way to unlock it");
    for (const name of group.tests) {
      if (allowed.has(name)) problems.push(`authorized twice: ${name}`);
      allowed.set(name, group);
    }
  }
  const skipped = new Map(tests.filter((test) => test.status === "skipped").map((test) => [test.name, test]));
  for (const [name, { reason }] of skipped) {
    const given = reason || "no reason given";
    if (!allowed.has(name)) problems.push(`skipped without authorization: ${name} (${given})`);
    else if (allowed.get(name).reason !== reason) problems.push(`skipped for another reason than the authorized one: ${name} (${given})`);
  }
  const known = new Set(tests.map((test) => test.name));
  for (const name of allowed.keys())
    if (!skipped.has(name))
      problems.push(`${known.has(name) ? "runs now, so take it off the list" : "authorized but not in the suite"}: ${name}`);
  return problems;
}

const median = (values) => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted.length ? (sorted[(sorted.length - 1) >> 1] + sorted[sorted.length >> 1]) / 2 : 1;
};

/** Tests the ledger holds that the suite no longer does, and removals nobody proved safe. `news` lists unjudged tests. */
export function ledgerProblems(names, ledgerNames, removed) {
  const listed = new Set(names);
  const known = new Set(ledgerNames);
  return {
    errors: [
      ...ledgerNames
        .filter((name) => !listed.has(name))
        .map((name) => `gone from the suite but in the ledger (yarn test:audit --write): ${name}`),
      ...removed.filter((row) => !row.provenBy?.trim()).map((row) => `removed without saying what proves it safe: ${row.id} ${row.test}`),
    ],
    news: names.filter((name) => !known.has(name)).map((name) => `not in the ledger yet (yarn test:audit --write): ${name}`),
  };
}

const sum = (values) => values.reduce((total, value) => total + value, 0);

/**
 * The suite's cost against its budget, judged twice. The suite pays for every try; a test's own limit reads its last,
 * so that one which timed out and then passed is reported as a retry instead of failing the run.
 *
 * `paced`: a slow runner stretches every test alike, so each shard's times are first divided by how it compares with the
 * reference: the median ratio over the tests both know. That ratio never makes a shard look worse.
 *
 * `absolute`: the seconds as spent. A slowdown of the whole app looks like a slow runner to the first, so this one
 * doesn't forgive it, and leaves room only for the spread real runners have shown.
 */
export function budgetReport(shards, reference, budget, lane = "") {
  const errors = [];
  const warnings = [];
  const judge = (value, limit, what) => {
    if (value > limit.fail) errors.push(`${what}: ${value.toFixed(0)} s, over the limit of ${limit.fail} s`);
    else if (value > limit.warn) warnings.push(`${what}: ${value.toFixed(0)} s, over the target of ${limit.warn} s`);
  };
  const costs = shards.map((tests) => {
    const ran = tests.filter((test) => test.status !== "skipped");
    const known = ran.filter((test) => reference.get(test.name) >= budget.compareFromMs);
    const pace = Math.max(1, median(known.map((test) => test.ms / reference.get(test.name))));
    for (const test of ran) {
      judge(test.ms / 1000 / pace, budget.paced.testSeconds, `${test.name}, at the usual pace`);
      judge(test.ms / 1000, budget.absolute.testSeconds, `${test.name}, as spent`);
    }
    if (pace > budget.paceWarn)
      warnings.push(`a shard ran at ${pace.toFixed(2)} times the usual length: a slow runner, or the app got slower`);
    const spent = sum(ran.map((test) => test.spentMs)) / 1000;
    return { pace, spent, paced: spent / pace, retries: sum(ran.map((test) => test.spentMs - test.ms)) / 1000 };
  });
  const total = (key) => sum(costs.map((cost) => cost[key]));
  judge(total("paced"), budget.paced.suiteSeconds, `${lane} end-to-end tests at the usual pace`.trim());
  judge(total("spent"), budget.absolute.suiteSeconds, `${lane} end-to-end tests as spent, whatever the runners`.trim());
  return {
    paces: costs.map((cost) => cost.pace),
    spent: total("spent"),
    paced: total("paced"),
    retries: total("retries"),
    errors,
    warnings,
  };
}

const readRows = (path) =>
  readFileSync(path, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));

/** The ledger's end-to-end rows by the name a report gives them, with the time on record. */
export const ledgerTimes = (rows) => new Map(rows.map((row) => [`${row.file.split("/e2e/")[1]} › ${row.test}`, row.costMs]));

function main(reports) {
  const dirs = readdirSync(reports).sort();
  const expected = Number(process.env.SHARDS);
  const lists = dirs.map((dir) => readTests(readJson(join(reports, dir, "list.json"))));
  const shards = dirs.map((dir) => readTests(readJson(join(reports, dir, "report.json"))));
  const tests = shards.flat();
  const ledger = ledgerTimes(readRows(join(root, "testing/ledger/e2e.jsonl")));
  // Each lane has its own, or the one could grow into the other's share.
  const { lanes, ...rules } = readJson(join(root, "testing/e2e-budget.json"));
  const laneOf = (dir) => (dir.endsWith("account") ? "account" : "mocks");
  const budgets = Object.entries(lanes).map(([lane, limits]) => ({
    lane,
    ...budgetReport(
      shards.filter((_, i) => laneOf(dirs[i]) === lane),
      ledger,
      { ...rules, ...limits },
      lane,
    ),
  }));
  const budget = { errors: budgets.flatMap((b) => b.errors), warnings: budgets.flatMap((b) => b.warnings) };
  const audit = ledgerProblems(
    (lists[0] ?? []).map((test) => test.name),
    [...ledger.keys()],
    readRows(join(root, "testing/removed.jsonl")),
  );
  // The database checks run on one of the shards, which leaves their result beside its own.
  const database = dirs.map((dir) => join(reports, dir, "database-checks.txt")).filter(existsSync);
  const errors = [
    ...(database.length === 1 ? [] : [`the database checks passed on ${database.length} shards, expected 1`]),
    ...(dirs.length === expected ? [] : [`${dirs.length} shard reports, expected ${expected}`]),
    ...inventoryProblems(lists, shards),
    ...skipProblems(tests, readJson(join(root, "testing/authorized-skips.json"))),
    ...audit.errors,
    ...budget.errors,
  ];
  const flaky = tests.filter((test) => test.status === "flaky").map((test) => `passed only on a retry: ${test.name}`);
  for (const text of errors) console.log(`::error::${text}`);
  for (const text of [...flaky, ...audit.news, ...budget.warnings]) console.log(`::warning::${text}`);

  const count = (status) => tests.filter((test) => test.status === status).length;
  const summary = [
    ...database.map((path) => `**Database:** ${readFileSync(path, "utf8").trim()}\n`),
    `**End to end:** ${lists[0]?.length ?? 0} tests listed, ${new Set(tests.map((t) => t.id)).size} accounted for in ${dirs.length} shards (${shards.map((s) => s.length).join(" + ")}).`,
    `${count("expected")} passed, ${count("flaky")} passed on a retry, ${count("unexpected")} failed, ${count("skipped")} skipped.`,
    ...budgets.map(
      (b) =>
        `${b.lane}: ${b.spent.toFixed(0)} s of test time, ${b.retries.toFixed(0)} s of it on retries; ${b.paced.toFixed(0)} s at the usual pace (ran at ${b.paces.map((pace) => pace.toFixed(2)).join(", ")}).`,
    ),
    ...[...errors, ...flaky, ...audit.news, ...budget.warnings].map((text) => `- ${text}`),
  ].join("\n");
  console.log(summary);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${summary}\n`);
  if (errors.length > 0) process.exitCode = 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main(process.argv[2]);
