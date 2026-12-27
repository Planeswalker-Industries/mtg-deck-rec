// What a recommendation request is priced at (v64, `src/lib/server/pricing.ts`): a store's whole list, read once and
// kept, and TCGplayer's prices when it can't be read. Runs with `node --test` (apps/web has no vitest): Node strips the
// types, and the hooks below find the files and stand in for the error log, which needs Next and a database.
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { beforeEach, mock, test } from "node:test";

/** What the stubbed error log records. */
const logged = (globalThis.pricingLogged = []);

registerHooks({
  resolve(specifier, context, next) {
    if (specifier === "./error-log") {
      const stub = `export const logError = (entry) => globalThis.pricingLogged.push(entry);`;
      return { url: `data:text/javascript,${encodeURIComponent(stub)}`, shortCircuit: true };
    }
    if (!/^(\.|file:)/.test(specifier)) return next(specifier, context);
    // The sources leave the extension off.
    for (const ending of ["", ".ts", "/index.ts"]) {
      try {
        return next(specifier + ending, context);
      } catch {
        // Try the next ending.
      }
    }
    return next(specifier, context);
  },
});

const { loadPricing } = await import("./src/lib/server/pricing.ts");
const { clearConfigCache } = await import("./src/lib/server/config-cache.ts");

const AS_OF = "2026-12-26T06:00:00Z";
const card = (id, usd) => ({ id, price: { usd, finish: "nonfoil", asOf: "2026-12-26T00:00:00Z", source: "scryfall" } });

/** A database whose one function answers from `answers`, in turn. */
function database(...answers) {
  const calls = [];
  return {
    calls,
    rpc(name, args) {
      calls.push([name, args]);
      return Promise.resolve(answers[Math.min(calls.length, answers.length) - 1]);
    },
  };
}
const list = { data: [{ as_of: AS_OF, ids: [1], cents: [450] }], error: null };
const missing = { data: null, error: { message: "Could not find the function public.serving_store_price_map" } };

beforeEach(() => {
  clearConfigCache();
  logged.length = 0;
});

test("without a store nothing is read and every card keeps its price", async () => {
  const db = database(list);
  const read = card(1, 2);
  assert.equal((await loadPricing(db, undefined)).card(read), read);
  assert.deepEqual(db.calls, []);
});

test("a store's list is read once, and prices the cards it lists", async () => {
  const db = database(list);
  const [first, second] = await Promise.all([loadPricing(db, "cardkingdom"), loadPricing(db, "cardkingdom")]);
  assert.equal(first.card(card(1, 2)).price.usd, 4.5);
  assert.equal(first.card(card(1, 2)).price.source, "cardkingdom");
  assert.equal(second.card(card(2, 3)).price.usd, 3);
  await loadPricing(db, "cardkingdom");
  assert.deepEqual(db.calls, [["serving_store_price_map", { p_store: "cardkingdom" }]]);
});

test("a list that can't be read leaves TCGplayer's prices, with one warning, and is read again a minute later", async () => {
  mock.timers.enable({ apis: ["Date"], now: Date.parse(AS_OF) });
  const db = database(missing, list);
  const read = card(1, 2);
  const [first, second] = await Promise.all([loadPricing(db, "manapool"), loadPricing(db, "manapool")]);
  assert.equal(first.card(read), read);
  assert.equal(second.card(read), read);
  assert.equal((await loadPricing(db, "manapool")).card(read), read);
  assert.equal(db.calls.length, 1);
  assert.deepEqual(
    logged.map((entry) => [entry.area, entry.level]),
    [["recs.storePrices", "warning"]],
  );
  mock.timers.tick(61_000);
  assert.equal((await loadPricing(db, "manapool")).card(read).price.usd, 4.5);
  mock.timers.reset();
});
