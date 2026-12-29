import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { inventoryFindings, standingTables } from "./check-inventory.mjs";
import { judge } from "./data/check-budgets.mjs";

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

describe("budgets", () => {
  const counters = (rows, decks) => ({
    "corpus.decks": { ins: decks, upd: 0, del: 0 },
    "public.commander_card_stats": { ins: 0, upd: rows, del: 0 },
    "public.search_index_queue": { ins: rows, upd: 0, del: rows },
  });
  const snap = {
    taken_at: "2026-12-03T00:00:00Z",
    since: "2026-12-01T00:00:00Z",
    window_h: 48,
    db_bytes: 10e9,
    derived_pairs: 100,
    edhrec_rows_sent: 0,
    scores_partial: { derived_scored: 300 },
    tables: counters(4000, 10),
  };
  const earlier = { ...snap, taken_at: "2026-12-01T00:00:00Z", tables: counters(1000, 5) };
  const limit = (metric, max, after = null) => ({ id: metric, metric, max, after });
  const verdict = (one, status = "proposed", before) => judge(snap, [one], [{ id: "F1", status }], before)[0].verdict;

  it("excuses a breach only while its finding is open", () => {
    assert.equal(verdict(limit("derived.rescoring_ratio", 1.2, "F1")), "known");
    assert.equal(verdict(limit("derived.rescoring_ratio", 1.2, "F1"), "done"), "breach");
    assert.equal(verdict(limit("derived.rescoring_ratio", 1.2)), "breach");
    assert.equal(verdict(limit("derived.db_gb", 12)), "ok");
  });

  it("takes a table's daily rate from two snapshots, and says so when it can't", () => {
    const queued = limit("rate.search_queue_docs_per_day", 1);
    assert.equal(judge(snap, [queued], [], earlier)[0].value, 1500);
    assert.equal(verdict(queued), "needs an earlier snapshot");
    assert.equal(verdict(queued, "proposed", { ...earlier, tables: counters(9000, 5) }), "needs an earlier snapshot");
  });

  it("works rows for one deck out, and says when a metric is missing", () => {
    assert.equal(judge(snap, [limit("derived.serving_rows_per_corpus_deck", 1)], [])[0].value, 400);
    assert.equal(verdict(limit("last_success_h.scryfall_catalog", 42)), "missing");
  });
});
