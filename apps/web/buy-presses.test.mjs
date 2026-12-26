// Buy presses (v61): the browser sends each part of the site and store once a session (`src/lib/buy-presses.ts`), and
// POST /api/buy-presses validates, rate limits and counts them. Runs with `node --test` (apps/web has no vitest) as part
// of this workspace's `yarn test`: Node strips the types, and the hooks below stand in for Next's `@/` paths.
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { beforeEach, test } from "node:test";

const SRC = new URL("./src/", import.meta.url);
/** What the stubbed modules call and record; each test sets it. */
const world = (globalThis.buyWorld = {});

/** The modules that need Next, a database or the network, each a few lines over `buyWorld`. */
const STUBS = {
  "@/lib/api/client": `export const getApis = () => ({ actions: { recordBuyPress: (press) => globalThis.buyWorld.send(press) } });`,
  "@/lib/constants": `export const CARD_DB_UNAVAILABLE_MESSAGE = "unavailable";`,
  "@/lib/server/auth": `export const createAuthClient = async () => ({ auth: { getClaims: async () => globalThis.buyWorld.claims } });`,
  "@/lib/server/error-log": `export const logError = (entry) => globalThis.buyWorld.logged.push(entry);`,
  "@/lib/server/rate-limit": `export const checkRateLimit = async (_db, bucket, visitor) => {
    globalThis.buyWorld.limitedBy.push([bucket, visitor]);
    return globalThis.buyWorld.limit;
  };`,
  "@/lib/server/recs-route": `export const refuseNonJson = (request) =>
    request.headers.get("content-type") === "application/json" ? null : new Response(null, { status: 415 });
    export const errorResponse = (error) => Response.json({ ok: false, error });`,
  "@/lib/server/supabase-admin": `export const createAdminClient = () => ({
    rpc: async (name, args) => {
      globalThis.buyWorld.calls.push([name, args]);
      return { error: globalThis.buyWorld.dbError };
    },
  });`,
  "@/lib/server/visitor": `export const visitorKey = () => "visitor";`,
};

registerHooks({
  resolve(specifier, context, next) {
    if (Object.hasOwn(STUBS, specifier)) return { url: `data:text/javascript,${encodeURIComponent(STUBS[specifier])}`, shortCircuit: true };
    const path = specifier.startsWith("@/") ? new URL(specifier.slice(2), SRC).href : specifier;
    if (!/^(\.|file:)/.test(path)) return next(path, context);
    // The sources leave the extension off.
    for (const ending of ["", ".ts", "/index.ts"]) {
      try {
        return next(path + ending, context);
      } catch {
        // Try the next ending.
      }
    }
    return next(path, context);
  },
});

const stored = new Map();
globalThis.sessionStorage = {
  getItem: (key) => stored.get(key) ?? null,
  setItem: (key, value) => void stored.set(key, value),
};

const { countBuyPress } = await import("./src/lib/buy-presses.ts");
const { POST } = await import("./src/app/api/buy-presses/route.ts");

beforeEach(() => {
  stored.clear();
  Object.assign(world, {
    sent: [],
    send: async (press) => void world.sent.push(press),
    claims: { data: null },
    limit: null,
    limitedBy: [],
    calls: [],
    dbError: null,
    logged: [],
  });
});

test("a part of the site and store is sent once a session", () => {
  countBuyPress("cardPage", "tcgplayer");
  countBuyPress("cardPage", "tcgplayer");
  assert.deepEqual(world.sent, [{ placement: "cardPage", store: "tcgplayer" }]);
});

test("another store, or another part of the site, is its own count", () => {
  countBuyPress("cardPage", "tcgplayer");
  countBuyPress("cardPage", "manapool");
  countBuyPress("finish", "tcgplayer");
  assert.equal(world.sent.length, 3);
});

test("with storage blocked every press is sent", (t) => {
  t.mock.method(globalThis.sessionStorage, "getItem", () => {
    throw new Error("blocked");
  });
  countBuyPress("finish", "cardkingdom");
  countBuyPress("finish", "cardkingdom");
  assert.equal(world.sent.length, 2);
});

test("a send that fails never reaches the link", async () => {
  world.send = () => Promise.reject(new Error("offline"));
  assert.doesNotThrow(() => countBuyPress("finish", "tcgplayer"));
  await new Promise((resolve) => setImmediate(resolve));
});

const post = (body, type = "application/json") =>
  POST(new Request("http://localhost/api/buy-presses", { method: "POST", headers: { "content-type": type }, body: JSON.stringify(body) }));
const PRESS = { placement: "deckStats", store: "manapool" };
const counted = (signedIn) => ["record_buy_press", { p_placement: "deckStats", p_store: "manapool", p_signed_in: signedIn }];

test("counts a signed-out press, behind the visitor's events limit", async () => {
  const res = await post(PRESS);
  assert.deepEqual(await res.json(), { ok: true, data: null });
  assert.deepEqual(world.limitedBy, [["events", "visitor"]]);
  assert.deepEqual(world.calls, [counted(false)]);
});

test("signed in comes from the session, never the body", async () => {
  await post({ ...PRESS, signedIn: true });
  world.claims = { data: { claims: { sub: "account" } } };
  await post({ ...PRESS, signedIn: false });
  assert.deepEqual(world.calls, [counted(false), counted(true)]);
});

test("an unknown place or store is refused before anything is counted", async () => {
  for (const body of [{ ...PRESS, placement: "elsewhere" }, { ...PRESS, store: "ebay" }, { placement: "finish" }, null]) {
    const res = await post(body);
    assert.equal((await res.json()).error.code, "VALIDATION");
  }
  assert.equal((await post(PRESS, "text/plain")).status, 415);
  assert.deepEqual(world.calls, []);
  assert.deepEqual(world.limitedBy, []);
});

test("a spent rate limit counts nothing", async () => {
  world.limit = { code: "RATE_LIMITED", message: "slow down" };
  const res = await post(PRESS);
  assert.equal((await res.json()).error.code, "RATE_LIMITED");
  assert.deepEqual(world.calls, []);
});

test("an app ahead of its migration drops the press quietly; any other failure is logged", async () => {
  world.dbError = { code: "PGRST202" };
  assert.equal((await (await post(PRESS)).json()).ok, true);
  assert.deepEqual(world.logged, []);
  world.dbError = { code: "XX000" };
  assert.equal((await (await post(PRESS)).json()).error.code, "UPSTREAM_UNAVAILABLE");
  assert.equal(world.logged[0].area, "buyPresses.record");
});
