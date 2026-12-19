// Proves each project rule in eslint.config.mjs fires on a bad snippet and stays quiet on today's legitimate code.
// Runs with `node --test` (apps/web has no vitest), as part of `yarn lint`. Files are virtual: lintText with a path.
import assert from "node:assert/strict";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { ESLint } from "eslint";

const WEB_DIR = dirname(fileURLToPath(import.meta.url));
const PROJECT_RULES = new Set(["no-restricted-imports", "no-restricted-syntax", "no-restricted-properties"]);

const eslint = new ESLint({ cwd: WEB_DIR });

/** The project-rule findings for `code` linted as if it lived at `file` (relative to apps/web). */
async function projectFindings(file, code) {
  const [result] = await eslint.lintText(code, { filePath: join(WEB_DIR, file) });
  const fatal = result.messages.filter((m) => m.fatal);
  assert.deepEqual(fatal, [], `parse error in the ${file} snippet`);
  return result.messages.filter((m) => PROJECT_RULES.has(m.ruleId));
}

/** [file, code, rule, a word the message must contain] */
const FIRES = [
  ["src/app/fonts.ts", 'import { Inter } from "next/font/google";\nexport const f = Inter;', "no-restricted-imports", "next/font/local"],
  [
    "src/lib/server/recs.ts",
    'import { cacheTag } from "next/cache";\nexport const t = cacheTag;',
    "no-restricted-imports",
    "outside Next.js",
  ],
  [
    "src/lib/server/serving.ts",
    'import { cacheLife } from "next/cache";\nexport const t = cacheLife;',
    "no-restricted-imports",
    "outside Next.js",
  ],
  ["src/lib/server/decks.ts", 'export function f() { console.error("x"); }', "no-restricted-properties", "logError"],
  ["src/lib/server/decks.ts", 'export function f() { console.warn("x"); }', "no-restricted-properties", "logError"],
  ["src/app/api/recs/swap/route.ts", 'export function f() { console.log("x"); }', "no-restricted-properties", "logError"],
  ["src/app/deck/actions.ts", 'export function f() { console.error("x"); }', "no-restricted-properties", "logError"],
  ["src/proxy.ts", 'export function f() { console.error("x"); }', "no-restricted-properties", "logError"],
  ["src/lib/server/share-plate.tsx", 'export function f() { console.error("x"); }', "no-restricted-properties", "logError"],
  ["src/app/sitemap.ts", 'export function f() { console.error("x"); }', "no-restricted-properties", "logError"],
  ["src/app/deck/page.tsx", 'export const dynamic = "force-dynamic";', "no-restricted-syntax", "Suspense"],
  ["src/components/x.tsx", 'export const X = () => <p className="text-[13px]">a</p>;', "no-restricted-syntax", "type scale"],
  ["src/components/x.tsx", 'export const c = ["md:text-[0.8rem]"];', "no-restricted-syntax", "type scale"],
  ["src/components/x.tsx", "export const c = (n) => `font-bold text-[${n}px]`;", "no-restricted-syntax", "type scale"],
  ["src/components/x.tsx", "export const X = () => <p>Cheap cards for this deck</p>;", "no-restricted-syntax", "lower cost"],
  ["src/components/x.tsx", 'export const s = "The cheapest printing";', "no-restricted-syntax", "lower cost"],
  ["src/components/x.tsx", "export const s = (n) => `${n} cheaper cards`;", "no-restricted-syntax", "lower cost"],
  ["src/components/x.tsx", "export const X = () => <span>Plays like 3</span>;", "no-restricted-syntax", "plays like"],
  ["src/components/x.tsx", 'export const s = "plays like bracket 4";', "no-restricted-syntax", "plays like"],
  ["src/components/x.tsx", 'export const X = () => <h2 className="font-heading text-xl">a</h2>;', "no-restricted-syntax", "heading recipe"],
  ["src/app/page.tsx", 'export const c = "hidden font-heading lg:inline";', "no-restricted-syntax", "heading recipe"],
  ["src/components/x.tsx", 'export const X = () => <div className="fixed z-[60]">a</div>;', "no-restricted-syntax", "layer stack"],
  ["src/components/x.tsx", 'export const c = "fixed inset-0 z-100";', "no-restricted-syntax", "layer stack"],
  ["src/components/x.tsx", 'export const c = "relative md:z-0";', "no-restricted-syntax", "layer stack"],
  ["src/components/x.tsx", 'export const c = "fixed z-15!";', "no-restricted-syntax", "layer stack"],
  ["src/components/x.tsx", 'export const c = "fixed z-(--layer)";', "no-restricted-syntax", "layer stack"],
  ["src/components/x.tsx", 'export const c = "font-heading! text-xl";', "no-restricted-syntax", "heading recipe"],
  ["src/lib/constants.ts", 'export const c = "text-[13px]";', "no-restricted-syntax", "type scale"],
  ["src/components/x.tsx", 'export const X = () => <Sheet className="max-sm:py-2">a</Sheet>;', "no-restricted-syntax", "padding"],
  [
    "src/components/x.tsx",
    'export const X = () => <Sheet padding="bar" className={cn("flex", "bg-sleeve")}>a</Sheet>;',
    "no-restricted-syntax",
    "padding",
  ],
  [
    "src/app/api/cron/x/route.ts",
    'export const f = (r) => r.headers.get("x-vercel-cron-schedule");',
    "no-restricted-syntax",
    "CRON_SECRET",
  ],
  ["src/lib/server/cron-auth.ts", 'export const f = (ua) => ua.startsWith("vercel-cron");', "no-restricted-syntax", "CRON_SECRET"],
  ["src/lib/server/cards.ts", "export const f = (card) => card.edhrecRank;", "no-restricted-syntax", "edhrec_rank"],
  ["src/lib/server/cards.ts", 'export const col = "edhrec_rank";', "no-restricted-syntax", "edhrec_rank"],
];

/** [file, code]: legitimate code in the repo today, which must stay quiet. */
const QUIET = [
  [
    "src/app/fonts.ts",
    '// rather than next/font/google: the fonts are self-hosted\nimport localFont from "next/font/local";\nexport const f = localFont;',
  ],
  ["src/lib/server/decks.ts", 'import { cacheTag } from "next/cache";\nexport const t = cacheTag;'],
  ["src/lib/server/recs.ts", "/** Keep `next/cache` out of this file. */\nexport const x = 1;"],
  ["src/lib/server/error-log.ts", "export function f(line) { console.warn(line); console.error(line); }"],
  ["src/components/layout/error-panel.tsx", "export function f(e) { console.error(e); }"],
  ["src/lib/deck.ts", 'export const dynamic = "force-dynamic";'],
  ["src/components/x.tsx", 'export const X = () => <p className="text-sm max-w-[20rem] bg-[var(--wood-bar)]">a</p>;'],
  ["src/lib/constants.ts", 'export const SECTION_TITLE = "font-heading text-xl leading-tight";'],
  ["src/app/fonts.ts", 'export const v = "--font-heading-face";'],
  ["src/components/x.tsx", 'export const c = ["sticky top-0 z-20", "-z-10", "fixed z-70", "z-axis"];'],
  ["src/components/x.tsx", 'export const X = () => <Sheet padding="none" className="flex flex-col p-4">a</Sheet>;'],
  ["src/components/x.tsx", 'export const X = () => <Sheet padding={"none"} className="p-4">a</Sheet>;'],
  ["src/components/x.tsx", 'export const c = "sticky top-0 z-20!";'],
  ["src/components/x.tsx", 'export const X = () => <Sheet padding="bar" className="flex items-center gap-2">a</Sheet>;'],
  ["src/components/x.tsx", 'export const s = { better: "Cheaper to cast.", worse: "Costs more to cast." };'],
  ["src/components/x.tsx", "export const s = (n) => `${n} cheaper to cast`;"],
  [
    "src/components/x.tsx",
    '/** Within a type, cheapest first. */\nexport const f = (row) => [row.cheapest_usd, "cheapest_printing_id", "card_stats_cheapest_printing_id_fkey"];',
  ],
  ["src/components/x.tsx", 'export const X = () => <div>{/* Never "plays like N" (owner): say where the deck stands. */}</div>;'],
  [
    "src/lib/server/cron-auth.ts",
    "/** `x-vercel-cron-schedule` and the `vercel-cron` user agent are ordinary inbound headers. */\nexport const x = 1;",
  ],
];

for (const [file, code, rule, word] of FIRES) {
  test(`fires: ${rule} on ${file}: ${code.split("\n").at(-1)}`, async () => {
    const found = await projectFindings(file, code);
    assert.equal(found.length, 1, JSON.stringify(found));
    assert.equal(found[0].ruleId, rule);
    assert.ok(found[0].message.includes(word), found[0].message);
    assert.ok(!found[0].message.includes("\n"), "a rule message stays on one line");
  });
}

for (const [file, code] of QUIET) {
  test(`quiet: ${file}: ${code.split("\n").at(-1)}`, async () => {
    assert.deepEqual(await projectFindings(file, code), []);
  });
}
