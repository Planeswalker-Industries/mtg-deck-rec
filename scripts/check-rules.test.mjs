// Tests for scripts/check-rules.mjs (node --test): each rule's hit and miss, and the legitimate code that must stay
// quiet (comments explaining a ban, account deletion in the app itself, replaced functions keeping their ACL).

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { blankSql, checkMigrations, findBannedStrings, normalizeArgs } from "./check-rules.mjs";

const rulesOf = (findings) => findings.map((finding) => finding.rule);

describe("findBannedStrings", () => {
  it("flags the Spellbook backend in source, not its comment", () => {
    const code = 'const url = "https://backend.commanderspellbook.com/variants";';
    assert.deepEqual(rulesOf(findBannedStrings("apps/worker/src/jobs/x.ts", code)), ["spellbook-backend"]);
    const comment = " * backend.commanderspellbook.com, its API, disallows every path in robots.txt";
    assert.deepEqual(findBannedStrings("apps/worker/src/jobs/sync-spellbook.ts", comment), []);
    assert.deepEqual(findBannedStrings("apps/worker/src/jobs/x.ts", `// ${code}`), []);
  });

  it("flags edhrec_rank and edhrecRank in every workspace and language, not longer names", () => {
    assert.deepEqual(rulesOf(findBannedStrings("packages/core/src/a.ts", "card.edhrecRank")), ["edhrec-rank"]);
    assert.deepEqual(rulesOf(findBannedStrings("services/search-api/a.go", "row.edhrec_rank")), ["edhrec-rank"]);
    assert.deepEqual(rulesOf(findBannedStrings("supabase/migrations/x.sql", "select edhrec_rank")), []);
    assert.deepEqual(rulesOf(findBannedStrings("apps/worker/src/a.sql", "select edhrec_rank")), ["edhrec-rank"]);
    assert.deepEqual(findBannedStrings("packages/core/src/a.ts", "card.card_edhrec_rank_x"), []);
    assert.deepEqual(findBannedStrings("packages/core/src/a.ts", "  -- like Scryfall's edhrec_rank"), []);
    assert.deepEqual(findBannedStrings("docs/notes.md", "edhrec_rank"), []);
  });

  it("flags account deletion in tests and scripts only", () => {
    const call = 'await supabase.rpc("delete_my_account");';
    assert.deepEqual(rulesOf(findBannedStrings("apps/web/e2e/account.spec.ts", call)), ["account-deletion-in-test"]);
    assert.deepEqual(rulesOf(findBannedStrings("apps/web/scripts/wipe.ts", call)), ["account-deletion-in-test"]);
    assert.deepEqual(rulesOf(findBannedStrings("packages/core/src/a.test.ts", "deleteMyAccount()")), ["account-deletion-in-test"]);
    assert.deepEqual(rulesOf(findBannedStrings("supabase/tests/account.sql", "select public.delete_my_account();")), [
      "account-deletion-in-test",
    ]);
    assert.deepEqual(findBannedStrings("apps/web/src/app/account/actions.ts", call), []);
    assert.deepEqual(findBannedStrings("apps/web/src/lib/server/database.types.ts", "delete_my_account: {"), []);
    assert.deepEqual(findBannedStrings("supabase/migrations/20260921000100_account_deletion.sql", call), []);
  });

  it("leaves the files that define the bans alone", () => {
    assert.deepEqual(findBannedStrings("apps/web/eslint.config.mjs", 'const m = "edhrec_rank";'), []);
    assert.deepEqual(findBannedStrings("apps/web/eslint.rules.test.mjs", "card.edhrecRank"), []);
  });

  it("skips # comment lines in shell scripts only", () => {
    assert.deepEqual(findBannedStrings("apps/web/scripts/x.sh", "  # never call delete_my_account"), []);
    assert.deepEqual(rulesOf(findBannedStrings("apps/web/scripts/x.sh", "psql -c 'select delete_my_account()'")), [
      "account-deletion-in-test",
    ]);
  });

  it("gives the line number", () => {
    const [finding] = findBannedStrings("apps/worker/src/a.ts", "const a = 1;\nconst b = card.edhrecRank;\n");
    assert.equal(finding.line, 2);
  });
});

describe("blankSql", () => {
  it("blanks comments, strings and bodies, keeping newlines and identifier names", () => {
    const sql = "create table \"x\" (a int); -- grant\ncomment on table x is 'a; b';\n$$ grant; $$";
    const blanked = blankSql(sql);
    assert.equal(blanked.length, sql.length);
    assert.equal(blanked.split("\n").length, 3);
    assert.ok(blanked.includes(" x  (a int);"));
    assert.ok(!blanked.includes("grant"));
    assert.ok(!blanked.includes("a; b"));
  });

  it("keeps literals when asked", () => {
    assert.ok(blankSql("execute 'grant x'; -- c", { keepLiterals: true }).includes("'grant x'"));
  });
});

describe("normalizeArgs", () => {
  it("drops names, modes, defaults and OUT arguments, and folds aliases", () => {
    assert.equal(normalizeArgs("p_ids integer[], p_limit int default 10"), "integer[],integer");
    assert.equal(normalizeArgs("integer[], integer"), "integer[],integer");
    assert.equal(normalizeArgs("in p_a text, out p_b int, p_c double precision = 1"), "text,double precision");
    assert.equal(normalizeArgs("timestamp with time zone, numeric(10,2)"), "timestamp with time zone,numeric(10,2)");
    assert.equal(normalizeArgs(""), "");
  });
});

const AFTER = "20261216000200";
const migration = (version, text) => ({ path: `supabase/migrations/${version}_x.sql`, text });
const OLD = "20261201000000";
const NEW = "20261217000000";

describe("checkMigrations: grants", () => {
  it("flags a new public function without a grant", () => {
    const findings = checkMigrations(
      [migration(NEW, "\ncreate function public.f(p_a integer)\nreturns int language sql as $$ select 1 $$;")],
      AFTER,
    );
    assert.deepEqual(rulesOf(findings), ["migration-grant"]);
    assert.equal(findings[0].line, 2);
    assert.equal(findings[0].path, `supabase/migrations/${NEW}_x.sql`);
  });

  it("accepts a grant or revoke naming it, qualified or not", () => {
    const create = "create function public.f(p_a integer) returns int language sql as $$ select 1 $$;";
    for (const grant of [
      "revoke all on function public.f(integer) from public, anon;",
      "grant execute on function f(integer) to service_role;",
      "revoke execute on function public.g(), public.f(integer) from public;",
      "do $$ begin execute format('grant execute on function %s to service_role', 'public.f(integer)'); end $$;",
    ]) {
      assert.deepEqual(checkMigrations([migration(NEW, `${create}\n${grant}`)], AFTER), [], grant);
    }
  });

  it("does not count a grant on another object or in a comment", () => {
    const create = "create function public.f(p_a integer) returns int language sql as $$ select 1 $$;";
    for (const other of [
      "grant execute on function public.f_other(integer) to anon;",
      "-- grant execute on function public.f(integer) to anon;",
      "grant execute on function corpus.f(integer) to anon;",
    ]) {
      assert.deepEqual(rulesOf(checkMigrations([migration(NEW, `${create}\n${other}`)], AFTER)), ["migration-grant"], other);
    }
  });

  it("lets a replace with the same signature keep its ACL", () => {
    const files = [
      migration(
        OLD,
        "create function public.f(p_a integer) returns int language sql as $$ select 1 $$;\n" +
          "grant execute on function public.f(integer) to anon;",
      ),
      migration(NEW, "create or replace function public.f(p_renamed int) returns int language sql as $$ select 2 $$;"),
    ];
    assert.deepEqual(checkMigrations(files, AFTER), []);
  });

  it("flags a new overload, and a function dropped and created again", () => {
    const old = migration(OLD, "create function public.f(p_a integer) returns int language sql as $$ select 1 $$;");
    const overload = migration(
      NEW,
      "create or replace function public.f(p_a integer, p_b text) returns int language sql as $$ select 1 $$;",
    );
    assert.deepEqual(rulesOf(checkMigrations([old, overload], AFTER)), ["migration-grant"]);
    const recreated = migration(
      NEW,
      "drop function public.f(integer);\n" + "create function public.f(p_a integer) returns int language sql as $$ select 1 $$;",
    );
    assert.deepEqual(rulesOf(checkMigrations([old, recreated], AFTER)), ["migration-grant"]);
  });

  it("reads procedures and quoted names", () => {
    const procedure = "create procedure public.p() language sql as $$ select 1 $$;";
    assert.deepEqual(rulesOf(checkMigrations([migration(NEW, procedure)], AFTER)), ["migration-grant"]);
    const quoted = 'create function public."f"() returns int language sql as $$ select 1 $$;';
    assert.deepEqual(rulesOf(checkMigrations([migration(NEW, quoted)], AFTER)), ["migration-grant"]);
  });

  it("matches a drop by signature when a default holds an array", () => {
    const old = migration(OLD, "create function public.f(p_a int[] default array[1,2]) returns int language sql as $$ select 1 $$;");
    const recreated = migration(
      NEW,
      "drop function public.f(int[]);\ncreate function public.f(p_a int[]) returns int language sql as $$ select 1 $$;",
    );
    assert.deepEqual(rulesOf(checkMigrations([old, recreated], AFTER)), ["migration-grant"]);
  });

  it("checks only files after the cutoff", () => {
    const files = [migration(OLD, "create function public.f() returns int language sql as $$ select 1 $$;")];
    assert.deepEqual(checkMigrations(files, AFTER), []);
  });

  it("ignores other schemas, temp tables and trigger functions", () => {
    const text = [
      "create function corpus.f() returns int language sql as $$ select 1 $$;",
      "create table archidekt.t (a int);",
      "create temp table stg (a int);",
      "create function public.touch() returns trigger language plpgsql as $$ begin return new; end $$;",
    ].join("\n");
    assert.deepEqual(checkMigrations([migration(NEW, text)], AFTER), []);
  });

  it("flags a new public table without a grant and accepts one with it", () => {
    const create = "create table public.t (a int);\nalter table public.t enable row level security;";
    assert.deepEqual(rulesOf(checkMigrations([migration(NEW, create)], AFTER)), ["migration-grant"]);
    assert.deepEqual(rulesOf(checkMigrations([migration(NEW, "create table if not exists t (a int);")], AFTER)), ["migration-grant"]);
    const granted = `${create}\nrevoke all on public.t from anon, authenticated;\ngrant select on public.t to anon;`;
    assert.deepEqual(checkMigrations([migration(NEW, granted)], AFTER), []);
    assert.deepEqual(rulesOf(checkMigrations([migration(NEW, "create view public.v as select 1;")], AFTER)), ["migration-grant"]);
    const view = migration(OLD, "create view public.v as select 1;");
    assert.deepEqual(checkMigrations([view, migration(NEW, "create or replace view public.v as select 2;")], AFTER), []);
    const existing = migration(OLD, "create table public.t (a int);");
    assert.deepEqual(checkMigrations([existing, migration(NEW, "create table if not exists public.t (a int);")], AFTER), []);
  });
});

describe("checkMigrations: enable_nestloop", () => {
  const granted = (sql) => `${sql}\ngrant execute on function public.f(integer) to anon;`;
  const setOff = "create function public.f(p_a integer) returns int language sql set enable_nestloop = off as $$ select 1 $$;";

  it("carries a SET from an earlier file to a later replace", () => {
    const later = migration(NEW, "create or replace function public.f(p_a integer) returns int language sql as $$ select 2 $$;");
    const findings = checkMigrations([migration(OLD, granted(setOff)), later], AFTER);
    assert.deepEqual(rulesOf(findings), ["migration-nestloop"]);
  });

  it("carries a SET made by alter function", () => {
    const old = migration(
      OLD,
      granted(
        "create function public.f(p_a integer) returns int language sql as $$ select 1 $$;\n" +
          "alter function public.f(integer) set enable_nestloop = off;",
      ),
    );
    const later = migration(NEW, "create or replace function public.f(p_a integer) returns int language sql as $$ select 2 $$;");
    assert.deepEqual(rulesOf(checkMigrations([old, later], AFTER)), ["migration-nestloop"]);
  });

  it("accepts the SET repeated in the clauses, after the body, or by alter in the same file", () => {
    const old = migration(OLD, granted(setOff));
    for (const text of [
      "create or replace function public.f(p_a integer) returns int language sql\nset enable_nestloop = off\nas $$ select 2 $$;",
      "create or replace function public.f(p_a integer) returns int as $$ select 2 $$ language sql set enable_nestloop = on;",
      "create or replace function public.f(p_a integer) returns int language sql as $$ select 2 $$;\n" +
        "alter function public.f(integer) set enable_nestloop = off;",
    ]) {
      assert.deepEqual(checkMigrations([old, migration(NEW, text)], AFTER), [], text);
    }
  });

  it("does not take a SET inside the body or a comment", () => {
    const old = migration(OLD, granted(setOff));
    const text =
      "-- set enable_nestloop = off\ncreate or replace function public.f(p_a integer) returns int language plpgsql " +
      "as $$ begin set enable_nestloop = off; return 1; end $$;";
    assert.deepEqual(rulesOf(checkMigrations([old, migration(NEW, text)], AFTER)), ["migration-nestloop"]);
  });

  it("does not take an alter placed before the replace that resets it", () => {
    const text =
      "alter function public.f(integer) set enable_nestloop = off;\n" +
      "create or replace function public.f(p_a integer) returns int language sql as $$ select 2 $$;";
    assert.deepEqual(rulesOf(checkMigrations([migration(OLD, granted(setOff)), migration(NEW, text)], AFTER)), ["migration-nestloop"]);
  });

  it("forgets the SET once every signature is dropped", () => {
    const text = granted(
      "drop function public.f(integer);\n" + "create function public.f(p_a integer) returns int language sql as $$ select 2 $$;",
    );
    assert.deepEqual(checkMigrations([migration(OLD, granted(setOff)), migration(NEW, text)], AFTER), []);
  });

  it("stops after reset", () => {
    const reset = migration("20261210000000", "alter function public.f(integer) reset enable_nestloop;");
    const later = migration(NEW, "create or replace function public.f(p_a integer) returns int language sql as $$ select 2 $$;");
    assert.deepEqual(checkMigrations([migration(OLD, granted(setOff)), reset, later], AFTER), []);
  });

  it("reads files in version order whatever order they come in", () => {
    const later = migration(NEW, "create or replace function public.f(p_a integer) returns int language sql as $$ select 2 $$;");
    assert.deepEqual(rulesOf(checkMigrations([later, migration(OLD, granted(setOff))], AFTER)), ["migration-nestloop"]);
  });
});
