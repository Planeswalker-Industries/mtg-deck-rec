#!/usr/bin/env node
// Repo rules checker (T148): the CLAUDE.md bans ESLint can't see (worker, core, Go, SQL, scripts, tests) and the
// rules for new migrations. Node built-ins only, so it runs before `yarn install` has anything to offer and in CI's
// Lint step through the root `lint` script. Prints one line per finding and exits 1 when there is any.
//
// It also holds the mirror check (T153): a value that must be written in more than one place (Go beside TypeScript,
// SQL beside zod, hex beside CSS) is a row in `MIRRORS`, and the copies are compared here.
//
// The pure parts (`findBannedStrings`, `checkMigrations`, `checkMirrors`, `blankSql`) are exported for
// scripts/check-rules.test.mjs.

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// The newest migration when these checks were written (2026-12-16): only files after it are checked, so history is
// left alone (owner decision). Earlier files still feed the record of which tables, signatures and SETs exist.
export const MIGRATION_CHECK_AFTER = "20261216000200";

const MIGRATIONS_DIR = "supabase/migrations/";

// Files that spell the bans out in order to enforce or test them.
const RULE_DEFINITION_FILES = new Set([
  "scripts/check-rules.mjs",
  "scripts/check-rules.test.mjs",
  "apps/web/eslint.config.mjs",
  "apps/web/eslint.rules.test.mjs",
]);

// Source files of the workspaces and services, where third-party access and ranking inputs live.
const SOURCE_EXTENSIONS = /\.(ts|tsx|mjs|go|sql)$/;
const SOURCE_DIRS = /^(apps|packages|services)\//;
const isSource = (path) => SOURCE_DIRS.test(path) && SOURCE_EXTENSIONS.test(path);

// Tests and scripts, which must never call account deletion.
const TEST_OR_SCRIPT_EXTENSIONS = /\.(ts|tsx|js|mjs|cjs|go|sql|sh)$/;
const TEST_OR_SCRIPT_PATHS = [/(^|\/)[^/]+\.test\.[^/]+$/, /(^|\/)e2e\//, /(^|\/)scripts\//, /^supabase\/tests\//];
const isTestOrScript = (path) => TEST_OR_SCRIPT_EXTENSIONS.test(path) && TEST_OR_SCRIPT_PATHS.some((pattern) => pattern.test(path));

// The only source files that touch the token tables: the sync that fills the catalog, and the collection's own import,
// page and export. Tests may too.
const TOKEN_TABLE_FILES = new Set([
  "apps/worker/src/jobs/sync-printings.ts",
  "apps/web/src/lib/server/collections.ts",
  "apps/web/src/lib/server/account-collection.ts",
  "apps/web/src/lib/server/database.types.ts",
]);
const isTest = (path) => /\.test\.[^/]+$/.test(path) || /(^|\/)e2e\//.test(path);

// Lines that are only a comment (//, /* or a block's * line, SQL --, a shell #): comments explain the bans and stay quiet.
const COMMENT_LINE = /^\s*(\/\/|\/\*|\*|--)/;
const SHELL_COMMENT_LINE = /^\s*#/;
const isShell = (path) => path.endsWith(".sh");

// Sites this project never requests: they block apps, block our servers or disallow the path in robots.txt. The one file
// that may name them sends the player there with their own list.
const NEVER_FETCHED = /https?:\/\/[^"'`\s]*(moxfield\.com|mtggoldfish\.com|tappedout\.net|deckstats\.net|aetherhub\.com|\/deckpreview\b)/;
const OUTBOUND_LINK_FILES = new Set(["packages/core/src/parse/export-targets.ts"]);

const CORE_NETWORK_CLIENT = "packages/core/src/search/client.ts";
const isCore = (path) => path.startsWith("packages/core/src/") && !isTest(path);
const WORKER_DB = "apps/worker/src/lib/db.ts";

/** Banned strings: `applies` picks the files, `pattern` the text, `message` says what to do instead. */
export const BANNED_STRINGS = [
  {
    id: "spellbook-backend",
    applies: isSource,
    pattern: /https?:\/\/backend\.commanderspellbook\.com/,
    message: "Commander Spellbook's backend disallows bots: read only the daily export on json.commanderspellbook.com",
  },
  {
    id: "edhrec-rank",
    applies: isSource,
    pattern: /\bedhrec_rank\b|\bedhrecRank\b/,
    message: "Scryfall edhrec_rank is not used anywhere: rank from the corpus play rate and Tagger tags",
  },
  {
    id: "account-deletion-in-test",
    applies: isTestOrScript,
    pattern: /\bdelete_my_account\b|\bdeleteMyAccount\b/,
    message: "Never test account deletion, locally or hosted: leave delete_my_account out of tests and scripts",
  },
  {
    id: "token-tables",
    applies: (path) => isSource(path) && !TOKEN_TABLE_FILES.has(path) && !isTest(path),
    pattern: /\btoken_printings\b|\bcollection_tokens\b/,
    message:
      "Tokens are for the collection only: decks, search and recommendations must not read them. Go through my_collection_tokens in apps/web/src/lib/server/account-collection.ts",
  },
  {
    id: "never-fetched-site",
    applies: (path) => isSource(path) && !isTest(path) && !OUTBOUND_LINK_FILES.has(path),
    pattern: NEVER_FETCHED,
    message:
      "The app never requests this site (Moxfield, MTGGoldfish, TappedOut, Deckstats, AetherHub, EDHREC /deckpreview/): show the paste-text fallback. Sites that may be fetched are DECK_SITES in packages/core/src/parse/deck-links.ts",
  },
  {
    id: "core-network",
    applies: (path) => isCore(path) && path !== CORE_NETWORK_CLIENT,
    pattern: /(^|[^.\w]|globalThis\.)fetch\(|from ['"](undici|axios|got|node:https?)['"]/,
    message: `packages/core is pure logic: its one network client is ${CORE_NETWORK_CLIENT}. Fetch in the app or the worker and pass the data in`,
  },
  {
    id: "core-database",
    applies: isCore,
    pattern: /from ['"](postgres|pg|@supabase\/[\w-]+)['"]/,
    message: "packages/core has no database access: read in the app or the worker and pass the rows in",
  },
  {
    id: "worker-reserve",
    applies: (path) => path.startsWith("apps/worker/src/") && path !== WORKER_DB,
    pattern: /\.reserve\(/,
    message: `Reserve a connection through reserve() in ${WORKER_DB}: it raises the statement timeout, which hosted sets to 2 minutes`,
  },
];

/** Findings of the banned-string rules in one file: `{ path, line, rule, message }`. */
export function findBannedStrings(path, text) {
  if (RULE_DEFINITION_FILES.has(path)) return [];
  const rules = BANNED_STRINGS.filter((rule) => rule.applies(path));
  if (rules.length === 0) return [];
  const findings = [];
  text.split(/\r?\n/).forEach((line, index) => {
    if (COMMENT_LINE.test(line) || (isShell(path) && SHELL_COMMENT_LINE.test(line))) return;
    for (const rule of rules) {
      if (rule.pattern.test(line)) findings.push({ path, line: index + 1, rule: rule.id, message: rule.message });
    }
  });
  return findings;
}

// --- Migrations -------------------------------------------------------------------------------------------------

/**
 * The SQL with comments, string literals, quoted identifiers' quotes and dollar-quoted bodies replaced by spaces,
 * newlines kept, so statements split on `;` and offsets still give line numbers. A function's SET clauses sit outside
 * its body and survive; what a body runs (dynamic SQL, temp tables) does not. With `keepLiterals`, only comments go.
 */
export function blankSql(sql, { keepLiterals = false } = {}) {
  const out = sql.split("");
  const blank = (from, to) => {
    for (let index = from; index < to; index++) if (out[index] !== "\n") out[index] = " ";
  };
  let index = 0;
  while (index < sql.length) {
    const rest = sql.slice(index, index + 2);
    if (rest === "--") {
      const end = sql.indexOf("\n", index);
      const stop = end === -1 ? sql.length : end;
      blank(index, stop);
      index = stop;
    } else if (rest === "/*") {
      const end = sql.indexOf("*/", index + 2);
      const stop = end === -1 ? sql.length : end + 2;
      blank(index, stop);
      index = stop;
    } else if (sql[index] === "'") {
      let stop = index + 1;
      while (stop < sql.length) {
        if (sql[stop] === "'" && sql[stop + 1] === "'") stop += 2;
        else if (sql[stop] === "'") break;
        else stop++;
      }
      if (!keepLiterals) blank(index, stop + 1);
      index = stop + 1;
    } else if (sql[index] === '"' && !keepLiterals) {
      // Quoted identifiers keep their name: only the quotes go.
      out[index] = " ";
      const end = sql.indexOf('"', index + 1);
      const stop = end === -1 ? sql.length : end;
      if (end !== -1) out[end] = " ";
      index = stop + 1;
    } else if (sql[index] === "$") {
      const tag = /^\$([A-Za-z_][A-Za-z0-9_]*)?\$/.exec(sql.slice(index));
      if (!tag) {
        index++;
        continue;
      }
      const end = sql.indexOf(tag[0], index + tag[0].length);
      const stop = end === -1 ? sql.length : end + tag[0].length;
      if (!keepLiterals) blank(index, stop);
      index = stop;
    } else {
      index++;
    }
  }
  return out.join("");
}

const squash = (text) => text.trim().replace(/\s+/g, " ").toLowerCase();

/**
 * The statements of a migration, lower-cased with whitespace collapsed: `text` without literals or bodies, `literal`
 * the same statement with them kept (comments gone), and the line it starts on.
 */
function statements(sql) {
  const blanked = blankSql(sql);
  const kept = blankSql(sql, { keepLiterals: true });
  const result = [];
  let offset = 0;
  for (const raw of blanked.split(";")) {
    const lead = raw.length - raw.trimStart().length;
    const text = squash(raw);
    if (text) {
      result.push({ text, literal: squash(kept.slice(offset, offset + raw.length)), line: lineAt(blanked, offset + lead) });
    }
    offset += raw.length + 1;
  }
  return result;
}

function lineAt(text, offset) {
  let line = 1;
  for (let index = 0; index < offset; index++) if (text[index] === "\n") line++;
  return line;
}

// Type names that take more than one word, so a leading word is not a parameter name.
const MULTI_WORD_TYPE_STARTS = new Set(["double", "character", "char", "bit", "time", "timestamp", "interval", "national"]);
const ARG_MODES = new Set(["in", "out", "inout", "variadic"]);
const TYPE_ALIASES = {
  int: "integer",
  int4: "integer",
  int2: "smallint",
  int8: "bigint",
  float4: "real",
  float8: "double precision",
  bool: "boolean",
  varchar: "character varying",
  timestamptz: "timestamp with time zone",
};

/** Split on commas outside parentheses and brackets (`numeric(10,2)`, `default array[1,2]` stay whole). */
function splitTopLevel(text) {
  const parts = [];
  let depth = 0;
  let start = 0;
  for (let index = 0; index < text.length; index++) {
    if (text[index] === "(" || text[index] === "[") depth++;
    else if (text[index] === ")" || text[index] === "]") depth--;
    else if (text[index] === "," && depth === 0) {
      parts.push(text.slice(start, index));
      start = index + 1;
    }
  }
  parts.push(text.slice(start));
  return parts.map((part) => part.trim()).filter(Boolean);
}

/** A function's identity: its input argument types, names, defaults and OUT arguments dropped. */
export function normalizeArgs(args) {
  return splitTopLevel(args)
    .map((arg) => {
      let tokens = arg
        .split(/\s+(?:default\b|=)/)[0]
        .trim()
        .split(/\s+/);
      if (ARG_MODES.has(tokens[0])) {
        if (tokens[0] === "out") return null;
        tokens = tokens.slice(1);
      }
      if (tokens.length >= 2 && !MULTI_WORD_TYPE_STARTS.has(tokens[0])) tokens = tokens.slice(1);
      const type = tokens.join(" ").replace(/^public\./, "");
      const base = type.replace(/(\[\])+$/, "");
      return (TYPE_ALIASES[base] ?? base) + type.slice(base.length);
    })
    .filter((type) => type !== null)
    .join(",");
}

/** The text inside the parentheses that open at `open`, or null when they don't close. */
function parenthesised(text, open) {
  let depth = 0;
  for (let index = open; index < text.length; index++) {
    if (text[index] === "(") depth++;
    else if (text[index] === ")" && --depth === 0) return text.slice(open + 1, index);
  }
  return null;
}

// Blanking turns a quoted identifier's quotes into spaces (`public."foo"` reads `public. foo `), so spaces may sit
// beside the dot.
const QUALIFIED_NAME = String.raw`(?:(\w+) ?\. ?)?(\w+)`;
// Procedures start with execute for everyone, as functions do.
const CREATE_FUNCTION = new RegExp(String.raw`^create (or replace )?(?:function|procedure) ${QUALIFIED_NAME} ?\(`);
const ALTER_FUNCTION = new RegExp(String.raw`^alter (?:function|procedure) ${QUALIFIED_NAME}\b`);
const DROP_FUNCTION = new RegExp(String.raw`^drop (?:function|procedure) (?:if exists )?(.*)$`);
// Views take grants as tables do; a replace keeps the ACL.
const CREATE_TABLE = new RegExp(
  String.raw`^create (or replace )?(?:(?:unlogged |temp |temporary )?table|view) (?:if not exists )?${QUALIFIED_NAME}\b`,
);
const DROP_TABLE = new RegExp(String.raw`^drop (?:table|view) (?:if exists )?(.*)$`);
const TEMPORARY = /^create (?:or replace )?(temp|temporary) /;
// Trigger functions can't be called on their own (Postgres refuses outside a trigger), so their ACL doesn't matter.
const RETURNS_TRIGGER = /\breturns (event_)?trigger\b/;
const SETS_NESTLOOP = /\bset enable_nestloop\b/;
const RESETS_NESTLOOP = /\breset enable_nestloop\b|\breset all\b/;
const GRANT_OR_REVOKE = /^(grant|revoke) .* on (.*)$/;
// A `do` block that grants in a loop of `execute format(...)`: its literals name the objects.
const MATERIALIZED_VIEW = /^create materialized view\b/;
/** A fitted row, matched in a statement whose literals are kept. */
const FITTED_ROW =
  /^(with\b.*\b)?(insert into|update)\b.*((\(|\bselect)\s*'learned_ranker\w*'\s*,|\bkey ?(=|in|like) ?\(?\s*'learned_ranker)/;
const DO_BLOCK = /^do\b/;
const GRANTS_DYNAMICALLY = /\b(grant|revoke)\b/;

const isPublic = (schema) => schema === undefined || schema === "public";

/**
 * Findings of the migration rules for every file after `after` (a version prefix). `files` is every migration as
 * `{ path, text }`, in any order; earlier ones are read for what already exists.
 *
 * - A new public table, or a new public function signature (first creation, or after a drop), is named by a `grant`
 *   or `revoke` in the same file, or in a `do` block that grants in a loop: a replace with the same signature keeps
 *   its ACL, a new one starts with Postgres' defaults (execute for everyone). Trigger functions are exempt.
 * - No materialized view, and no fitted ranker row written.
 * - A function whose name set `enable_nestloop` in an earlier migration sets it again on every later create, in its
 *   own clauses or by an `alter function … set enable_nestloop` in the same file, because a replace resets its
 *   settings. `alter function … reset enable_nestloop` ends that.
 */
export function checkMigrations(files, after = MIGRATION_CHECK_AFTER) {
  const sorted = [...files].sort((a, b) => fileName(a.path).localeCompare(fileName(b.path)));
  const tables = new Set();
  const signatures = new Set(); // "name(type,type)"
  const nestloopNames = new Set();
  const findings = [];

  for (const { path, text } of sorted) {
    const checked = fileName(path).split("_")[0] > after;
    const fileStatements = statements(text);
    const grantTargets = fileStatements
      .map(({ text: statement, literal }) =>
        DO_BLOCK.test(statement) && GRANTS_DYNAMICALLY.test(literal) ? literal : GRANT_OR_REVOKE.exec(statement)?.[2],
      )
      .filter((target) => target !== undefined);
    const nestloopAltered = new Map(); // name → line of the last `alter … set enable_nestloop`
    const newObjects = []; // { name, kind, line }
    const nestloopCreates = []; // { name, line }

    for (const { text: statement, line } of fileStatements) {
      const create = CREATE_FUNCTION.exec(statement);
      if (create) {
        const [, , schema, name] = create;
        const args = parenthesised(statement, statement.indexOf("(", create[0].length - 1));
        if (!isPublic(schema) || args === null) continue;
        const signature = `${name}(${normalizeArgs(args)})`;
        if (!signatures.has(signature) && !RETURNS_TRIGGER.test(statement)) newObjects.push({ name, kind: "function", line });
        signatures.add(signature);
        if (SETS_NESTLOOP.test(statement)) nestloopNames.add(name);
        else if (nestloopNames.has(name)) nestloopCreates.push({ name, line });
        continue;
      }
      const alter = ALTER_FUNCTION.exec(statement);
      if (alter) {
        const [, schema, name] = alter;
        if (!isPublic(schema)) continue;
        if (SETS_NESTLOOP.test(statement)) {
          nestloopNames.add(name);
          nestloopAltered.set(name, line);
        } else if (RESETS_NESTLOOP.test(statement)) nestloopNames.delete(name);
        continue;
      }
      const dropFunction = DROP_FUNCTION.exec(statement);
      if (dropFunction) {
        for (const target of splitTopLevel(dropFunction[1].replace(/ (cascade|restrict)$/, ""))) {
          const match = new RegExp(`^${QUALIFIED_NAME} ?(\\(.*\\))?$`).exec(target);
          if (!match || !isPublic(match[1])) continue;
          const [, , name, args] = match;
          if (args === undefined) {
            for (const signature of [...signatures]) if (signature.startsWith(`${name}(`)) signatures.delete(signature);
          } else signatures.delete(`${name}(${normalizeArgs(args.slice(1, -1))})`);
          // The last signature gone takes its settings with it: a later create starts clean.
          if (![...signatures].some((signature) => signature.startsWith(`${name}(`))) nestloopNames.delete(name);
        }
        continue;
      }
      const createTable = CREATE_TABLE.exec(statement);
      if (createTable) {
        const [, , schema, name] = createTable;
        if (!isPublic(schema) || TEMPORARY.test(statement)) continue;
        if (!tables.has(name)) newObjects.push({ name, kind: "table", line });
        tables.add(name);
        continue;
      }
      const dropTable = DROP_TABLE.exec(statement);
      if (dropTable) {
        for (const target of splitTopLevel(dropTable[1].replace(/ (cascade|restrict)$/, ""))) {
          const match = new RegExp(`^${QUALIFIED_NAME}$`).exec(target);
          if (match && isPublic(match[1])) tables.delete(match[2]);
        }
      }
    }

    if (!checked) continue;
    for (const { text: statement, literal, line } of fileStatements) {
      if (MATERIALIZED_VIEW.test(statement))
        findings.push({
          path,
          line,
          rule: "migration-materialized-view",
          message: "no materialized views: a refresh rewrites every row. Use a table whose job writes only the rows that changed",
        });
      if (FITTED_ROW.test(literal))
        findings.push({
          path,
          line,
          rule: "migration-fitted-row",
          message:
            "a fitted row (learned_ranker…) never goes in a migration: hosted's row is the live value, written by the eval's SQL file",
        });
    }
    for (const { name, kind, line } of newObjects) {
      const named = new RegExp(`(^|[^\\w.])(public\\.)?${name}\\b`);
      const bulk = kind === "table" ? "all tables in schema public" : "all functions in schema public";
      if (grantTargets.some((target) => named.test(target) || target.includes(bulk))) continue;
      findings.push({
        path,
        line,
        rule: "migration-grant",
        message: `new ${kind} public.${name} has no grant or revoke in this file: grant the API roles explicitly (select for anon/authenticated on public data, execute only where needed)`,
      });
    }
    for (const { name, line } of nestloopCreates) {
      // An alter before the create is undone by it; only one after it counts.
      if ((nestloopAltered.get(name) ?? 0) > line) continue;
      findings.push({
        path,
        line,
        rule: "migration-nestloop",
        message: `public.${name} set enable_nestloop in an earlier migration and create or replace resets it: repeat the SET here (or \`alter function … reset enable_nestloop\` to drop it)`,
      });
    }
  }
  return findings;
}

const fileName = (path) => path.slice(path.lastIndexOf("/") + 1);

// --- Mirrors ----------------------------------------------------------------------------------------------------

const SECONDS_PER_MINUTE = 60;
const MINUTES_PER_HOUR = 60;
/** Seconds in each Go `time` unit a mirrored duration is written in. */
const GO_UNIT_SECONDS = { Hour: MINUTES_PER_HOUR * SECONDS_PER_MINUTE, Minute: SECONDS_PER_MINUTE, Second: 1 };

/** A Go duration (`8 * time.Hour`, `time.Second`) as whole seconds in text; anything else as it is, so it differs. */
export function goDurationSeconds(capture) {
  const match = /^(?:([\d_]+) \* )?time\.(Hour|Minute|Second)$/.exec(capture.trim());
  if (!match) return capture.trim();
  return String(Number((match[1] ?? "1").replaceAll("_", "")) * GO_UNIT_SECONDS[match[2]]);
}

/** A product of whole numbers (`8 * 60 * 60`) as its value in text; anything else as it is, so it differs. */
export function productOf(capture) {
  const factors = capture.split("*").map((factor) => factor.trim().replaceAll("_", ""));
  return factors.every((factor) => /^\d+$/.test(factor))
    ? String(factors.reduce((total, factor) => total * Number(factor), 1))
    : capture.trim();
}

/**
 * A normalize for a constant written as a sum of others (`SWAP_POOL_SIZE + COMMANDER_DECK_SIZE`): its value in text,
 * each name read from `export const NAME = <number>;` in `files` (its `reads`, through the check's `read`). Anything
 * it can't resolve stays as it is, so it differs.
 */
export function constantSum(files) {
  const normalize = (capture, read) => {
    const texts = files.map(read);
    const terms = capture.split("+").map((term) => {
      const name = term.trim();
      if (/^\d[\d_]*$/.test(name)) return Number(normalizeCapture(name));
      if (!/^[A-Z][A-Z0-9_]*$/.test(name)) return Number.NaN;
      const pattern = new RegExp(`^export const ${name}(?:: \\w+)? = ([\\d_]+);`, "m");
      const value = texts.map((text) => pattern.exec(text)?.[1]).find((found) => found !== undefined);
      return value === undefined ? Number.NaN : Number(normalizeCapture(value));
    });
    return terms.every(Number.isFinite) ? String(terms.reduce((total, term) => total + term, 0)) : capture.trim();
  };
  return Object.assign(normalize, { reads: files });
}

const HEX_SHORT = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/;
const HEX_LONG = /^#[0-9a-f]{6}$/;
const CHANNEL_TRIPLE = /^(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})$/;
const CHANNEL_MAX = 255;
const HEX_RADIX = 16;
const HEX_PAIR = 2;

/**
 * An opaque colour as lowercase `#rrggbb`, however it is written: `#RGB`, `#rrggbb`, or the three decimal channels of
 * an `rgb()` or `rgba()` (`119, 84, 34`), which a pattern captures without the alpha, so a copy at some opacity compares
 * by its colour. Anything else (a named colour, `#rrggbbaa`, a channel over 255) stays as it is, so it differs.
 */
export function hexColour(capture) {
  const text = capture.trim().toLowerCase();
  const short = HEX_SHORT.exec(text);
  if (short)
    return `#${short
      .slice(1)
      .map((digit) => digit + digit)
      .join("")}`;
  if (HEX_LONG.test(text)) return text;
  const channels = CHANNEL_TRIPLE.exec(text)?.slice(1).map(Number);
  if (!channels || channels.some((channel) => channel > CHANNEL_MAX)) return capture.trim();
  return `#${channels.map((channel) => channel.toString(HEX_RADIX).padStart(HEX_PAIR, "0")).join("")}`;
}

const LIST_ITEM = /"([^"]*)"|'([^']*)'|\.\.\.([A-Za-z_]\w*)/g;

/**
 * A normalize for a list, however a language writes it: quoted strings (`["W", "U"]`, `array['a', 'b']`) or, with no
 * quotes at all, a regex alternation (`a|b`). Its items joined by commas, in order, or `sorted` where only membership
 * counts. A `...NAME` spread takes the items of `const NAME … = [ … ];` in `spreadsFrom` (its `reads`, through the
 * check's `read`). A spread it can't resolve leaves the text as it is, so it differs.
 */
export function listOf({ sorted = false, spreadsFrom = [] } = {}) {
  const normalize = (capture, read) => {
    const texts = spreadsFrom.map(read);
    const itemsOf = (text, seen) => {
      const items = [];
      for (const [, double, single, spread] of text.matchAll(LIST_ITEM)) {
        if (spread === undefined) {
          items.push(double ?? single);
          continue;
        }
        const declared = new RegExp(`^(?:export )?const ${spread}\\b[^=]*=\\s*\\[([^\\]]*)\\]`, "m");
        const body = seen.has(spread) ? undefined : texts.map((source) => declared.exec(source)?.[1]).find((found) => found !== undefined);
        const resolved = body === undefined ? undefined : itemsOf(body, new Set([...seen, spread]));
        if (resolved === undefined) return undefined;
        items.push(...resolved);
      }
      return items;
    };
    const quoted = capture.match(LIST_ITEM) !== null;
    const items = quoted ? itemsOf(capture, new Set()) : capture.split("|").map((item) => item.trim());
    if (items === undefined) return capture.trim();
    return (sorted ? [...items].sort() : items).join(",");
  };
  return Object.assign(normalize, { reads: spreadsFrom });
}

const GLOBALS_CSS = "apps/web/src/app/globals.css";
const SHARE_PLATE = "apps/web/src/lib/server/share-plate.tsx";
/** A quoted hex value, for `colourEntry`. */
const HEX_VALUE = String.raw`"(#[0-9A-Fa-f]+)"`;
/** A quoted `rgba(r, g, b, a)`, for `colourEntry`: the channels are compared, the alpha is the copy's own. */
const RGBA_CHANNELS = String.raw`"rgba\((\d+, \d+, \d+), [\d.]+\)"`;

/**
 * One entry of a `const NAME = { … }` object of colours, matched inside that object only (a lookbehind, so a finding
 * names the entry's line). `value` is the entry's value with one capture: a quoted hex unless given.
 */
const colourEntry = (file, object, key, value = HEX_VALUE) => ({
  file,
  pattern: new RegExp(String.raw`(?<=^const ${object}\b[^=]*= \{[^}]*?^\s*)${key}: ${value}`, "m"),
  normalize: hexColour,
});
/** A mirror row for a colour token: its hex in globals.css decides it, and `copies` write it out. */
const colourRow = (token, what, copies) => ({
  id: `colour-${token}`,
  what: `--${token}, ${what}`,
  places: [{ file: GLOBALS_CSS, pattern: new RegExp(String.raw`^\s*--${token}: (#[0-9A-Fa-f]+);`, "m"), normalize: hexColour }, ...copies],
});

/**
 * Mirrors: one value written in more than one place because the places can't import each other. A row names the value
 * (`id`, and `what` it is in plain words) and its `places`, the first of which decides it (the owner). A place is:
 *
 * - `{ file, pattern }`: the first match of `pattern` in that file;
 * - `{ migration: pattern, definition }`: for a value inside a function or a table. `definition` (`sqlFunction(name)`,
 *   `sqlTable(name)`) finds the newest migration that defines it, and `pattern` must match inside that one statement:
 *   a function re-created with the value written another way, or without it, is a finding, never a read of the old one;
 * - `{ migration: pattern }`: for a seed, which no statement owns. The last match in the newest migration the pattern
 *   matches at all. A later migration that writes the value in another shape is invisible to it: widen the pattern
 *   when one does.
 *
 * SQL comments are left out of both, inside function bodies too. Every pattern has exactly one capture group, the value. Captures are compared as
 * text after `normalizeCapture` (so `60_000` equals `60000`); a place whose copy is spelled differently (a quoted list,
 * a duration, a hex colour's case) gives its own `normalize(capture, read)`. `read(path)` is the text of a file the
 * check holds, for a normalize that follows a name to its value: list those files as the function's `reads` so the
 * check loads them, and never open a file from a normalize. A pattern that matches nothing is a finding too: a mirror
 * that stops looking is worse than none.
 */
export const MIRRORS = [
  {
    id: "player-steps",
    what: "the steps from a collection to a saved deck that are counted",
    places: [
      { file: "packages/core/src/contract/steps.ts", pattern: /^export const PLAYER_STEPS = \[([^\]]*)\] as const;/m, normalize: listOf() },
      { migration: /\bstep text not null check \(step in \(([^)]*)\)\)/, definition: sqlTable("step_counts"), normalize: listOf() },
    ],
  },
  {
    id: "buy-placements",
    what: "the parts of the site a store link sits on, as its presses are counted",
    places: [
      {
        file: "packages/core/src/shop/tcgplayer.ts",
        pattern: /^export const BUY_PLACEMENTS = \[([^\]]*)\] as const;/m,
        normalize: listOf(),
      },
      {
        migration: /\bplacement text not null check \(placement in \(([^)]*)\)\)/,
        definition: sqlTable("buy_counts"),
        normalize: listOf(),
      },
    ],
  },
  {
    id: "buy-stores",
    what: "the stores a press is counted for",
    places: [
      {
        file: "packages/core/src/contract/schemas.ts",
        pattern: /^export const AFFILIATE_STORES = \[([^\]]*)\] as const/m,
        normalize: listOf(),
      },
      { migration: /\bstore text not null check \(store in \(([^)]*)\)\)/, definition: sqlTable("buy_counts"), normalize: listOf() },
    ],
  },
  {
    id: "deck-cap",
    what: "the most lines a deck can list",
    places: [
      { file: "packages/core/src/contract/schemas.ts", pattern: /^export const MAX_DECK_ENTRIES = ([\d_]+);/m },
      // The seeds of app_config.decks.maxCards (save_deck's cap) and app_config.serving_limits.deckCards (the serving clamp).
      { migration: /"maxCards":\s*(\d+)/ },
      { migration: /"deckCards":\s*(\d+)/ },
      // save_deck's fallback for a missing decks row.
      { migration: /->> 'maxCards'\)::integer, (\d+)\)/, definition: sqlFunction("save_deck") },
    ],
  },
  {
    id: "tours-seen-cap",
    what: "the most tutorials an account's seen list holds",
    places: [
      { file: "packages/core/src/tours/ids.ts", pattern: /^export const MAX_TOURS_SEEN = ([\d_]+);/m },
      { migration: /check \(cardinality\(tours_seen\) <= (\d+)/ },
      { migration: /cardinality\(p_ids\) > (\d+)/, definition: sqlFunction("add_my_tours_seen") },
    ],
  },
  {
    id: "tour-id",
    what: "what a tutorial's id looks like",
    places: [
      { file: "packages/core/src/tours/ids.ts", pattern: /^export const TOUR_ID_PATTERN = \/(.+)\/;/m },
      { migration: /id !~ '([^']+)'/, definition: sqlFunction("add_my_tours_seen") },
    ],
  },
  {
    id: "error-events-kept",
    what: "the events an error ticket keeps, so the most a surge can count",
    places: [
      { file: "apps/web/src/lib/admin/types.ts", pattern: /^export const ADMIN_ERROR_EVENTS_KEPT = (\d+);/m },
      { migration: /default_events_per_ticket constant integer := (\d+);/, definition: sqlFunction("log_error_event") },
      {
        migration: /'eventsPerTicket'\)::integer from public\.app_config c where c\.key = 'error_tickets'\), (\d+)\)/,
        definition: sqlFunction("admin_alerts_collect"),
      },
    ],
  },
  {
    id: "add-pool",
    what: "how many widely played candidates a request scores before grouping cards to add",
    places: [
      { file: "packages/core/src/scoring/rank.ts", pattern: /^export const ADD_POOL_SIZE = ([\d_]+);/m },
      // The seed of app_config.serving_limits.poolCards, the most pool cards a serving read returns.
      { migration: /"poolCards":\s*(\d+)/ },
      // The p_limit defaults of serving_build_pool, serving_build_part and serving_add_pool.
      { migration: /\bp_limit integer default (\d+)/, definition: sqlFunction("serving_build_pool") },
      { migration: /\bp_limit integer default (\d+)/, definition: sqlFunction("serving_build_part") },
      { migration: /\bp_limit integer default (\d+)/, definition: sqlFunction("serving_add_pool") },
    ],
  },
  {
    id: "substitutes-depth",
    what: "the shared swap pool: how many substitutes a card stores per colour identity",
    places: [
      {
        file: "packages/core/src/scoring/rank.ts",
        pattern: /^export const SHARED_SWAP_POOL = ([\w +]+);/m,
        normalize: constantSum(["packages/core/src/scoring/rank.ts", "packages/core/src/formats/commander/validate.ts"]),
      },
      // The seed of app_config.precompute.substitutesDepth (precompute-substitutes.ts falls back to the constant).
      { migration: /"substitutesDepth":\s*(\d+)/ },
    ],
  },
  {
    id: "deck-size",
    what: "the cards in a Commander deck, commanders included",
    places: [
      { file: "packages/core/src/formats/commander/validate.ts", pattern: /^export const COMMANDER_DECK_SIZE = ([\d_]+);/m },
      // The crawl's adapters: a list of any other size is not a Commander deck and is skipped.
      { file: "services/search-api/internal/archidekt/deck.go", pattern: /^const deckSize = (\d+)$/m },
      // home_showcase lists only complete decks among the latest.
      { migration: /\bc_deck_cards constant integer := (\d+);/, definition: sqlFunction("home_showcase") },
    ],
  },
  {
    id: "game-changers-from",
    what: "the lowest bracket offered Game Changers by default",
    places: [
      { file: "packages/core/src/formats/commander/bracket.ts", pattern: /^export const GAME_CHANGERS_FROM_BRACKET: Bracket = (\d+);/m },
      // The SQL test that holds app_config.brackets.gameChangerLimits to it: none allowed below, some from it.
      { file: "supabase/tests/bracket-rules.sql", pattern: /^\\set game_changers_from (\d+)$/m },
    ],
  },
  {
    id: "crawl-hour",
    what: "the hour (UTC) the daily crawl starts",
    places: [
      { file: "packages/core/src/worker/index.ts", pattern: /^\s*crawlHourUtc: (\d+),/m },
      // The seed of app_config.worker.crawlHourUtc: `'crawlHourUtc', 10` (the first seed) or `'{crawlHourUtc}', '8'` (jsonb_set).
      { migration: /'\{?crawlHourUtc\}?',\s*'?(\d+)/ },
      { migration: /->>'crawlHourUtc'\)::integer, (\d+)\)/, definition: sqlFunction("admin_alerts_collect") },
    ],
  },
  {
    id: "crawl-sources",
    what: "the sources the daily crawl runs when app_config.worker names none",
    places: [
      { file: "packages/core/src/worker/index.ts", pattern: /^\s*crawlSources: \[('[^\]]*)\],/m, normalize: listOf() },
      {
        migration: /v_worker->'crawlSources', 'null'\), '\[([^\]]*)\]'/,
        definition: sqlFunction("admin_alerts_collect"),
        normalize: listOf(),
      },
    ],
  },
  {
    id: "switchable-sources",
    what: "the outside sources an admin can switch back on",
    places: [
      {
        file: "packages/core/src/worker/index.ts",
        pattern: /^export const SWITCHABLE_SOURCES = \[([^\]]*)\] as const;/m,
        normalize: listOf(),
      },
      {
        migration: /c_sources constant text\[\] := array\[([^\]]*)\];/,
        definition: sqlFunction("admin_enable_source"),
        normalize: listOf(),
      },
    ],
  },
  {
    id: "late-after",
    what: "how many hours past its time a duty reads as late",
    places: [
      { file: "packages/core/src/worker/index.ts", pattern: /^export const LATE_AFTER_HOURS = (\d+);/m },
      { migration: /c_late_after constant interval := interval '(\d+) hours?';/, definition: sqlFunction("admin_alerts_collect") },
    ],
  },
  {
    id: "daily-sync-late",
    what: "how many hours the daily card sync may go without starting",
    places: [
      { file: "packages/core/src/worker/index.ts", pattern: /^export const DAILY_SYNC_LATE_HOURS = (\d+);/m },
      { migration: /c_sync_late constant interval := interval '(\d+) hours';/, definition: sqlFunction("admin_alerts_collect") },
    ],
  },
  {
    id: "daily-sync-run",
    what: "how many hours one daily card sync may take",
    places: [
      {
        file: ".github/workflows/sync.yml",
        pattern: /^\s*timeout-minutes: (\d+)$/m,
        normalize: (capture) => String(Number(capture) / MINUTES_PER_HOUR),
      },
      { file: "packages/core/src/worker/index.ts", pattern: /^export const DAILY_SYNC_RUN_HOURS = (\d+);/m },
      { migration: /c_sync_run constant interval := interval '(\d+) hours';/, definition: sqlFunction("admin_alerts_collect") },
    ],
  },
  {
    id: "daily-sync-jobs",
    what: "the jobs of the daily card sync",
    places: [
      {
        file: "packages/core/src/worker/index.ts",
        pattern: /^export const DAILY_SYNC_JOBS = \[([^\]]*)\] as const;/m,
        normalize: listOf(),
      },
      {
        migration: /c_daily_jobs constant text\[\] := array\[([^\]]*)\];/,
        definition: sqlFunction("admin_alerts_collect"),
        normalize: listOf(),
      },
      {
        migration: /c_daily_jobs constant text\[\] := array\[([^\]]*)\];/,
        definition: sqlFunction("admin_worker_schedule"),
        normalize: listOf(),
      },
    ],
  },
  {
    id: "worker-silent",
    what: "the minutes without a check-in that count as a silent worker when app_config.admin_alerts names none",
    places: [
      { migration: /'workerSilentMinutes'\)::integer, (\d+)\)/, definition: sqlFunction("admin_alerts_collect") },
      {
        migration: /'workerSilentMinutes'\)::integer from public\.app_config c\s+where c\.key = 'admin_alerts'\), (\d+)\)/,
        definition: sqlFunction("admin_worker_schedule"),
      },
    ],
  },
  {
    id: "crawl-run-duration",
    what: "the crawl's daily allowance when app_config.<source> has no runMinutes, in seconds",
    places: [
      {
        file: "packages/core/src/crawl/schedule.ts",
        pattern: /^export const DEFAULT_CRAWL_RUN_MINUTES = ([\d_]+);/m,
        normalize: (capture) => String(Number(normalizeCapture(capture)) * SECONDS_PER_MINUTE),
      },
      // The crawl's own fallback, which it runs to when the row has none.
      { file: "services/search-api/internal/crawl/policy.go", pattern: /^\s*fallbackRunDuration = (.+)$/m, normalize: goDurationSeconds },
    ],
  },
  {
    id: "crawl-stale-claim",
    what: "how long a crawl's claim stays live when app_config.<source> has no staleClaimSeconds, in seconds",
    places: [
      {
        file: "packages/core/src/crawl/schedule.ts",
        pattern: /^export const DEFAULT_CRAWL_STALE_CLAIM_SECONDS = ([\d_ *]+);/m,
        normalize: productOf,
      },
      // The crawl's own fallback, by which it takes a claim over.
      { file: "services/search-api/internal/crawl/policy.go", pattern: /^\s*fallbackStaleClaim = (.+)$/m, normalize: goDurationSeconds },
      // Whether a crawl is running now, for the panel and for the late-crawl email.
      { migration: /'staleClaimSeconds'\)::integer from [^)]*\), (\d+)\)/, definition: sqlFunction("admin_worker_schedule") },
      { migration: /'staleClaimSeconds'\)::integer from [^)]*\), (\d+)\)/, definition: sqlFunction("admin_alerts_collect") },
    ],
  },
  {
    id: "user-agent",
    what: "the User-Agent every outbound request sends",
    places: [
      { file: "packages/core/src/index.ts", pattern: /^export const USER_AGENT =\s*'([^']*)';/m },
      // The Go crawl's copy, which colly sends to Archidekt.
      { file: "services/search-api/internal/crawl/fetcher.go", pattern: /^const userAgent = "([^"]*)"$/m },
    ],
  },
  {
    id: "deck-name",
    what: "the longest deck name",
    places: [
      { file: "packages/core/src/contract/schemas.ts", pattern: /^export const MAX_DECK_NAME_CHARS = ([\d_]+);/m },
      // The seed of app_config.decks.maxNameChars.
      { migration: /"maxNameChars":\s*(\d+)/ },
      // Each function's fallback for a missing decks row. One place per function on purpose: they share the literal's
      // shape, and each is re-created on its own.
      { migration: /config ->> 'maxNameChars'\)::integer, (\d+)\)/, definition: sqlFunction("save_deck") },
      { migration: /config ->> 'maxNameChars'\)::integer, (\d+)\)/, definition: sqlFunction("copy_deck") },
      { migration: /config ->> 'maxNameChars'\)::integer, (\d+)\)/, definition: sqlFunction("duplicate_deck") },
      {
        migration: /'maxNameChars'\)::integer from public\.app_config where key = 'decks'\), (\d+)\)/,
        definition: sqlFunction("rename_deck"),
      },
      {
        migration: /'maxNameChars'\)::integer from public\.app_config where key = 'decks'\), (\d+)\)/,
        definition: sqlFunction("admin_rename_deck"),
      },
      // decks.name's check.
      { migration: /\bname text not null check \(char_length\(name\) between 1 and (\d+)\)/, definition: sqlTable("decks") },
    ],
  },
  {
    id: "budget-bound",
    what: "the largest dollar amount a budget field takes",
    places: [
      { file: "packages/core/src/contract/schemas.ts", pattern: /^export const MAX_BUDGET_USD = ([\d_]+);/m },
      // save_deck's fallback for app_config.decks.maxBudgetUsd (no migration seeds it).
      { migration: /'maxBudgetUsd'\)::numeric, (\d+)\)/, definition: sqlFunction("save_deck") },
    ],
  },
  {
    id: "stat-choices",
    what: "the most Deck stats choices a deck holds",
    places: [
      { file: "packages/core/src/contract/schemas.ts", pattern: /^export const MAX_STAT_CHOICES = ([\d_]+);/m },
      // save_deck's fallback for app_config.decks.maxStatChoices (no migration seeds it).
      { migration: /'maxStatChoices'\)::integer, (\d+)\)/, definition: sqlFunction("save_deck") },
    ],
  },
  {
    id: "stat-key-chars",
    what: "the longest Deck stats line key",
    places: [
      { file: "packages/core/src/contract/schemas.ts", pattern: /^const MAX_STAT_LINE_KEY_CHARS = ([\d_]+);/m },
      // save_deck's fallback for app_config.decks.maxStatChoiceKeyChars (no migration seeds it).
      { migration: /'maxStatChoiceKeyChars'\)::integer, (\d+)\)/, definition: sqlFunction("save_deck") },
    ],
  },
  {
    id: "card-copies",
    what: "the most copies of one card a collection holds",
    places: [
      { file: "packages/core/src/contract/schemas.ts", pattern: /^export const MAX_CARD_COPIES = ([\d_]+);/m },
      // The quantity checks of collection_items and of the import staging rows.
      { migration: /\bquantity integer not null check \(quantity between 1 and (\d+)\)/, definition: sqlTable("collection_items") },
      { migration: /\bquantity integer not null check \(quantity between 1 and (\d+)\)/, definition: sqlTable("collection_import_rows") },
      // The caps in commit_collection_import and set_collection_card_quantity.
      { migration: /quantity_cap_copies constant integer := (\d+);/, definition: sqlFunction("commit_collection_import") },
      { migration: /if wanted > (\d+) then/, definition: sqlFunction("set_collection_card_quantity") },
    ],
  },
  {
    id: "collection-rows-per-call",
    what: "the most collection rows one call sends",
    places: [
      { file: "packages/core/src/contract/schemas.ts", pattern: /^export const MAX_COLLECTION_ROWS_PER_CALL = ([\d_]+);/m },
      // save_collection_rows refuses a larger batch.
      { migration: /if batch_size > (\d+) then/, definition: sqlFunction("save_collection_rows") },
    ],
  },
  {
    id: "import-rows",
    what: "the most rows one collection import carries",
    places: [
      { file: "apps/web/src/lib/constants.ts", pattern: /^export const COLLECTION_MAX_IMPORT_ROWS = ([\d_]+);/m },
      // The seed of app_config.collections.maxImportRows, and save_collection_rows's fallback for it.
      { migration: /"maxImportRows":\s*(\d+)/ },
      {
        migration: /'maxImportRows'\)::integer from public\.app_config where key = 'collections'\), (\d+)\)/,
        definition: sqlFunction("save_collection_rows"),
      },
    ],
  },
  {
    id: "site-alert-chars",
    what: "the longest site alert",
    places: [
      { file: "apps/web/src/lib/constants.ts", pattern: /^export const SITE_ALERT_MAX_CHARS = ([\d_]+);/m },
      // admin_set_site_alert's check and its message.
      { migration: /if char_length\(v_text\) > (\d+) then/, definition: sqlFunction("admin_set_site_alert") },
      { migration: /'An alert is at most (\d+) characters\.'/, definition: sqlFunction("admin_set_site_alert") },
    ],
  },
  {
    id: "search-collections",
    what: "the search index's four collection names",
    places: [
      // In order, so each name pairs with its constant: cards, tags, commanders, commander_cards.
      {
        file: "packages/core/src/search/documents.ts",
        // The four `export const <NAME>_COLLECTION = '…';` lines, one after the other, in either quote.
        pattern: new RegExp(
          `^(${["CARDS", "TAGS", "COMMANDERS", "COMMANDER_CARDS"]
            .map((name) => `export const ${name}_COLLECTION = ["'][^"']*["'];`)
            .join("\\s*")})`,
          "m",
        ),
        normalize: listOf(),
      },
      // The search API's read endpoints name their own collection.
      {
        file: "services/search-api/internal/api/server.go",
        // The four `<name>Collection = "…"` lines of its const block.
        pattern: new RegExp(
          `^\\s*(${["cards", "tags", "commanders", "commanderCards"].map((name) => `${name}Collection\\s*= "[^"]*"`).join("\\s*")})`,
          "m",
        ),
        normalize: listOf(),
      },
    ],
  },
  {
    id: "search-color-letters",
    what: "the colour letters the index filters on",
    places: [
      // The order is the bitmask's here; the Go side only asks which letters a deck lacks, so membership is compared.
      {
        file: "packages/core/src/search/documents.ts",
        pattern: /^export const COLOR_LETTERS = (\[[^\]]*\]) as const;/m,
        normalize: listOf({ sorted: true }),
      },
      {
        file: "services/search-api/internal/api/read.go",
        pattern: /^var colorLetters = \[\.\.\.\]string(\{[^}]*\})$/m,
        normalize: listOf({ sorted: true }),
      },
    ],
  },
  {
    id: "curve-top",
    what: "the mana value the curve's last bar starts at (the deckbuilder's 7+)",
    places: [
      { file: "packages/core/src/journey/deck-stats.ts", pattern: /^export const CURVE_TOP_MANA_VALUE = ([\d_]+);/m },
      // The index's bar filter, and the Postgres fallback's default (the app passes the constant).
      { file: "services/search-api/internal/api/read.go", pattern: /^const manaValueTop = (\d+)$/m },
      { migration: /\bp_mana_value_top integer default (\d+)/, definition: sqlFunction("search_cards_filtered") },
    ],
  },
  {
    id: "search-terms",
    what: "the most terms a code search holds, which the database functions refuse a tree past",
    places: [
      { file: "packages/core/src/search/query.ts", pattern: /^export const MAX_SEARCH_TERMS = (\d+);/m },
      { migration: /\bmax_terms constant integer := (\d+);/, definition: sqlFunction("search_card_ids") },
      { migration: /\bmax_terms constant integer := (\d+);/, definition: sqlFunction("search_cards_query") },
    ],
  },
  {
    id: "card-types",
    what: "the types the deckbuilder's type filter matches (the legendary supertype and the eight card types)",
    places: [
      // cardTypes writes the index's card_types; both sides only test membership, so the order is not compared.
      {
        file: "packages/core/src/scoring/add.ts",
        pattern: /^export const TYPE_FILTERS = (\[[^\]]*\]) as const satisfies readonly CardTypeFilter\[\];/m,
        normalize: listOf({ sorted: true }),
      },
      // The Postgres fallback's public.card_types, and the search API's closed set of filter values.
      { migration: /\bunnest\(array(\[[^\]]*\])\)/, definition: sqlFunction("card_types"), normalize: listOf({ sorted: true }) },
      {
        file: "services/search-api/internal/api/server.go",
        pattern: /^var categoryShape = regexp\.MustCompile\(`\^\(([a-z|]+)\)\$`\)$/m,
        normalize: listOf({ sorted: true }),
      },
    ],
  },
  {
    id: "card-category",
    what: "the order a card's one category is picked in, land first: the deck groups, the shopping list, the slot rung",
    places: [
      // cardCategory writes the index's card_category; the first type in the list that the front face has wins.
      {
        file: "packages/core/src/scoring/add.ts",
        pattern: /^export const CATEGORY_PRECEDENCE: readonly CardCategory\[\] = (\[[^\]]*\]);/m,
        normalize: listOf(),
      },
      // The Postgres twin, which cards_slot_pool is built on. Compared in order: the first match wins here too.
      { migration: /\bunnest\(array(\[[^\]]*\])\)/, definition: sqlFunction("card_category"), normalize: listOf() },
    ],
  },
  {
    id: "loose-name-key",
    what: "what a loose name key strips from a normalized name",
    places: [
      // The text of the pattern: `[^a-z0-9]+` reads the same in JavaScript and in Postgres's regex dialect.
      { file: "packages/core/src/parse/name-resolver.ts", pattern: /^const LOOSE_KEY_PATTERN = \/(.+)\/g;$/m },
      // card_names.name_loose, the stored key. An `alter table … add column` defines it, not card_names's
      // `create table`, and sqlTable has no twin for that, so the definition names the statement itself.
      {
        migration: /\bname_loose text generated always as \(regexp_replace\(name_normalized, '([^']*)', '', 'g'\)\)/,
        definition: /alter table public\.card_names\s+add column name_loose\b/,
      },
      // The keys resolve_card_names, search_cards and search_cards_filtered make from what was typed, to meet it.
      { migration: /\bcn\.name_loose = regexp_replace\(u\.input, '([^']*)', '', 'g'\)/, definition: sqlFunction("resolve_card_names") },
      { migration: /\bregexp_replace\(p_query, '([^']*)', '', 'g'\) as loose/, definition: sqlFunction("search_cards") },
      {
        migration: /\bloose text := regexp_replace\(coalesce\(p_query, ''\), '([^']*)', '', 'g'\)/,
        definition: sqlFunction("search_cards_filtered"),
      },
    ],
  },
  // Tagger tag ids the site reads from app_config and the evaluations, which run from snapshots without that row, copy.
  // The owner is the row's seed: hosted's row is the live value, which no file can check.
  {
    id: "land-entry-tapped-tag",
    what: "Tagger's tapland tag: lands that always enter tapped",
    places: [
      // The seed of app_config.land_entry.tappedTagId, which serving_build_part reads.
      { migration: /'tappedTagId',\s*'([0-9a-f-]{36})'/ },
      { file: "apps/worker/src/jobs/eval-holdout.ts", pattern: /^export const TAPLAND_TAG_ID = '([0-9a-f-]{36})';/m },
    ],
  },
  {
    id: "land-entry-conditional-tag",
    what: "Tagger's conditional-tapland tag: lands that may enter untapped",
    places: [
      // The seed of app_config.land_entry.conditionalTagId, which serving_build_part reads.
      { migration: /'conditionalTagId',\s*'([0-9a-f-]{36})'/ },
      { file: "apps/worker/src/jobs/eval-holdout.ts", pattern: /^export const CONDITIONAL_TAPLAND_TAG_ID = '([0-9a-f-]{36})';/m },
    ],
  },
  {
    id: "removal-tag",
    what: "Tagger's removal tag, the Removal role",
    places: [
      // The seed of app_config.deck_role_targets' Removal role, which card_roles and Deck stats read.
      { migration: /"tagId":\s*"([0-9a-f-]{36})",\s*"label":\s*"Removal"/ },
      { file: "apps/worker/src/jobs/eval-build-checklist.ts", pattern: /^const REMOVAL_TAG_ID = '([0-9a-f-]{36})';/m },
    ],
  },
  {
    id: "sweeper-tag",
    what: "Tagger's sweeper tag, the board-wipe mode exclusive of spot removal",
    places: [
      // The first mode of the first group in the seed of app_config.functional_tag_exclusive_groups (swap candidates); a
      // lookbehind, so a finding names the id's line.
      {
        migration:
          /(?<='functional_tag_exclusive_groups',\s*jsonb_build_object\(\s*'penalty',\s*[\d.]+,\s*'groups',\s*jsonb_build_array\(\s*jsonb_build_array\(\s*)'([0-9a-f-]{36})'/,
      },
      { file: "apps/worker/src/jobs/eval-build-checklist.ts", pattern: /^export const SWEEPER_TAG_ID = '([0-9a-f-]{36})';/m },
    ],
  },
  // Colour tokens that code outside CSS writes out: Satori reads no CSS variables (the share plate), and
  // the browser's theme-color is a meta tag (layout.tsx). The
  // share plate's `vignette` (the body's edge darkening, a literal in globals.css's body background) and `shadow` (plain
  // black) copy no token, so no row checks them.
  colourRow("paper", "the sheet", [colourEntry(SHARE_PLATE, "COLOURS", "paper")]),
  colourRow("brass-deep", "a sheet's aged rim and the amber of warnings", [
    colourEntry(SHARE_PLATE, "COLOURS", "brassDeep"),
    colourEntry(SHARE_PLATE, "COLOURS", "rim", RGBA_CHANNELS),
  ]),
  colourRow("brass", "the gilt: frames, rims and rules", [
    colourEntry(SHARE_PLATE, "COLOURS", "brass"),
    colourEntry(SHARE_PLATE, "COLOURS", "rimGlow", RGBA_CHANNELS),
  ]),
  colourRow("brass-light", "the gilt's highlight", [colourEntry(SHARE_PLATE, "COLOURS", "brassLight")]),
  colourRow("wood", "the walnut's base", [colourEntry(SHARE_PLATE, "COLOURS", "wood")]),
  colourRow("wood-bar", "the dark bar over the wood (onyx 950)", [
    colourEntry(SHARE_PLATE, "COLOURS", "artGround"),
    colourEntry(SHARE_PLATE, "COLOURS", "artShadow", RGBA_CHANNELS),
    { file: "apps/web/src/app/layout.tsx", pattern: /^const THEME_COLOR = "(#[0-9A-Fa-f]+)";/m, normalize: hexColour },
  ]),
];

/** A capture as it is compared: trimmed, and a number without its digit separators. */
export function normalizeCapture(capture) {
  const text = capture.trim();
  return /^\d[\d_]*$/.test(text) ? text.replaceAll("_", "") : text;
}

/**
 * The pattern for the statement that defines a public SQL function, for a migration place's `definition`. Any case and
 * any spacing: a definition written `CREATE OR REPLACE FUNCTION`, or with its `(` on the next line, is still the newest.
 */
export function sqlFunction(name) {
  return new RegExp(`create\\s+(?:or\\s+replace\\s+)?function\\s+public\\.${name}\\s*\\(`, "i");
}
/** The pattern for the statement that creates a public table, for a migration place's `definition`; any case and spacing. */
export function sqlTable(name) {
  return new RegExp(`create\\s+table\\s+(?:if\\s+not\\s+exists\\s+)?public\\.${name}\\s*\\(`, "i");
}

/**
 * The SQL with every comment replaced by spaces, inside function bodies too (`blankSql` with `keepLiterals` steps over
 * a dollar-quoted body whole, comments and all), so a value a comment remembers is never read as the value that runs.
 * String literals stay; newlines and length are kept, so offsets still give line numbers.
 */
export function blankSqlComments(sql) {
  const out = sql.split("");
  const blank = (from, to) => {
    for (let index = from; index < to; index++) if (out[index] !== "\n") out[index] = " ";
  };
  let index = 0;
  while (index < sql.length) {
    const rest = sql.slice(index, index + 2);
    if (rest === "--") {
      const end = sql.indexOf("\n", index);
      const stop = end === -1 ? sql.length : end;
      blank(index, stop);
      index = stop;
    } else if (rest === "/*") {
      const end = sql.indexOf("*/", index + 2);
      const stop = end === -1 ? sql.length : end + 2;
      blank(index, stop);
      index = stop;
    } else if (sql[index] === "'") {
      // A string literal, with '' for a quote inside it: a `--` in one is text, not a comment.
      let stop = index + 1;
      while (stop < sql.length) {
        if (sql[stop] === "'" && sql[stop + 1] === "'") stop += 2;
        else if (sql[stop] === "'") break;
        else stop++;
      }
      index = stop + 1;
    } else {
      index++;
    }
  }
  return out.join("");
}

const withoutGlobal = (pattern) => new RegExp(pattern.source, pattern.flags.replace("g", ""));
const withGlobal = (pattern) => new RegExp(pattern.source, pattern.flags.includes("g") ? pattern.flags : `${pattern.flags}g`);

/** Where one place's value is: `{ path, line, value }`, or `{ path, line, problem }` when it can't be read. */
function readMirrorPlace(place, texts, migrations) {
  const pattern = place.file ? place.pattern : place.migration;
  const read = (path) => texts.get(path) ?? "";
  // `text` is what the match was made in and `from` where that text starts in the file, for the line number.
  const valueOf = (path, text, match, from = 0) => {
    const line = lineAt(text, from + match.index);
    if (match[1] === undefined) return { path, line, problem: "its pattern has no capture group" };
    return { path, line, value: (place.normalize ?? normalizeCapture)(match[1], read) };
  };
  if (place.file) {
    const text = texts.get(place.file);
    if (text === undefined) return { path: place.file, line: 1, problem: "the file is gone" };
    const match = withoutGlobal(pattern).exec(text);
    return match ? valueOf(place.file, text, match) : { path: place.file, line: 1, problem: `nothing here matches ${pattern}` };
  }
  if (place.definition) {
    const defining = withGlobal(place.definition);
    for (const { path, text } of migrations) {
      const sql = blankSqlComments(text);
      const starts = [...sql.matchAll(defining)];
      if (starts.length === 0) continue;
      // The defining statement runs to its `;`: with bodies and literals blanked, the first one after it starts.
      const from = starts[starts.length - 1].index;
      const end = blankSql(text).indexOf(";", from);
      const match = withoutGlobal(pattern).exec(sql.slice(from, end === -1 ? sql.length : end));
      if (match) return valueOf(path, sql, match, from);
      return {
        path,
        line: lineAt(sql, from),
        problem: `the newest statement matching ${place.definition} holds nothing matching ${pattern}`,
      };
    }
    return { path: MIGRATIONS_DIR, line: 1, problem: `no migration matches ${place.definition}` };
  }
  const everywhere = withGlobal(pattern);
  for (const { path, text } of migrations) {
    const sql = blankSqlComments(text);
    const matches = [...sql.matchAll(everywhere)];
    if (matches.length > 0) return valueOf(path, sql, matches[matches.length - 1]);
  }
  return { path: MIGRATIONS_DIR, line: 1, problem: `no migration matches ${pattern}` };
}

/**
 * Findings of the mirror rows: `{ path, line, rule: "mirror", message }`. `files` holds every file a row names and
 * the migrations, as `{ path, text }`. A place that can't be read is a finding; so is each place whose value differs
 * from the owner's, naming both.
 */
export function checkMirrors(mirrors, files) {
  const texts = new Map(files.map(({ path, text }) => [path, text]));
  const newestFirst = files
    .filter(({ path }) => path.startsWith(MIGRATIONS_DIR) && path.endsWith(".sql"))
    .sort((a, b) => (fileName(a.path) < fileName(b.path) ? 1 : -1));
  const findings = [];
  for (const { id, what, places } of mirrors) {
    const found = places.map((place) => readMirrorPlace(place, texts, newestFirst));
    for (const { path, line, problem } of found.filter((place) => place.problem)) {
      findings.push({
        path,
        line,
        rule: "mirror",
        message: `${id} (${what}): ${problem}. The value moved or was renamed: point the row in scripts/check-rules.mjs MIRRORS at where it is now`,
      });
    }
    const [owner, ...copies] = found;
    if (owner.problem) continue;
    for (const copy of copies) {
      if (copy.problem || copy.value === owner.value) continue;
      findings.push({
        path: copy.path,
        line: copy.line,
        rule: "mirror",
        message: `${id} (${what}): ${copy.value} here, ${owner.value} at ${owner.path}:${owner.line}, which decides it. Make them the same (a database value changes by a new migration)`,
      });
    }
  }
  return findings;
}

/** The files the mirror rows name, migrations aside: each place's own file and the files its `normalize` reads. */
export const mirrorFiles = (mirrors) => [
  ...new Set(
    mirrors.flatMap(({ places }) => places.flatMap((place) => [...(place.file ? [place.file] : []), ...(place.normalize?.reads ?? [])])),
  ),
];

// Room for `git ls-files` on a repo many times this one's size; Node's default (1 MiB) is too small already.
const GIT_LS_FILES_MAX_BYTES = 64 * 1024 * 1024;

// --- Main -------------------------------------------------------------------------------------------------------

/** Every file git would track here (committed or new, ignored ones left out), as repo-relative paths. */
function repoFiles(root) {
  const listed = execFileSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], {
    cwd: root,
    encoding: "utf8",
    maxBuffer: GIT_LS_FILES_MAX_BYTES,
  });
  return [...new Set(listed.split("\0").filter(Boolean))].filter((path) => existsSync(join(root, path)));
}

function main() {
  const root = dirname(dirname(fileURLToPath(import.meta.url)));
  const paths = repoFiles(root);
  const read = (path) => readFileSync(join(root, path), "utf8");

  const findings = [];
  for (const path of paths) {
    if (BANNED_STRINGS.some((rule) => rule.applies(path))) findings.push(...findBannedStrings(path, read(path)));
  }
  const migrations = paths
    .filter((path) => path.startsWith(MIGRATIONS_DIR) && path.endsWith(".sql") && !path.slice(MIGRATIONS_DIR.length).includes("/"))
    .map((path) => ({ path, text: read(path) }));
  findings.push(...checkMigrations(migrations));
  const mirrored = mirrorFiles(MIRRORS)
    .filter((path) => existsSync(join(root, path)))
    .map((path) => ({ path, text: read(path) }));
  findings.push(...checkMirrors(MIRRORS, [...mirrored, ...migrations]));

  for (const { path, line, rule, message } of findings) console.log(`${path}:${line}  ${rule}  ${message}`);
  if (findings.length > 0) process.exitCode = 1;
}

// Run only as a script, not when the test imports it (Windows may change the drive letter's case).
const runAsScript = process.argv[1] && resolve(process.argv[1]).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase();
if (runAsScript) main();
