// Tests for scripts/check-rules.mjs (node --test): each rule's hit and miss, and the legitimate code that must stay
// quiet (comments explaining a ban, account deletion in the app itself, replaced functions keeping their ACL).

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  MIRRORS,
  blankSql,
  blankSqlComments,
  checkMigrations,
  checkMirrors,
  constantSum,
  findBannedStrings,
  goDurationSeconds,
  hexColour,
  listOf,
  mirrorFiles,
  normalizeArgs,
  normalizeCapture,
  sqlFunction,
  sqlTable,
} from "./check-rules.mjs";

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

  it("flags the token tables in source outside the collection's own files", () => {
    for (const code of ['await db.from("token_printings").select("id");', "select * from public.collection_tokens"]) {
      assert.deepEqual(rulesOf(findBannedStrings("apps/web/src/lib/server/recs.ts", code)), ["token-tables"]);
      assert.deepEqual(rulesOf(findBannedStrings("services/search-api/read.go", code)), ["token-tables"]);
      assert.deepEqual(rulesOf(findBannedStrings("apps/web/scripts/x.ts", code)), ["token-tables"]);
      for (const path of [
        "apps/worker/src/jobs/sync-printings.ts",
        "apps/web/src/lib/server/collections.ts",
        "apps/web/src/lib/server/account-collection.ts",
        "apps/web/src/lib/server/database.types.ts",
        "apps/web/e2e/collection.spec.ts",
        "apps/worker/src/lib/scryfall-card.test.ts",
        "supabase/tests/collection-tokens.sql",
      ]) {
        assert.deepEqual(findBannedStrings(path, code), [], path);
      }
    }
    assert.deepEqual(findBannedStrings("apps/web/src/lib/x.ts", 'db.rpc("my_collection_tokens")'), []);
  });

  it("flags requests to sites that refuse us, not the link that sends a player there", () => {
    const code = "const res = await get('https://api2.moxfield.com/v3/decks/all/x');";
    assert.deepEqual(rulesOf(findBannedStrings("packages/core/src/parse/deck-links.ts", code)), ["never-fetched-site"]);
    assert.deepEqual(rulesOf(findBannedStrings("services/search-api/a.go", '"https://edhrec.com/deckpreview/x"')), ["never-fetched-site"]);
    assert.deepEqual(findBannedStrings("packages/core/src/parse/export-targets.ts", "importUrl: 'https://moxfield.com/collection',"), []);
    assert.deepEqual(findBannedStrings("packages/core/src/parse/deck-links.test.ts", "'https://moxfield.com/decks/x'"), []);
  });

  it("keeps the network and the database out of core, and reserve() in one place", () => {
    assert.deepEqual(rulesOf(findBannedStrings("packages/core/src/shop/x.ts", "await fetch(url)")), ["core-network"]);
    assert.deepEqual(rulesOf(findBannedStrings("packages/core/src/shop/x.ts", "import { request } from 'undici';")), ["core-network"]);
    assert.deepEqual(findBannedStrings("packages/core/src/search/client.ts", "await fetch(url)"), []);
    assert.deepEqual(findBannedStrings("packages/core/src/shop/x.ts", "queue.fetch(1); prefetch(2)"), []);
    assert.deepEqual(rulesOf(findBannedStrings("packages/core/src/shop/x.ts", "import postgres from 'postgres';")), ["core-database"]);
    assert.deepEqual(rulesOf(findBannedStrings("apps/worker/src/jobs/x.ts", "const db = await sql.reserve();")), ["worker-reserve"]);
    assert.deepEqual(findBannedStrings("apps/worker/src/lib/db.ts", "const db = await sql.reserve();"), []);
    const flagged = "where (${everyKey} or exists (select 1 from stg_scope s where s.id = c.id))";
    assert.deepEqual(rulesOf(findBannedStrings("apps/worker/src/lib/x.ts", flagged)), ["flag-or-exists"]);
    assert.deepEqual(findBannedStrings("apps/worker/src/lib/x.ts", "where ${inScope('c.id')} and not exists (select 1)"), []);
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

describe("checkMigrations: materialized views and fitted rows", () => {
  const found = (text, path = "supabase/migrations/20270101000100_x.sql") => rulesOf(checkMigrations([{ path, text }]));

  it("flags a materialized view and a fitted row", () => {
    assert.deepEqual(found("create materialized view corpus.x as select 1;"), ["migration-materialized-view"]);
    assert.deepEqual(found("insert into public.app_config (key, value) values ('learned_ranker_deck', '{}');"), ["migration-fitted-row"]);
    for (const where of ["key = 'learned_ranker'", "key='learned_ranker'", "key like 'learned_ranker%'"])
      assert.deepEqual(found(`update public.app_config set value = '{}' where ${where};`), ["migration-fitted-row"], where);
    assert.deepEqual(found("insert into public.app_config (key, value) select 'learned_ranker', '{}'::jsonb;"), ["migration-fitted-row"]);
  });

  it("leaves a plain setting, a read of the row and older files alone", () => {
    assert.deepEqual(found("insert into public.app_config (key, value) values ('worker', '{}');"), []);
    assert.deepEqual(found("select value from public.app_config where key = 'learned_ranker';"), []);
    const names = "update public.app_config set value = value || jsonb_build_object('scorer', 'learned_ranker') where key = 'scoring';";
    assert.deepEqual(found(names), []);
    assert.deepEqual(found("create materialized view x as select 1;", "supabase/migrations/20260913230100_tags.sql"), []);
  });
});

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

describe("checkMirrors", () => {
  const CAP_FILE = "packages/core/src/cap.ts";
  const mirror = (...places) => [{ id: "cap", what: "the cap", places }];
  const owner = { file: CAP_FILE, pattern: /^export const CAP = ([\d_]+);/m };
  const seed = { migration: /"cap":\s*(\d+)/ };
  const capFile = (value) => ({ path: CAP_FILE, text: `// The cap.\nexport const CAP = ${value};\n` });
  const seedOf = (version, value) =>
    migration(version, `insert into public.app_config (key, value)\nvalues ('caps', '{"cap": ${value}}'::jsonb);`);

  it("passes when every place holds the same value", () => {
    assert.deepEqual(checkMirrors(mirror(owner, seed), [capFile("250"), seedOf(OLD, 250)]), []);
    assert.deepEqual(checkMirrors(mirror(owner, seed), [capFile("60_000"), seedOf(OLD, 60000)]), []);
  });

  it("names both places when a copy differs from the owner", () => {
    const findings = checkMirrors(mirror(owner, seed), [capFile("251"), seedOf(OLD, 250)]);
    assert.equal(findings.length, 1);
    const [finding] = findings;
    assert.equal(finding.rule, "mirror");
    assert.equal(finding.path, `supabase/migrations/${OLD}_x.sql`);
    assert.equal(finding.line, 2);
    assert.match(finding.message, /^cap \(the cap\): 250 here, 251 at packages\/core\/src\/cap\.ts:2,/);
  });

  it("reports every copy that differs, each against the owner", () => {
    const second = { file: "services/search-api/cap.go", pattern: /const cap = (\d+)/ };
    const files = [capFile("250"), seedOf(OLD, 300), { path: second.file, text: "const cap = 400\n" }];
    assert.deepEqual(
      checkMirrors(mirror(owner, seed, second), files).map((finding) => finding.path),
      [`supabase/migrations/${OLD}_x.sql`, "services/search-api/cap.go"],
    );
  });

  it("fails when a pattern matches nothing, in a file or in every migration", () => {
    const renamed = { path: CAP_FILE, text: "export const LIMIT = 250;\n" };
    const [inFile] = checkMirrors(mirror(owner, seed), [renamed, seedOf(OLD, 250)]);
    assert.equal(inFile.path, CAP_FILE);
    assert.match(inFile.message, /nothing here matches/);
    const [inMigrations] = checkMirrors(mirror(owner, seed), [capFile("250"), migration(OLD, "select 1;")]);
    assert.equal(inMigrations.path, "supabase/migrations/");
    assert.match(inMigrations.message, /no migration matches/);
  });

  it("fails when a named file is gone or a pattern captures nothing", () => {
    const [gone] = checkMirrors(mirror(owner, seed), [seedOf(OLD, 250)]);
    assert.equal(gone.path, CAP_FILE);
    assert.match(gone.message, /the file is gone/);
    const bare = { file: CAP_FILE, pattern: /^export const CAP = [\d_]+;/m };
    assert.match(checkMirrors(mirror(bare, seed), [capFile("250"), seedOf(OLD, 250)])[0].message, /no capture group/);
  });

  it("reads a migration place from the newest migration that matches, and its last match there", () => {
    const files = [capFile("300"), seedOf(NEW, 300), seedOf(OLD, 250), migration("20261218000000", "select 1;")];
    assert.deepEqual(checkMirrors(mirror(owner, seed), files), []);
    const twice = migration(NEW, `update t set value = '{"cap": 250}';\nupdate t set value = '{"cap": 300}';`);
    assert.deepEqual(checkMirrors(mirror(owner, seed), [capFile("300"), twice, seedOf(OLD, 250)]), []);
    assert.equal(checkMirrors(mirror(owner, seed), [capFile("250"), twice, seedOf(OLD, 250)])[0].line, 2);
  });

  it("reads a place with a definition from the newest statement that defines it, and nowhere else", () => {
    const body = (cap) =>
      `create or replace function public.save_thing(p integer)\nreturns void language plpgsql as $$\nbegin\n  if p > ${cap} then raise exception 'TOO_MANY; really'; end if;\nend;\n$$;`;
    const inFunction = { migration: /if p > (\d+) then/, definition: sqlFunction("save_thing") };
    assert.deepEqual(checkMirrors(mirror(owner, inFunction), [capFile("300"), migration(NEW, body(300)), migration(OLD, body(250))]), []);
    const [differs] = checkMirrors(mirror(owner, inFunction), [
      capFile("250"),
      migration(NEW, `select 1;\n${body(300)}`),
      migration(OLD, body(250)),
    ]);
    assert.equal(differs.path, `supabase/migrations/${NEW}_x.sql`);
    assert.equal(differs.line, 5);

    // Re-created with the cap read from a setting: the old literal is not what runs any more.
    const moved = migration(NEW, "create or replace function public.save_thing(p integer)\nreturns void language sql as $$ select 1 $$;");
    const [stale] = checkMirrors(mirror(owner, inFunction), [capFile("250"), moved, migration(OLD, body(250))]);
    assert.equal(stale.path, `supabase/migrations/${NEW}_x.sql`);
    assert.match(stale.message, /newest statement matching .*save_thing.* holds nothing matching/);

    // The same literal in the next statement belongs to another function.
    const neighbour = migration(NEW, `${moved.text}\n${body(250).replace("save_thing", "other_thing")}`);
    assert.match(checkMirrors(mirror(owner, inFunction), [capFile("250"), neighbour])[0].message, /holds nothing matching/);

    const [undefinedYet] = checkMirrors(mirror(owner, inFunction), [capFile("250"), migration(OLD, "select 1;")]);
    assert.equal(undefinedYet.path, "supabase/migrations/");
    assert.match(undefinedYet.message, /no migration matches .*save_thing/);
  });

  it("reads a table's check through sqlTable", () => {
    const table = migration(
      OLD,
      "create table public.things (\n  id integer primary key,\n  n integer not null check (n between 1 and 250)\n);\ncreate table public.others (n integer check (n between 1 and 9));",
    );
    const inTable = { migration: /check \(n between 1 and (\d+)\)/, definition: sqlTable("things") };
    assert.deepEqual(checkMirrors(mirror(owner, inTable), [capFile("250"), table]), []);
    assert.equal(checkMirrors(mirror(owner, inTable), [capFile("251"), table])[0].line, 3);
  });

  it("hands a normalize the files the check holds, and loads the ones it says it reads", () => {
    const follow = Object.assign((capture, read) => /export const BASE = (\d+);/.exec(read("packages/core/src/base.ts"))?.[1] ?? capture, {
      reads: ["packages/core/src/base.ts"],
    });
    const named = { file: CAP_FILE, pattern: /^export const CAP = (\w+);/m, normalize: follow };
    const files = [capFile("BASE"), { path: "packages/core/src/base.ts", text: "export const BASE = 250;\n" }, seedOf(OLD, 250)];
    assert.deepEqual(checkMirrors(mirror(named, seed), files), []);
    assert.match(checkMirrors(mirror(named, seed), [capFile("BASE"), seedOf(OLD, 250)])[0].message, /250 here, BASE at/);
    assert.deepEqual(mirrorFiles(mirror(named, seed)), [CAP_FILE, "packages/core/src/base.ts"]);
  });

  it("leaves a migration's comments out", () => {
    const commented = migration(NEW, `-- was '{"cap": 400}' once\nselect 1;`);
    assert.deepEqual(checkMirrors(mirror(owner, seed), [capFile("250"), commented, seedOf(OLD, 250)]), []);
  });

  it("leaves comments inside a function body out, so the value that runs is the one read", () => {
    // The body remembers the old cap in a comment above the line that now holds 400.
    const body =
      "create or replace function public.save_thing(p integer)\nreturns void language plpgsql as $$\nbegin\n  -- was: if p > 250 then\n  /* and before that: if p > 250 then */\n  if p > 400 then raise exception 'TOO_MANY -- really'; end if;\nend;\n$$;";
    const inFunction = { migration: /if p > (\d+) then/, definition: sqlFunction("save_thing") };
    const [finding] = checkMirrors(mirror(owner, inFunction), [capFile("250"), migration(NEW, body)]);
    assert.match(finding.message, /^cap \(the cap\): 400 here, 250 at/);
    assert.equal(finding.line, 6);
    // The same through a plain migration place, which reads the last match in the file.
    const plain = { migration: /if p > (\d+) then/ };
    const trailing = `${body}\n-- if p > 250 then`;
    assert.match(checkMirrors(mirror(owner, plain), [capFile("250"), migration(NEW, trailing)])[0].message, /400 here, 250 at/);
  });

  it("keeps a string literal that looks like a comment, and the length of what it blanks", () => {
    const sql = "select '-- not a comment', 'it''s' -- a comment\n/* gone */ from t;";
    const blanked = blankSqlComments(sql);
    assert.equal(blanked.length, sql.length);
    assert.equal(blanked, "select '-- not a comment', 'it''s'             \n           from t;");
  });

  it("finds a definition however its keywords are cased or spaced", () => {
    const shouting = migration(
      NEW,
      "CREATE OR REPLACE FUNCTION public.save_thing\n  (p integer)\nRETURNS void LANGUAGE plpgsql AS $$\nbegin\n  if p > 400 then raise exception 'TOO_MANY'; end if;\nend;\n$$;",
    );
    const quiet = migration(
      OLD,
      "create or replace function public.save_thing(p integer)\nreturns void language plpgsql as $$\nbegin\n  if p > 250 then raise exception 'TOO_MANY'; end if;\nend;\n$$;",
    );
    const inFunction = { migration: /if p > (\d+) then/, definition: sqlFunction("save_thing") };
    const [finding] = checkMirrors(mirror(owner, inFunction), [capFile("250"), shouting, quiet]);
    assert.equal(finding.path, `supabase/migrations/${NEW}_x.sql`);
    assert.match(finding.message, /400 here, 250 at/);
    const table = migration(NEW, "CREATE TABLE IF NOT EXISTS public.things(\n  n integer check (n between 1 and 400)\n);");
    const inTable = { migration: /check \(n between 1 and (\d+)\)/, definition: sqlTable("things") };
    assert.match(checkMirrors(mirror(owner, inTable), [capFile("250"), table])[0].message, /400 here, 250 at/);
    // A longer name that only starts the same is another function.
    assert.equal(sqlFunction("save_thing").test("create function public.save_thing_v2(p integer)"), false);
  });

  it("compares through a place's own normalize", () => {
    const hex = { file: "apps/web/src/theme.ts", pattern: /gold: "(#[0-9A-Fa-f]{6})"/, normalize: (value) => value.toLowerCase() };
    const token = { file: "apps/web/src/app/globals.css", pattern: /--gold: (#[0-9a-f]{6});/ };
    const files = [
      { path: token.file, text: ":root { --gold: #c9a227; }" },
      { path: hex.file, text: 'export const palette = { gold: "#C9A227" };' },
    ];
    assert.deepEqual(checkMirrors(mirror(token, hex), files), []);
    assert.equal(normalizeCapture(" 100_000 "), "100000");
    assert.equal(normalizeCapture("v1_cards"), "v1_cards");
  });

  it("reads a Go duration as one number, and leaves any other text to differ", () => {
    assert.equal(goDurationSeconds("6 * time.Hour"), "21600");
    assert.equal(goDurationSeconds(" 90 * time.Minute "), "5400");
    assert.equal(goDurationSeconds("time.Second"), "1");
    assert.equal(goDurationSeconds("6 * hours"), "6 * hours");
  });

  it("reads a sum of named constants from the files it reads, and leaves a name it can't find to differ", () => {
    const files = new Map([
      ["a.ts", "export const POOL = 120;\n"],
      ["b.ts", "export const DECK_SIZE: number = 1_00;\n"],
    ]);
    const read = (path) => files.get(path) ?? "";
    const sum = constantSum(["a.ts", "b.ts"]);
    assert.deepEqual(sum.reads, ["a.ts", "b.ts"]);
    assert.equal(sum("POOL + DECK_SIZE", read), "220");
    assert.equal(sum("POOL + 5", read), "125");
    assert.equal(sum("POOL + MISSING", read), "POOL + MISSING");
    assert.equal(sum("POOL * 2", read), "POOL * 2");
  });

  it("reads a list however it is written, resolves spreads from the files it reads, and leaves an unknown one to differ", () => {
    const files = new Map([["a.ts", "const TYPES: readonly Kind[] = [\n  'creature',\n  'land',\n];\n"]]);
    const read = (path) => files.get(path) ?? "";
    assert.equal(listOf()('["W", "U", "B"]', read), "W,U,B");
    assert.equal(listOf()("array['legendary', 'creature']", read), "legendary,creature");
    assert.equal(listOf()('{"W", "U"}', read), "W,U");
    assert.equal(listOf()("legendary|creature|land", read), "legendary,creature,land");
    assert.equal(listOf({ sorted: true })('["W", "U", "B"]', read), "B,U,W");
    assert.deepEqual(listOf().reads, []);
    const spread = listOf({ sorted: true, spreadsFrom: ["a.ts"] });
    assert.deepEqual(spread.reads, ["a.ts"]);
    assert.equal(spread("['legendary', ...TYPES]", read), "creature,land,legendary");
    assert.equal(spread("['legendary', ...MISSING]", read), "['legendary', ...MISSING]");
  });

  it("reads a colour as #rrggbb from a hex in any case or length, or from rgb channels, and leaves anything else to differ", () => {
    assert.equal(hexColour("#F4E8D7"), "#f4e8d7");
    assert.equal(hexColour(" #FfF "), "#ffffff");
    assert.equal(hexColour("119, 84, 34"), "#775422");
    assert.equal(hexColour("0,0,0"), "#000000");
    assert.equal(hexColour("256, 0, 0"), "256, 0, 0");
    assert.equal(hexColour("#f4e8d780"), "#f4e8d780");
    assert.equal(hexColour("oklch(0.9 0.02 80)"), "oklch(0.9 0.02 80)");
    const token = { file: "apps/web/src/app/globals.css", pattern: /--rim: (#[0-9a-f]+);/, normalize: hexColour };
    const rgba = { file: "apps/web/src/plate.tsx", pattern: /rim: "rgba\((\d+, \d+, \d+), [\d.]+\)"/, normalize: hexColour };
    const plate = (channels) => ({ path: rgba.file, text: `const C = { rim: "rgba(${channels}, 0.25)" };` });
    const css = { path: token.file, text: ":root { --rim: #775422; }" };
    assert.deepEqual(checkMirrors(mirror(token, rgba), [css, plate("119, 84, 34")]), []);
    assert.match(checkMirrors(mirror(token, rgba), [css, plate("119, 84, 35")])[0].message, /#775423 here, #775422 at/);
  });

  it("holds well-formed rows: an id, what the value is, and at least two places with one pattern each", () => {
    assert.equal(new Set(MIRRORS.map((row) => row.id)).size, MIRRORS.length);
    for (const row of MIRRORS) {
      assert.ok(row.id && row.what, `a mirror row needs an id and a what: ${JSON.stringify(row)}`);
      assert.ok(row.places.length >= 2, `${row.id} needs at least two places`);
      for (const place of row.places) {
        assert.ok(
          place.file ? place.pattern instanceof RegExp && !place.migration : place.migration instanceof RegExp,
          `${row.id}: a place is { file, pattern } or { migration }`,
        );
      }
    }
    assert.ok(mirrorFiles(MIRRORS).includes("packages/core/src/contract/schemas.ts"));
  });
});
