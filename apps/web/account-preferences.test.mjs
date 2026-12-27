// What the browser and the account both keep, the store a visitor buys at and the tours they have seen, through a sign-in
// or sign-out that doesn't load the page again (`src/lib/forget-account.ts`). Runs with `node --test` (apps/web has no
// vitest): Node strips the types, and the hooks below stand in for React, Next's `@/` paths and the server.
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { beforeEach, test } from "node:test";

const SRC = new URL("./src/", import.meta.url);
/** The questions the stores asked the account, each answered when the test says, and what they saved to it. */
const world = (globalThis.accountWorld = {});

const STUBS = {
  // A mounted component: subscribed for good, reading the store as it stands.
  react: `export const useSyncExternalStore = (subscribe, read) => { globalThis.accountWorld.unmount.push(subscribe(() => {})); return read(); };`,
  "@/lib/api/client": `const ask = (list) => () => new Promise((resolve) => globalThis.accountWorld[list].push(resolve));
    export const getApis = () => ({ actions: {
      getMyAffiliatePreferred: ask("storeAsked"),
      getMyTours: ask("toursAsked"),
      setMyAffiliatePreferred: async ({ store }) => { globalThis.accountWorld.saved.push(store); return { ok: true, data: null }; },
      setMyToursOn: async ({ on }) => { globalThis.accountWorld.switched.push(on); return { ok: true, data: null }; },
    } });`,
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

const { forgetAccount } = await import("./src/lib/forget-account.ts");
const { currentPreferred, setAffiliatePreferred, useAffiliatePreferred } = await import("./src/lib/store-preference.ts");
const { loadTours, setToursEnabled, toursKnown } = await import("./src/lib/tour-store.ts");

const SIGNED_OUT = { ok: true, data: { signedIn: false, store: null } };
const signedIn = (store = null) => ({ ok: true, data: { signedIn: true, store } });
const FAILED = { ok: false, error: { code: "UPSTREAM_UNAVAILABLE", message: "no" } };
/** Answers the oldest open question and lets what follows run. */
async function answer(list, result) {
  world[list].shift()(result);
  await new Promise(setImmediate);
}

const stored = new Map();
globalThis.localStorage = {
  getItem: (key) => stored.get(key) ?? null,
  setItem: (key, value) => void stored.set(key, value),
};

beforeEach(() => {
  for (const unmount of world.unmount ?? []) unmount();
  Object.assign(world, { storeAsked: [], toursAsked: [], saved: [], switched: [], unmount: [] });
  forgetAccount();
});

test("a store picked after signing in is saved to the account, with a Buy that stayed on screen", async () => {
  useAffiliatePreferred(true);
  await answer("storeAsked", SIGNED_OUT);
  setAffiliatePreferred("manapool");
  assert.deepEqual(world.saved, []);

  forgetAccount();
  assert.equal(world.storeAsked.length, 1, "the mounted Buy won't subscribe again, so the account is asked at once");
  await answer("storeAsked", signedIn("tcgplayer"));
  assert.equal(currentPreferred(), "tcgplayer");
  setAffiliatePreferred("cardkingdom");
  assert.deepEqual(world.saved, ["cardkingdom"]);
});

test("with nothing on screen reading the store, the next reader asks", async () => {
  currentPreferred();
  await answer("storeAsked", SIGNED_OUT);
  forgetAccount();
  assert.equal(world.storeAsked.length, 0);
  setAffiliatePreferred("cardkingdom");
  assert.equal(world.storeAsked.length, 1);
  await answer("storeAsked", signedIn("manapool"));
  assert.deepEqual(world.saved, ["cardkingdom"], "a pick made before the answer wins");
});

test("an answer to a question asked before the sign-out is dropped", async () => {
  useAffiliatePreferred(true);
  forgetAccount();
  const before = currentPreferred();
  await answer("storeAsked", signedIn(before === "manapool" ? "cardkingdom" : "manapool"));
  assert.equal(currentPreferred(), before);
  await answer("storeAsked", SIGNED_OUT);
  setAffiliatePreferred("tcgplayer");
  assert.deepEqual(world.saved, []);
});

test("an account whose store couldn't be read is sent every pick, and isn't asked again", async () => {
  currentPreferred();
  await answer("storeAsked", FAILED);
  setAffiliatePreferred("manapool");
  setAffiliatePreferred("tcgplayer");
  assert.deepEqual(world.saved, ["manapool", "tcgplayer"]);
  assert.equal(world.storeAsked.length, 0);
});

test("tours that couldn't be read are asked for again by the next page, with the switch as the player left it", async () => {
  loadTours();
  setToursEnabled(false);
  await answer("toursAsked", FAILED);
  assert.equal(toursKnown(), false);
  loadTours();
  await answer("toursAsked", { ok: true, data: { account: "player-a", seen: [], on: true } });
  assert.equal(toursKnown(), true);
  assert.equal(stored.get("spellchasm:tours:enabled"), "0");
  assert.deepEqual(world.switched, [false]);
});

test("tours forget the account too, and drop what was asked before", async () => {
  loadTours();
  forgetAccount();
  await answer("toursAsked", { ok: true, data: { account: "player-a", seen: [], on: null } });
  assert.equal(toursKnown(), false);
  loadTours();
  await answer("toursAsked", { ok: true, data: { account: null, seen: [], on: null } });
  assert.equal(toursKnown(), true);
});
