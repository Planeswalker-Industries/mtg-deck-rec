// Which saved decks search engines are asked to list. Run with tsx: `deck-indexing.ts` is TypeScript.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import module from "./src/lib/deck-indexing.ts";

const { deckListed, nameFitsSearch, DECKS_LISTED_FROM } = module.default ?? module;
const deck = { name: "Lathril Elves", isPublic: true, cardCount: 100, hasCommander: true, isCopy: false, createdAt: DECKS_LISTED_FROM };

describe("deckListed", () => {
  it("lists a public, finished deck of its own", () => assert.equal(deckListed(deck), true));
  it("leaves out private, unfinished, copied and commanderless decks", () => {
    for (const change of [{ isPublic: false }, { cardCount: 99 }, { isCopy: true }, { hasCommander: false }])
      assert.equal(deckListed({ ...deck, ...change }), false, JSON.stringify(change));
  });
  it("leaves out decks saved while the page promised only a link", () => {
    assert.equal(deckListed({ ...deck, createdAt: "2026-12-29T12:00:00Z" }), false);
  });
});

describe("nameFitsSearch", () => {
  it("takes the names players give decks", () => {
    for (const name of ["Assassin's Trophy Room", "Scunthorpe Slivers", "Krenko, Mob Boss", "Bracket 3 (budget)", "Dr. Who?"])
      assert.equal(nameFitsSearch(name), true, name);
  });
  it("turns away swearing, addresses and blanks", () => {
    for (const name of ["f u c k this deck", "sh1t pile", "buy at www.example.com", "me@example.com", "  "])
      assert.equal(nameFitsSearch(name), false, name);
  });
});
