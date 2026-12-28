import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { budgetReport, inventoryProblems, readTests, referenceTimes, skipProblems } from "./e2e-report.mjs";

const test = (name, status = "expected", ms = 1000, reason = status === "skipped" ? "needs cards" : "") => ({
  id: name,
  name,
  status,
  ms,
  reason,
});

describe("readTests", () => {
  it("names a test by its file and every title above it, and takes the last try's time", () => {
    const spec = (title, extra) => ({ title, id: title, file: "a.spec.ts", tests: [{ status: "expected", results: [], ...extra }] });
    const report = {
      suites: [
        {
          title: "a.spec.ts",
          specs: [spec("plain", { status: "flaky", results: [{ duration: 9 }, { duration: 4 }] })],
          suites: [
            {
              title: "by touch",
              specs: [
                spec("swipes", { status: "skipped", results: [{ duration: 0, annotations: [{ type: "skip", description: "why" }] }] }),
              ],
            },
          ],
        },
      ],
    };
    assert.deepEqual(
      readTests(report).map(({ name, status, ms, reason }) => ({ name, status, ms, reason })),
      [
        { name: "a.spec.ts › plain", status: "flaky", ms: 4, reason: "" },
        { name: "a.spec.ts › by touch › swipes", status: "skipped", ms: 0, reason: "why" },
      ],
    );
  });
});

describe("inventoryProblems", () => {
  const list = [test("a"), test("b"), test("c")];

  it("accepts each listed test in one shard", () => {
    assert.deepEqual(inventoryProblems([list, list], [[test("a")], [test("c"), test("b")]]), []);
  });

  it("names a test no shard ran, one two shards ran and one nobody listed", () => {
    assert.deepEqual(inventoryProblems([list], [[test("a")], [test("a"), test("b"), test("d")]]), [
      "in no shard: c",
      "in 2 shards: a",
      "ran but not listed: d",
    ]);
  });

  it("refuses an empty list, a test listed twice and shards that disagree", () => {
    assert.equal(inventoryProblems([[]], [[]]).length, 1);
    assert.equal(inventoryProblems([], []).length, 1);
    assert.deepEqual(inventoryProblems([[test("a"), test("a")]], [[test("a")]]), ["listed twice: a"]);
    assert.deepEqual(inventoryProblems([list, list.slice(1)], [list]), ["the shards listed different tests"]);
  });
});

describe("skipProblems", () => {
  const group = (...tests) => ({ reason: "needs cards", unlock: "a seeded catalog", tests });

  it("accepts exactly the skips on the list", () => {
    assert.deepEqual(skipProblems([test("a"), test("b", "skipped")], [group("b")]), []);
  });

  it("names an unlisted skip even when the count is unchanged", () => {
    assert.deepEqual(skipProblems([test("a", "skipped"), test("b")], [group("b")]), [
      "skipped without authorization: a (needs cards)",
      "runs now, so take it off the list: b",
    ]);
  });

  it("refuses an authorized test that skips for another reason", () => {
    assert.equal(skipProblems([test("a", "skipped", 0, "nothing to offer")], [group("a")]).length, 1);
  });

  it("refuses a stale name, a name listed twice and a group without a reason", () => {
    assert.deepEqual(skipProblems([test("a")], [group("gone")]), ["authorized but not in the suite: gone"]);
    assert.deepEqual(skipProblems([test("a", "skipped")], [group("a"), group("a")]), ["authorized twice: a"]);
    assert.equal(skipProblems([test("a", "skipped", 0, " ")], [{ ...group("a"), reason: " " }]).length, 1);
  });
});

describe("budgetReport", () => {
  const budget = { compareFromMs: 500, paceWarn: 1.5, suiteSeconds: { warn: 12, fail: 15 }, testSeconds: { warn: 6, fail: 10 } };
  const names = ["a", "b", "c", "d", "e"];
  const reference = new Map(names.map((name) => [name, 2000]));
  const run = (factor, ...more) => [...names.map((name) => test(name, "expected", 2000 * factor)), ...more];

  it("passes the usual run, and the same run on a runner twice as slow, which it mentions", () => {
    assert.deepEqual(budgetReport(run(1), reference, budget).errors, []);
    const slow = budgetReport(run(2), reference, budget);
    assert.equal(slow.total, 10);
    assert.deepEqual(slow.errors, []);
    assert.equal(slow.warnings.length, 1);
  });

  it("fails tests added past the limit, however slow the runner", () => {
    const added = (factor) => run(factor, test("x", "expected", 3000 * factor), test("y", "expected", 3000 * factor));
    assert.equal(budgetReport(added(1), reference, budget).errors.length, 1);
    assert.equal(budgetReport(added(2), reference, budget).errors.length, 1);
  });

  it("warns, then fails, on one long test, and never credits a fast runner", () => {
    assert.equal(budgetReport([test("a", "expected", 7000)], new Map(), budget).warnings.length, 1);
    assert.equal(budgetReport([test("a", "expected", 11_000)], new Map(), budget).errors.length, 1);
    assert.equal(budgetReport(run(0.5), reference, budget).pace, 1);
  });
});

it("referenceTimes reads the ledger's end-to-end rows by test name", () => {
  const rows = [
    { file: "apps/web/e2e/a.spec.ts", test: "x", costMs: 5 },
    { file: "apps/web/e2e/a.spec.ts", test: "skipped" },
  ];
  assert.deepEqual([...referenceTimes(rows.map((row) => JSON.stringify(row)).join("\n"))], [["a.spec.ts › x", 5]]);
});
