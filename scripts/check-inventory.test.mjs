import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { inventoryFindings, readingFindings, standingTables } from "./check-inventory.mjs";

describe("standingTables", () => {
  it("follows tables through creates, drops, renames and moves", () => {
    const tables = standingTables([
      "create table public.a (id int); create unlogged table if not exists b (id int); create table corpus.c (id int);",
      "drop table if exists public.a, corpus.c cascade; alter table public.b rename to d; create table public.e (id int);",
      "alter table public.e set schema crawl;",
    ]);
    assert.deepEqual([...tables].sort(), ["crawl.e", "public.d"]);
  });

  it("reads quoted names, a do block, whole schemas and a last statement without its semicolon", () => {
    const tables = standingTables([
      'create table "public"."quoted" (id int); do $$ begin create table public.inside (id int); end $$; create table old.a (id int); create table gone.b (id int);',
      "alter schema old rename to new; drop schema if exists gone cascade; create table public.last (id int); drop table public.last",
    ]);
    assert.deepEqual([...tables].sort(), ["new.a", "public.inside", "public.quoted"]);
  });

  it("leaves out temporary tables, comments and what a function body creates", () => {
    const sql =
      "create temp table t (id int); -- create table public.x (id int)\ncreate function f() returns void as $$ create table public.y (id int); $$;";
    assert.deepEqual([...standingTables([sql])], []);
  });
});

describe("inventoryFindings", () => {
  const line = { kind: "log", writers: "a job", readers: "the admin panel", rebuild: "starts empty", keep: "30 days" };

  it("asks for a line for each table, whole, and none for a table that went", () => {
    const { keep: _keep, ...partial } = line;
    const findings = inventoryFindings(new Set(["public.a", "public.b"]), { "public.a": partial, "public.gone": line });
    assert.equal(findings.length, 3);
    assert.match(findings.join("\n"), /public\.b has no line[\s\S]*public\.a has no "keep"[\s\S]*public\.gone is gone/);
  });

  it("is quiet when they agree", () => assert.deepEqual(inventoryFindings(new Set(["public.a"]), { "public.a": line }), []));
});

it("readingFindings names what the reading of the migrations missed, and what it made up", () => {
  assert.deepEqual(readingFindings(new Set(["public.a"]), new Set(["public.a"])), []);
  const findings = readingFindings(new Set(["public.a", "public.ghost"]), new Set(["public.a", "public.dynamic"]));
  assert.match(findings.join("\n"), /public\.dynamic is in the database[\s\S]*public\.ghost was read/);
});
