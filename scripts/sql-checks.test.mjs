import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { problemsOf, script, verdict } from "./sql-checks.mjs";

const TABLE = "create temp table t (name text, ok boolean, detail text);";
const CHECK = `begin;\n${TABLE}\nselect 1;\nrollback;\n`;
const done = (...lines) => ({ status: 0, output: lines.join("\n") });

describe("script", () => {
  it("loads the fixture first and reads the results back before the last rollback", () => {
    const { sql, before } = script(`begin;\n${TABLE}\nrollback;\nbegin;\nrollback;\n`, "-- fixture\n-- of two lines");
    assert.match(sql, /^begin;\n-- fixture\n/);
    assert.ok(sql.indexOf("sql-checks: ran") > sql.indexOf("rollback;\nbegin;"));
    assert.match(sql, /sql-checks: ran[^\n]*\nrollback;\n$/);
    assert.equal(sql.split("\n")[before], "begin;");
  });

  it("refuses a check that would leave its rows behind, or stop before its results are read", () => {
    assert.throws(() => script("begin;\nselect 1;\ncommit;\n", ""), /rollback/);
    assert.throws(() => script("begin;\nselect 1;\ncommit;\nbegin;\nrollback;\n", ""), /commits/);
    assert.throws(() => script("begin;\nrollback;\ninsert into x values (1);\n", ""), /last rollback/);
    assert.throws(() => script("begin;\n\\q\nrollback;\n", ""), /quits/);
  });

  it("doesn't take the end of a function for the end of a transaction, nor a comment for a statement", () => {
    script("begin;\n-- commit;\ndo $$ begin\n  perform 1;\nend;\n$$;\nrollback;\n", "");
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

  it("fails on an error, naming the check's own line past the fixture and any notice", () => {
    const output = "psql:<stdin>:12: NOTICE:  skipping\npsql:<stdin>:45: ERROR:  first\nLINE 1: x";
    assert.deepEqual(problemsOf(CHECK, { status: 3, output, before: 40 }), ["line 5: ERROR: first"]);
    assert.deepEqual(problemsOf(CHECK, { status: 1, output: "" }), ["psql ended with 1"]);
  });

  it("fails when nothing was checked or nothing was reported", () => {
    assert.deepEqual(problemsOf(CHECK, done("sql-checks: ran 0")), ["checked nothing"]);
    assert.deepEqual(problemsOf(CHECK, done("")), ["checked nothing"]);
  });

  it("counts what the two older checks assert, and refuses a file that records nothing", () => {
    const older = "begin;\ncreate temp table assertions (name text);\nrollback;";
    assert.deepEqual(problemsOf(older, done("sql-checks: ran 2")), []);
    assert.deepEqual(problemsOf(older, done("sql-checks: ran 0")), ["checked nothing"]);
    assert.equal(problemsOf("begin;\n-- raise exception\nrollback;", done("")).length, 1);
  });
});

describe("verdict", () => {
  const group = (tests) => ({ reason: "needs scores", unlock: "more fixture", tests });
  const result = (name, ...problems) => ({ name, problems });
  const known = group({ b: ["line 9: no rows"] });

  it("leaves out a check only while it has exactly the problem on record", () => {
    assert.deepEqual(verdict([result("a"), result("b", "line 9: no rows")], [known]), { errors: [], skipped: ["b"] });
    assert.deepEqual(verdict([result("a", "broken")], []).errors, ["a: broken"]);
  });

  it("fails on a new problem in a check that is allowed another", () => {
    assert.deepEqual(verdict([result("b", "line 9: no rows", "a private deck is listed")], [known]).errors, [
      "b: a private deck is listed",
    ]);
    assert.equal(verdict([result("b", "line 4: ERROR: gone")], [known]).errors.length, 2);
  });

  it("refuses a stale entry, a stale name and a group without a reason", () => {
    assert.equal(verdict([result("b")], [known]).errors.length, 1);
    assert.equal(verdict([result("a")], [known]).errors.length, 1);
    assert.equal(verdict([result("b", "line 9: no rows")], [{ ...known, reason: "" }]).errors.length, 1);
  });
});
