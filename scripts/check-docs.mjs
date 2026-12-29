#!/usr/bin/env node
// Keeps the text agents read true: every path, link, name and command in it must exist, and it carries no provenance
// (git has that). The files every session loads also stay inside a size budget, so a new rule there costs an old one or
// becomes a check.

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join, posix, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** The files loaded without being asked for, and the most bytes each may hold. Raise one only on purpose. */
export const DOC_BUDGETS = {
  "CLAUDE.md": 10_000,
  "apps/web/CLAUDE.md": 1_100,
  "supabase/CLAUDE.md": 1_500,
};

/** Every checked file: those, and the docs read on demand, which have no budget. */
export const CHECKED_DOCS = [
  ...Object.keys(DOC_BUDGETS),
  "docs/architecture.md",
  "docs/styleguide.md",
  "docs/data/README.md",
  "deploy/RECOVERY.md",
];

/** Named in the docs and rightly absent from the repo: gitignored. */
const ABSENT_ON_PURPOSE = new Set(["CLAUDE.local.md"]);

const CODE_FILE = /\.(ts|tsx|mjs|go|sql|css|yml|json|sh)$/;
const PATH_TOKEN = /^[\w@./[\]-]+\.(ts|tsx|mjs|go|sql|css|yml|json|md)$/;
const NAME_TOKEN = /^[A-Za-z_$][\w$]*(\(\))?$/;
/** Only names that can't be plain words: camelCase, or with an underscore. */
const LOOKS_LIKE_CODE = /[a-z][A-Z]|_/;
const LINK = /\]\(([^)#\s]+)(#[^)]*)?\)/g;
const PROVENANCE = /\b[Oo]wner,? (\w+ )?20\d\d-\d\d-\d\d/;
const WORKSPACE_SCRIPT = /yarn workspace (@mtg\/\w+) ([\w:]+)/g;
const CLI_JOB = /\bcli(?::hosted)? ([a-z]+:[a-z-]+)/g;
/** Commands yarn runs from a workspace's own binaries, not its scripts. */
const BINARIES = new Set(["tsx", "vitest", "eslint", "playwright"]);

const blankFences = (text) => text.replace(/```[\s\S]*?```/g, (block) => block.replace(/[^\n]/g, " "));

/**
 * Findings in one doc: `{ path, line, rule, message }`. `repo` says what exists: `files` (paths), `names` (every
 * identifier in the code), `scripts` (by workspace) and `jobs` (the worker's).
 */
export function checkDoc(path, text, repo, budget = DOC_BUDGETS[path]) {
  const findings = [];
  const add = (line, rule, message) => findings.push({ path, line, rule, message });
  const exists = (file) => repo.files.has(file) || [...repo.files].some((known) => known.endsWith(`/${file}`));

  blankFences(text)
    .split("\n")
    .forEach((line, index) => {
      for (const [, token] of line.matchAll(/`([^`]+)`/g)) {
        if (PATH_TOKEN.test(token)) {
          const file = token.replace(/^(@|\.\.?)\//, "");
          if (!ABSENT_ON_PURPOSE.has(file) && !exists(file)) add(index + 1, "doc-path", `${token} is not in the repo: it moved or went`);
        } else if (NAME_TOKEN.test(token)) {
          const name = token.replace("()", "");
          if (LOOKS_LIKE_CODE.test(name) && !repo.names.has(name)) add(index + 1, "doc-name", `nothing in the code is named ${name}`);
        }
      }
    });

  text.split("\n").forEach((line, index) => {
    for (const [, target] of line.matchAll(LINK)) {
      if (/^[a-z]+:/.test(target)) continue;
      const file = posix.normalize(posix.join(posix.dirname(path), target)).replace(/\/$/, "");
      if (!repo.files.has(file) && ![...repo.files].some((known) => known.startsWith(`${file}/`)))
        add(index + 1, "doc-link", `the link ${target} goes nowhere`);
    }
    for (const [, workspace, script] of line.matchAll(WORKSPACE_SCRIPT))
      if (!BINARIES.has(script) && !repo.scripts[workspace]?.has(script))
        add(index + 1, "doc-script", `${workspace} has no script ${script}`);
    for (const [, job] of line.matchAll(CLI_JOB)) if (!repo.jobs.has(job)) add(index + 1, "doc-job", `the worker's cli has no job ${job}`);
    if (PROVENANCE.test(line)) add(index + 1, "doc-provenance", "say the rule, not who decided it and when: git keeps that");
  });

  const bytes = Buffer.byteLength(text);
  if (budget !== undefined && bytes > budget)
    add(1, "doc-budget", `${bytes} bytes, over its ${budget}: make a rule a check, or cut one (DOC_BUDGETS in scripts/check-docs.mjs)`);
  return findings;
}

const GIT_LS_FILES_MAX_BYTES = 64 * 1024 * 1024;

function readRepo(root) {
  const listed = execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard"], {
    cwd: root,
    encoding: "utf8",
    maxBuffer: GIT_LS_FILES_MAX_BYTES,
  });
  const files = new Set(listed.split("\n").filter(Boolean));
  const names = new Set();
  const scripts = {};
  let jobs = new Set();
  for (const file of files) {
    if (!CODE_FILE.test(file)) continue;
    let text;
    try {
      text = readFileSync(join(root, file), "utf8");
    } catch {
      continue; // deleted in the working tree
    }
    // This checker's own files and the tests hold made-up names.
    if (!/^scripts\/|\.test\./.test(file)) for (const [name] of text.matchAll(/[A-Za-z_$][\w$]*/g)) names.add(name);
    if (/^(apps|packages)\/[^/]+\/package\.json$/.test(file)) {
      const manifest = JSON.parse(text);
      scripts[manifest.name] = new Set(Object.keys(manifest.scripts ?? {}));
    }
    if (file === "apps/worker/src/cli.ts") jobs = new Set([...text.matchAll(/case '([a-z:-]+)'/g)].map(([, job]) => job));
  }
  return { files, names, scripts, jobs };
}

function main() {
  const root = dirname(dirname(fileURLToPath(import.meta.url)));
  const repo = readRepo(root);
  const findings = CHECKED_DOCS.flatMap((path) => checkDoc(path, readFileSync(join(root, path), "utf8"), repo));
  for (const { path, line, rule, message } of findings) console.log(`${path}:${line}  ${rule}  ${message}`);
  if (findings.length > 0) process.exitCode = 1;
}

const runAsScript = process.argv[1] && resolve(process.argv[1]).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase();
if (runAsScript) main();
