#!/usr/bin/env node
// Judges a sharded end-to-end run from its shards' JSON reports: every listed test ran in exactly one shard, only the
// skips `testing/authorized-skips.json` names were skipped, and the suite is inside `testing/e2e-budget.json`.

import { appendFileSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));

/** Every test of a Playwright JSON report, in order: `{ id, file, title, name, status, ms, reason }`. */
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

/**
 * The suite's cost against its budget. A slow runner stretches every test alike, so times are first divided by how this
 * run compares with the reference: the median ratio over the tests both know. That ratio never makes a run look worse.
 */
export function budgetReport(tests, reference, budget) {
  const ran = tests.filter((test) => test.status !== "skipped");
  const ratios = ran.filter((test) => reference.get(test.name) >= budget.compareFromMs).map((test) => test.ms / reference.get(test.name));
  const pace = Math.max(1, median(ratios));
  const seconds = (ms) => ms / 1000 / pace;
  const total = ran.reduce((sum, test) => sum + seconds(test.ms), 0);
  const errors = [];
  const warnings = [];
  const judge = (value, limit, what) => {
    if (value > limit.fail) errors.push(`${what}: ${value.toFixed(0)} s, over the limit of ${limit.fail} s`);
    else if (value > limit.warn) warnings.push(`${what}: ${value.toFixed(0)} s, over the target of ${limit.warn} s`);
  };
  judge(total, budget.suiteSeconds, "all end-to-end tests together");
  for (const test of ran) judge(seconds(test.ms), budget.testSeconds, test.name);
  if (pace > budget.paceWarn)
    warnings.push(`tests ran at ${pace.toFixed(2)} times their usual length: a slow runner, or the app got slower`);
  return { pace, total, errors, warnings };
}

/** End-to-end times by test name, from the ledger. */
export function referenceTimes(ledger) {
  return new Map(
    ledger
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line))
      .filter((row) => row.costMs > 0)
      .map((row) => [`${row.file.split("/e2e/")[1]} › ${row.test}`, row.costMs]),
  );
}

function main(reports) {
  const dirs = readdirSync(reports).sort();
  const expected = Number(process.env.SHARDS);
  const lists = dirs.map((dir) => readTests(readJson(join(reports, dir, "list.json"))));
  const shards = dirs.map((dir) => readTests(readJson(join(reports, dir, "report.json"))));
  const tests = shards.flat();
  const budget = budgetReport(
    tests,
    referenceTimes(readFileSync(join(root, "testing/ledger/e2e.jsonl"), "utf8")),
    readJson(join(root, "testing/e2e-budget.json")),
  );
  const errors = [
    ...(dirs.length === expected ? [] : [`${dirs.length} shard reports, expected ${expected}`]),
    ...inventoryProblems(lists, shards),
    ...skipProblems(tests, readJson(join(root, "testing/authorized-skips.json"))),
    ...budget.errors,
  ];
  const flaky = tests.filter((test) => test.status === "flaky").map((test) => `passed only on a retry: ${test.name}`);
  for (const text of errors) console.log(`::error::${text}`);
  for (const text of [...flaky, ...budget.warnings]) console.log(`::warning::${text}`);

  const count = (status) => tests.filter((test) => test.status === status).length;
  const summary = [
    `**End to end:** ${lists[0]?.length ?? 0} tests listed, ${new Set(tests.map((t) => t.id)).size} accounted for in ${dirs.length} shards (${shards.map((s) => s.length).join(" + ")}).`,
    `${count("expected")} passed, ${count("flaky")} passed on a retry, ${count("unexpected")} failed, ${count("skipped")} skipped.`,
    `${budget.total.toFixed(0)} s of test time after dividing by this runner's pace of ${budget.pace.toFixed(2)}.`,
    ...[...errors, ...flaky, ...budget.warnings].map((text) => `- ${text}`),
  ].join("\n");
  console.log(summary);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${summary}\n`);
  if (errors.length > 0) process.exitCode = 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main(process.argv[2]);
