import { defineConfig, devices } from "@playwright/test";
import { TOURS_ENABLED_KEY, USER_AGENT } from "./src/lib/constants";

const port = Number(process.env.E2E_PORT ?? 3300);
const externalServer = process.env.E2E_BASE_URL;
const baseURL = externalServer ?? `http://localhost:${port}`;
/** The read-only production smoke run (`yarn smoke`, T082) runs only e2e/smoke; the normal run skips that folder. */
const smoke = Boolean(process.env.E2E_SMOKE);
/**
 * The smoke run says it is ours, so production doesn't take it for a player (`isOwnTraffic`): our user agent first, then
 * a desktop Chrome's for whatever reads the browser's part.
 */
const SMOKE_USER_AGENT = `${USER_AGENT} ${devices["Desktop Chrome"].userAgent}`;

/**
 * The specs that save to an account. In CI they are a lane of their own (`E2E_LANE=account`): a build without mocks, on
 * the database `e2e/seed.sql` fills. The other lane (`E2E_LANE=mocks`) runs the rest; with no lane, everything runs.
 */
const ACCOUNT_SPECS = [
  "account-collection",
  "account-journey",
  "collection-sharing",
  "deck-assemble",
  "deck-builder",
  "deck-import",
  "deck-tool-races",
  "round-account",
  "saved-decks",
].map((name) => `**/${name}.spec.ts`);
const lane = process.env.E2E_LANE;

/**
 * End-to-end checks at phone width. CI builds the app with mock recommendations against a fresh local Supabase
 * (migrations only, no catalog) and runs these on the production server. Locally, point E2E_BASE_URL at a running
 * server (uses the installed Chrome); add E2E_LOCAL_DATA=1 when its database has the synced catalog and deck corpus,
 * which enables the checks that need real cards.
 *
 * Which build a spec needs: most need the mock one, and deck-journey, deck-review-swap, deck-stats, collection-build and
 * tours fail on the real catalog whatever the code. round-account, saved-decks, sign-in and deck-tool-races need the real
 * catalog, on a plain build with E2E_LOCAL_DATA=1 and E2E_MAILPIT_URL: CI skips them, so run them by hand for a change to
 * the deck tool. Runs side by side each take their own E2E_PORT and --output.
 */
export default defineConfig({
  testDir: smoke ? "./e2e/smoke" : "./e2e",
  testMatch: lane === "account" ? ACCOUNT_SPECS : undefined,
  testIgnore: smoke ? undefined : ["smoke/**", ...(lane === "mocks" ? ACCOUNT_SPECS : [])],
  // CI splits the tests, not the files, over its shards, two at a time on each: a runner's four threads carry no more.
  fullyParallel: true,
  forbidOnly: Boolean(process.env.CI),
  workers: process.env.CI ? 2 : 1,
  retries: process.env.CI ? 1 : 0,
  // `scripts/e2e-report.mjs` reads the JSON of every shard.
  reporter: process.env.CI ? [["list"], ["github"], ["json", { outputFile: "e2e-report/report.json" }]] : "list",
  use: {
    baseURL,
    // Tours off, so no test meets one; tours.spec.ts turns them on with its own storage state.
    storageState: { cookies: [], origins: [{ origin: new URL(baseURL).origin, localStorage: [{ name: TOURS_ENABLED_KEY, value: "0" }] }] },
    viewport: { width: 390, height: 844 },
    reducedMotion: "reduce",
    channel: process.env.CI ? undefined : "chrome",
    trace: "retain-on-failure",
    ...(smoke ? { userAgent: SMOKE_USER_AGENT } : {}),
  },
  webServer: externalServer
    ? undefined
    : { command: `yarn start --port ${port}`, url: `http://localhost:${port}/upgrade`, timeout: 120_000, reuseExistingServer: false },
});
