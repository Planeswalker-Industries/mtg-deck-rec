import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { budgetReport, inventoryProblems, ledgerProblems, ledgerTimes, readTests, skipProblems } from "./e2e-report.mjs";

const test = (name, status = "expected", ms = 1000, reason = status === "skipped" ? "needs cards" : "") => ({
  id: name,
  name,
  status,
  ms,
  spentMs: ms,
  reason,
});

describe("readTests", () => {
  it("names a test by its file and every title above it, and keeps its last try and all its tries apart", () => {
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
      readTests(report).map(({ name, status, ms, spentMs, reason }) => ({ name, status, ms, spentMs, reason })),
      [
        { name: "a.spec.ts › plain", status: "flaky", ms: 4, spentMs: 13, reason: "" },
        { name: "a.spec.ts › by touch › swipes", status: "skipped", ms: 0, spentMs: 0, reason: "why" },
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

describe("ledgerProblems", () => {
  it("names a test deleted or renamed in the suite, and lists a new one without failing", () => {
    const { errors, news } = ledgerProblems(["a", "new"], ["a", "gone"], []);
    assert.equal(errors.length, 1);
    assert.match(errors[0], /gone$/);
    assert.equal(news.length, 1);
  });

  it("refuses a removal that names no proof", () => {
    const row = { id: "T0001", test: "x" };
    assert.equal(ledgerProblems(["a"], ["a"], [row, { ...row, provenBy: " " }]).errors.length, 2);
    assert.deepEqual(ledgerProblems(["a"], ["a"], [{ ...row, provenBy: "T0002 fails on the same break" }]).errors, []);
  });
});

describe("budgetReport", () => {
  const budget = {
    compareFromMs: 500,
    paceWarn: 1.5,
    paced: { suiteSeconds: { warn: 12, fail: 15 }, testSeconds: { warn: 6, fail: 10 } },
    absolute: { suiteSeconds: { warn: 30, fail: 35 }, testSeconds: { warn: 20, fail: 25 } },
  };
  const names = ["a", "b", "c", "d", "e"];
  const reference = new Map(names.map((name) => [name, 2000]));
  const run = (factor, ...more) => [...names.map((name) => test(name, "expected", 2000 * factor)), ...more];

  it("passes the usual run, and the same run on a runner twice as slow, which it mentions", () => {
    assert.deepEqual(budgetReport([run(1)], reference, budget).errors, []);
    const slow = budgetReport([run(2)], reference, budget);
    assert.deepEqual([slow.spent, slow.paced], [20, 10]);
    assert.deepEqual(slow.errors, []);
    assert.equal(slow.warnings.length, 1);
  });

  it("gives each shard its own pace, so one slow runner of three is forgiven", () => {
    const [a, b, c, d, e] = run(1);
    const slow = { ...e, ms: 6000, spentMs: 6000 };
    const report = budgetReport([[a, b], [c, d], [slow]], reference, budget);
    assert.deepEqual(report.paces, [1, 1, 3]);
    assert.equal(report.paced, 10);
  });

  it("fails tests added past the limit, however slow the runner", () => {
    const added = (factor) => run(factor, test("x", "expected", 3000 * factor), test("y", "expected", 3000 * factor));
    assert.equal(budgetReport([added(1)], reference, budget).errors.length, 1);
    assert.equal(budgetReport([added(2)], reference, budget).errors.length, 1);
  });

  it("fails the whole suite slowing down, which the pace alone would forgive", () => {
    const { errors } = budgetReport([run(4)], reference, budget);
    assert.equal(errors.length, 1);
    assert.match(errors[0], /as spent/);
  });

  it("charges the suite for every try, and a test only for its last", () => {
    const retried = { ...test("a", "flaky", 2000), spentMs: 13_000 };
    const report = budgetReport([[retried, ...run(1).slice(1)]], reference, budget);
    assert.deepEqual([report.spent, report.retries, report.paces], [21, 11, [1]]);
    assert.equal(report.errors.length, 1);
    assert.match(report.errors[0], /^all end-to-end tests/);
  });

  it("warns, then fails, on one long test, and never credits a fast runner", () => {
    assert.equal(budgetReport([[test("a", "expected", 7000)]], new Map(), budget).warnings.length, 1);
    assert.equal(budgetReport([[test("a", "expected", 11_000)]], new Map(), budget).errors.length, 1);
    assert.deepEqual(budgetReport([run(0.5)], reference, budget).paces, [1]);
  });
});

it("ledgerTimes names a row as a report does, with or without a time", () => {
  const rows = [
    { file: "apps/web/e2e/a.spec.ts", test: "x", costMs: 5 },
    { file: "apps/web/e2e/a.spec.ts", test: "skipped" },
  ];
  assert.deepEqual(
    [...ledgerTimes(rows)],
    [
      ["a.spec.ts › x", 5],
      ["a.spec.ts › skipped", undefined],
    ],
  );
});
