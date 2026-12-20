import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

// The project's mechanical rules (CLAUDE.md), enforced here so a session meets them only when one is broken. Each
// message says what to do instead. In flat config a later block's options for a rule replace an earlier block's, so a
// narrower block repeats the wider block's list and adds its own.

const SRC_FILES = ["src/**/*.{ts,tsx,js,jsx,mjs}"];
const APP_FILES = ["src/app/**/*.{ts,tsx,js,jsx,mjs}"];
const OUTSIDE_NEXT_FILES = ["src/lib/server/recs.ts", "src/lib/server/serving.ts"];
// Code that runs only on the server. Pages and layouts are left out: a file may be a client component.
const SERVER_FILES = ["src/lib/server/**/*.{ts,tsx}", "src/app/**/{route,actions,sitemap,robots,manifest}.ts", "src/proxy.ts"];
/** The logger itself: it writes the console line behind every ticket. */
const LOGGER_FILE = "src/lib/server/error-log.ts";

const GOOGLE_FONTS_IMPORT = {
  name: "next/font/google",
  message: "Self-host fonts in src/app/fonts/ with next/font/local (see src/app/fonts.ts); never fetch them from Google.",
};
const NEXT_CACHE_IMPORT = {
  name: "next/cache",
  message: "Keep next/cache out of recs.ts and serving.ts so `regress` and other scripts can run them outside Next.js.",
};
const EDHREC_RANK_MESSAGE = "Scryfall edhrec_rank is not used anywhere; rank from the corpus play rate and Tagger tags.";

/** One selector per string, template and JSX text node whose text matches `pattern` (an esquery regex). */
const textNodes = (pattern, message) => [
  { selector: `Literal[value=${pattern}]`, message },
  { selector: `TemplateElement[value.raw=${pattern}]`, message },
  { selector: `JSXText[value=${pattern}]`, message },
];

const SRC_SYNTAX = [
  // Arbitrary font sizes, with or without a variant prefix (md:text-[…], !text-[…]).
  ...textNodes(
    String.raw`/(^|[\s:!])text-\[/`,
    "Use the type scale (text-xs to text-4xl); arbitrary text-[…] sizes are not allowed (docs/styleguide.md).",
  ),
  // Snake and camel case (cheapest_usd, cheapestPrinting) are data names, not copy, and don't match.
  ...textNodes(
    String.raw`/\bcheap(?!er to cast)(er|est)?\b/i`,
    'Never write "cheap" about prices: say "lower cost" or "better price" ("cheaper to cast" for mana value is fine).',
  ),
  ...textNodes(
    String.raw`/\bplays like\b/i`,
    'Never show "plays like N" (the estimated bracket): say where the deck stands against the bracket asked.',
  ),
  ...textNodes(
    "/vercel-cron/i",
    "Authorize cron routes by CRON_SECRET only: x-vercel-cron-schedule and the vercel-cron user agent can be forged.",
  ),
  { selector: "Identifier[name=/^edhrec_?rank$/i]", message: EDHREC_RANK_MESSAGE },
  ...textNodes("/^edhrec_?rank$/i", EDHREC_RANK_MESSAGE),
  // The layer stack in docs/styleguide.md: z-10 to z-70 in steps of ten, never an arbitrary z-[…].
  ...textNodes(
    String.raw`/(^|[\s:!])-?z-([[(]|(?!(10|20|30|40|50|60|70)!?(\s|$))\d)/`,
    "Use a step of the layer stack (z-10 to z-70, docs/styleguide.md Layers); other z values, z-[…] and z-(…) are not allowed.",
  ),
  // A Sheet's padding is its `padding` prop; with padding="none" (or {"none"}) the content sets its own edges.
  ...["Literal[value=/(^|[\\s:!])(p[xytblrse]?-|bg-)/]", "TemplateElement[value.raw=/(^|[\\s:!])(p[xytblrse]?-|bg-)/]"].map((node) => ({
    selector: `JSXOpeningElement[name.name='Sheet']:not(:has(JSXAttribute[name.name='padding'] Literal[value='none'])) > JSXAttribute[name.name='className'] ${node}`,
    message:
      "className on a Sheet never sets padding or a background: pick its `padding` step, or add one in ui/sheet.tsx (docs/styleguide.md).",
  })),
];

// The heading face belongs to the class recipes in lib/constants.ts, the one file exempt from this rule.
const HEADING_FACE_SYNTAX = textNodes(
  String.raw`/(^|[\s:!])font-heading!?(\s|$)/`,
  "Use a heading recipe from lib/constants.ts (PAGE_TITLE, SECTION_TITLE, SEAL_LABEL …) instead of font-heading by hand (docs/styleguide.md Type).",
);
const CONSTANTS_FILE = "src/lib/constants.ts";

const APP_SYNTAX = [
  ...SRC_SYNTAX,
  {
    selector: "ExportNamedDeclaration > VariableDeclaration > VariableDeclarator[id.name='dynamic']",
    message: "`export const dynamic` breaks the build under cacheComponents; put request-time reads inside <Suspense>.",
  },
];

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  {
    files: SRC_FILES,
    rules: {
      "no-restricted-imports": ["error", { paths: [GOOGLE_FONTS_IMPORT] }],
      "no-restricted-syntax": ["error", ...SRC_SYNTAX, ...HEADING_FACE_SYNTAX],
    },
  },
  {
    files: APP_FILES,
    rules: { "no-restricted-syntax": ["error", ...APP_SYNTAX, ...HEADING_FACE_SYNTAX] },
  },
  {
    files: [CONSTANTS_FILE],
    rules: { "no-restricted-syntax": ["error", ...SRC_SYNTAX] },
  },
  {
    files: OUTSIDE_NEXT_FILES,
    rules: { "no-restricted-imports": ["error", { paths: [GOOGLE_FONTS_IMPORT, NEXT_CACHE_IMPORT] }] },
  },
  {
    // no-restricted-properties rather than no-console: only it lets the message name logError.
    files: SERVER_FILES,
    ignores: [LOGGER_FILE],
    rules: {
      "no-restricted-properties": [
        "error",
        {
          object: "console",
          message:
            "Call logError({ area, error, code, shown, context }) from lib/server/error-log.ts: it opens an error ticket and still logs.",
        },
      ],
    },
  },
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
  ]),
]);

export default eslintConfig;
