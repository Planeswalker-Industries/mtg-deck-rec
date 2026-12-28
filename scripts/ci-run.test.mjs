import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { REUSE_MAX_AGE_HOURS, reuseProblems, runCost, verdictProblems } from "./ci-run.mjs";

const NOW = Date.parse("2026-12-28T20:00:00Z");
const LATER = "2026-12-28T21:00:00Z";
const candidate = { tree: "abc", image: "ubuntu24/20261220.1" };
const proof = () => ({
  record: { version: 1, full: true, tree: "abc", images: ["ubuntu24/20261220.1"], runId: 7, at: "2026-12-28T18:00:00Z" },
  run: {
    id: 7,
    path: ".github/workflows/ci.yml",
    event: "push",
    status: "completed",
    conclusion: "success",
    repository: "o/r",
    headRepository: "o/r",
  },
  runTree: "abc",
});
const changed = (change) => {
  const p = proof();
  change(p);
  return reuseProblems(candidate, p, NOW);
};

describe("reuseProblems", () => {
  it("accepts the same tree, on the same image, from a recent full run that passed", () => {
    assert.deepEqual(reuseProblems(candidate, proof(), NOW), []);
  });

  for (const [what, change] of [
    ["another recorded tree", (p) => (p.record.tree = "abd")],
    ["a commit that holds another tree than its record says", (p) => (p.runTree = "abd")],
    ["a run that itself reused a result", (p) => (p.record.full = false)],
    ["a record of another format", (p) => (p.record.version = 0)],
    ["a record copied from another run", (p) => (p.record.runId = 8)],
    ["a pull request's run", (p) => (p.run.event = "pull_request")],
    ["another workflow", (p) => (p.run.path = ".github/workflows/other.yml")],
    ["a fork", (p) => (p.run.headRepository = "x/r")],
    ["a run that failed", (p) => (p.run.conclusion = "failure")],
    ["a run still going", (p) => (p.run.status = "in_progress")],
    ["one job on another runner image", (p) => p.record.images.push("ubuntu24/20261221.1")],
    ["no known image", (p) => (p.record.images = [])],
    ["a result past its age", (p) => (p.record.at = new Date(NOW - (REUSE_MAX_AGE_HOURS + 1) * 3_600_000).toISOString())],
    ["a date in the future", (p) => (p.record.at = "2026-12-29T18:00:00Z")],
    ["no date", (p) => delete p.record.at],
  ])
    it(`refuses ${what}`, () => assert.equal(changed(change).length, 1));

  it("refuses when either side doesn't know its image or tree", () => {
    assert.notDeepEqual(reuseProblems({ ...candidate, image: null }, proof(), NOW), []);
    assert.notDeepEqual(reuseProblems({ image: candidate.image }, { ...proof(), runTree: undefined }, NOW), []);
    assert.notDeepEqual(reuseProblems(candidate, { runTree: "abc" }, NOW), []);
  });
});

describe("verdictProblems", () => {
  const needs = (results) => Object.fromEntries(Object.entries(results).map(([name, result]) => [name, { result }]));

  it("passes a full run only when every job passed", () => {
    assert.deepEqual(verdictProblems(needs({ plan: "success", unit: "success", e2e: "success" }), false), []);
    for (const result of ["failure", "cancelled", "skipped"])
      assert.equal(verdictProblems(needs({ plan: "success", unit: "success", e2e: result }), false).length, 1);
  });

  it("passes a reused run only when nothing ran", () => {
    assert.deepEqual(verdictProblems(needs({ plan: "success", unit: "skipped", e2e: "skipped" }), true, LATER, NOW), []);
    assert.equal(verdictProblems(needs({ plan: "success", unit: "skipped", e2e: "failure" }), true, LATER, NOW).length, 1);
  });

  it("refuses a reused result whose proof has aged out, or has no date", () => {
    const reused = needs({ plan: "success", unit: "skipped" });
    for (const until of ["2026-12-28T19:59:59Z", "", undefined]) assert.equal(verdictProblems(reused, true, until, NOW).length, 1);
  });

  it("fails when the plan failed or there is nothing to judge", () => {
    assert.equal(verdictProblems(needs({ plan: "failure", unit: "skipped" }), true).length, 1);
    assert.equal(verdictProblems(needs({ plan: "success" }), false).length, 1);
    assert.equal(verdictProblems({}, false).length, 1);
  });
});

describe("runCost", () => {
  it("takes overlapping jobs once in wall-clock and in full in runner-minutes", () => {
    const at = (minute) => new Date(NOW + minute * 60_000).toISOString();
    const cost = runCost([
      { name: "a", started_at: at(0), completed_at: at(3), conclusion: "success" },
      { name: "b", started_at: at(1), completed_at: at(6), conclusion: "success" },
      { name: "c", started_at: at(0), completed_at: at(9), conclusion: "skipped" },
      { name: "d", started_at: at(6), completed_at: null, conclusion: null },
    ]);
    assert.equal(cost.wall, 6);
    assert.equal(cost.runner, 8);
    assert.deepEqual(
      cost.jobs.map((job) => job.name),
      ["b", "a"],
    );
  });
});
