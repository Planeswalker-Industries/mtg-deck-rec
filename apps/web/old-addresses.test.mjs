// Where the deck tool's old addresses go (`src/lib/old-addresses.ts`, which `src/proxy.ts` asks). Runs with `node --test`
// (apps/web has no vitest): Node strips the types, and the hook below stands in for Next's `@/` paths.
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";

const SRC = new URL("./src/", import.meta.url);

registerHooks({
  resolve: (specifier, context, next) =>
    next(specifier.startsWith("@/") ? `${new URL(specifier.slice(2), SRC).href}.ts` : specifier, context),
});

const { movedAddress } = await import("./src/lib/old-addresses.ts");

/** Every address the site has handed out, and what is said of it: `permanent`, `temporary`, or null where it stays. */
const CASES = [
  // The one page the tool was.
  ["/deck", "/upgrade", "permanent"],
  ["/deck?commander=krenko-mob-boss", "/upgrade?commander=krenko-mob-boss", "permanent"],
  ["/deck?start=build", "/build", "permanent"],
  ["/deck?start=build&commander=liesa&collection=on", "/build?commander=liesa&collection=on", "permanent"],
  ["/deck?deck=abc12345", "/upgrade/deck?deck=abc12345", "temporary"],
  ["/deck?resume=round", "/upgrade?resume=round", "temporary"],
  ["/deck?resume=save", "/upgrade?resume=save", "temporary"],
  ["/deck?resume=deck&start=save", "/upgrade/deck?resume=deck&start=save", "temporary"],
  ["/deck?resume=build&start=save", "/build/deck?start=save", "temporary"],
  // Build and Upgrade, while each was the form and the deck.
  ["/build?resume=build", "/build/deck", "temporary"],
  ["/build?resume=build&start=save", "/build/deck?start=save", "temporary"],
  ["/upgrade?resume=build", "/build/deck", "temporary"],
  ["/upgrade?resume=deck", "/upgrade/deck?resume=deck", "temporary"],
  ["/upgrade?resume=deck&start=save", "/upgrade/deck?resume=deck&start=save", "temporary"],
  ["/upgrade?deck=abc12345", "/upgrade/deck?deck=abc12345", "temporary"],
  // The forms, and what they still answer to: a sign-in email sent before the pages were apart, say.
  ["/build", null],
  ["/build?commander=liesa&collection=on&start=build", null],
  ["/upgrade", null],
  ["/upgrade?commander=krenko-mob-boss", null],
  ["/upgrade?resume=save", null],
  ["/upgrade?resume=round", null],
  // The new pages, whose addresses hold the same words.
  ["/build/deck?start=save", null],
  ["/build/deck?resume=save", null],
  ["/upgrade/deck?deck=abc12345", null],
  ["/upgrade/deck?resume=deck", null],
  ["/decks", null],
];

for (const [from, to, how] of CASES) {
  test(`${from} ${to ? `goes to ${to}` : "stays"}`, () => {
    const { pathname, search } = new URL(from, "http://localhost");
    assert.deepEqual(movedAddress(pathname, search), to && { href: to, permanent: how === "permanent" });
  });
}
