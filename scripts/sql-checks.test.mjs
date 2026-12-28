import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { problemsOf, script, verdict } from "./sql-checks.mjs";

const TABLE = "create temp table t (name text, ok boolean, detail text);";
const CHECK = `begin;\n${TABLE}\nselect 1;\nrollback;\n`;
const done = (...lines) => ({ status: 0, output: lines.join("\n") });

describe("script", () => {
  it("loads the fixture first and reads the results back before the last rollback", () => {
    const sql = script(`begin;\n${TABLE}\nrollback;\nbegin;\nrollback;\n`, "-- fixture");
    assert.match(sql, /^begin;\n-- fixture\n/);
    assert.ok(sql.indexOf("sql-checks: ran") > sql.indexOf("rollback;\nbegin;"));
    assert.match(sql, /sql-checks: ran[^\n]*\nrollback;\n$/);
  });

  it("refuses a check that would leave its rows behind", () => {
    assert.throws(() => script("begin;\nselect 1;\ncommit;\n", ""), /rollback/);
  });
});

describe("problemsOf", () => {
  it("passes a check whose results all hold", () => {
    assert.deepEqual(problemsOf(CHECK, done("a|PASS|", "sql-checks: ran 3")), []);
  });

  it("fails on a recorded failure although psql ended well, and names it", () => {
    assert.deepEqual(problemsOf(CHECK, done("sql-checks: failed a player sees another's deck: 1", "sql-checks: ran 3")), [
      "a player sees another's deck: 1",
    ]);
  });

  it("fails on an error, with the first one", () => {
    assert.deepEqual(problemsOf(CHECK, { status: 3, output: "ERROR:  first\nERROR:  second" }), ["ERROR:  first"]);
  });

  it("fails when nothing was checked or nothing was reported", () => {
    assert.deepEqual(problemsOf(CHECK, done("sql-checks: ran 0")), ["checked nothing"]);
    assert.deepEqual(problemsOf(CHECK, done("")), ["checked nothing"]);
  });

  it("takes a check without the results table only if it can raise", () => {
    assert.deepEqual(problemsOf("begin;\ndo $$ begin raise exception 'x'; end $$;\nrollback;", done("")), []);
    assert.equal(problemsOf("begin;\nselect 1;\nrollback;", done("")).length, 1);
  });
});

describe("verdict", () => {
  const group = (...tests) => ({ reason: "needs scores", unlock: "more fixture", tests });
  const result = (name, ...problems) => ({ name, problems });

  it("leaves out only the named checks, and only while they still fail", () => {
    assert.deepEqual(verdict([result("a"), result("b", "no rows")], [group("b")]), { errors: [], skipped: ["b"] });
    assert.deepEqual(verdict([result("a", "broken")], []).errors, ["a: broken"]);
    assert.equal(verdict([result("b")], [group("b")]).errors.length, 1);
  });

  it("refuses a stale name and a group without a reason", () => {
    assert.equal(verdict([result("a")], [group("gone")]).errors.length, 1);
    assert.equal(verdict([result("b", "x")], [{ ...group("b"), reason: "" }]).errors.length, 1);
  });
});
