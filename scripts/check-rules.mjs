#!/usr/bin/env node
// Repo rules checker (T148): the CLAUDE.md bans ESLint can't see (worker, core, Go, SQL, scripts, tests) and the
// rules for new migrations. Node built-ins only, so it runs before `yarn install` has anything to offer and in CI's
// Lint step through the root `lint` script. Prints one line per finding and exits 1 when there is any.
//
// The pure parts (`findBannedStrings`, `checkMigrations`, `blankSql`) are exported for scripts/check-rules.test.mjs.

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

// Lines that are only a comment (//, /* or a block's * line, SQL --, a shell #): comments explain the bans and stay quiet.
const COMMENT_LINE = /^\s*(\/\/|\/\*|\*|--)/;
const SHELL_COMMENT_LINE = /^\s*#/;
const isShell = (path) => path.endsWith(".sh");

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

  for (const { path, line, rule, message } of findings) console.log(`${path}:${line}  ${rule}  ${message}`);
  if (findings.length > 0) process.exitCode = 1;
}

// Run only as a script, not when the test imports it (Windows may change the drive letter's case).
const runAsScript = process.argv[1] && resolve(process.argv[1]).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase();
if (runAsScript) main();
