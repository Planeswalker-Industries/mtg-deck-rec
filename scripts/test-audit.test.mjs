import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { numberRepeats, readJunit, reconcile, tsxFiles } from "./test-audit.mjs";

const row = (id, test, more = {}) => ({
  id,
  file: "a.test.ts",
  test,
  layer: "unit",
  guarantees: ["G01"],
  value: "high",
  disposition: "keep",
  ...more,
});
const found = (test, costMs = 0) => ({ layer: "unit", file: "a.test.ts", test, costMs });

describe("reconcile", () => {
  it("keeps a row's judgement and takes a cost that really changed", () => {
    const { rows, added, removed } = reconcile([row("T0001", "x", { costMs: 900 })], [found("x", 300.4)]);
    assert.deepEqual(rows, [row("T0001", "x", { costMs: 300 })]);
    assert.deepEqual([added, removed], [[], []]);
  });

  it("leaves a cost alone that moved only by the machine's noise", () => {
    assert.equal(reconcile([row("T0001", "x", { costMs: 900 })], [found("x", 1700)]).rows[0].costMs, 900);
    assert.equal(reconcile([row("T0001", "x", { costMs: 9 })], [found("x", 90)]).rows[0].costMs, 9);
  });

  it("keeps the cost on record for a test found without one", () => {
    assert.equal(reconcile([row("T0001", "x", { costMs: 9 })], [found("x")]).rows[0].costMs, 9);
  });

  it("gives a new test the next id, unreviewed, and reports the one that went", () => {
    const { rows, added, removed } = reconcile([row("T0001", "x"), row("T0007", "gone")], [found("x"), found("y")]);
    assert.deepEqual(
      added.map((r) => [r.id, r.disposition]),
      [["T0008", "unreviewed"]],
    );
    assert.deepEqual(
      removed.map((r) => r.id),
      ["T0007"],
    );
    assert.equal(rows.length, 2);
  });
});

it("reconcile never gives an id again that a removed test had", () => {
  assert.equal(reconcile([row("T0001", "x")], [found("x"), found("y")], [row("T0002", "gone")]).added[0].id, "T0003");
});

it("numberRepeats keeps two tests of one name apart", () => {
  assert.deepEqual(
    numberRepeats([found("x"), found("x"), found("y")]).map((t) => t.test),
    ["x", "x (2)", "y"],
  );
});

it("readJunit names a case by its suites and reads escaped names", () => {
  const xml = `<testsuites><testsuite name="outer"><testsuite name="in &amp; out">
    <testcase name="a &gt; b" time="0.002" classname="test"/></testsuite><testcase name="c" time="0"><failure message="x > y"/></testcase></testsuite>
    <testcase name="alone" time="0.5" classname="test"/></testsuites>`;
  assert.deepEqual(readJunit(xml), [
    { test: "outer > in & out > a > b", costMs: 2 },
    { test: "outer > c", costMs: 0 },
    { test: "alone", costMs: 500 },
  ]);
});

it("tsxFiles finds the files a script runs through tsx, and no others", () => {
  const scripts = {
    test: "node --test a.test.mjs b.test.mjs && node --import tsx --test c.test.mjs",
    lint: "eslint && node --test d.test.mjs",
  };
  assert.deepEqual([...tsxFiles(scripts)], ["c.test.mjs"]);
});
