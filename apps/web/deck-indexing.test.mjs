// Which saved decks search engines are asked to list. Run with tsx: `deck-indexing.ts` is TypeScript.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import module from "./src/lib/deck-indexing.ts";
import indexingModule from "./src/lib/server/indexing.ts";
import sitemapsModule from "./src/lib/server/sitemaps.ts";

const { deckListed, nameFitsSearch, DECKS_LISTED_FROM } = module.default ?? module;
const { loadIndexedDecks } = indexingModule.default ?? indexingModule;
const { deckSitemapFiles, isDeckSitemap, DECK_SITEMAP_HEADERS, sitemapFiles } = sitemapsModule.default ?? sitemapsModule;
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
  it("takes names with dots that are no address", () => {
    for (const name of [
      "Dr.Who",
      "Vol.2 Elves",
      "S.H.I.E.L.D. Assemble",
      "Mr.Foxglove",
      "v1.2",
      "Atraxa...Infect",
      "Elves.dec",
      "St.Elmo's Fire",
      "U.S. Agent",
    ])
      assert.equal(nameFitsSearch(name), true, name);
  });
  it("turns away swearing, addresses and blanks", () => {
    for (const name of ["f u c k this deck", "sh1t pile", "buy at www.example.com", "me@example.com", "https://example", "  "])
      assert.equal(nameFitsSearch(name), false, name);
  });
  it("turns away a domain under any real ending, wherever it stands", () => {
    for (const name of [
      "example.xyz",
      "example.co.uk",
      "Elves (EXAMPLE.XYZ)",
      "deals:example.shop/elves",
      "Lathril-example.de!",
      "shop.example.com.au",
      "пример.рф",
    ])
      assert.equal(nameFitsSearch(name), false, name);
  });
});

/** The database as the sitemap asks it: the rows a visitor may read at that moment, filtered as the query says. */
const visitor = (rows) => ({
  from() {
    const tests = [];
    const query = {
      select: () => query,
      eq: (col, value) => (tests.push((row) => row[col] === value), query),
      is: (col, value) => (tests.push((row) => row[col] === value), query),
      gte: (col, value) => (tests.push((row) => Date.parse(row[col]) >= Date.parse(value)), query),
      gt: (col, value) => (tests.push((row) => row[col] > value), query),
      order: () => query,
      limit: () => query,
      then: (resolve) => resolve({ data: rows.filter((row) => tests.every((test) => test(row))), error: null }),
    };
    return query;
  },
});
const row = {
  id: "1",
  code: "abcd1234",
  name: "Lathril Elves",
  is_public: true,
  card_count: 100,
  copied_from: null,
  created_at: DECKS_LISTED_FROM,
  updated_at: "2027-02-01T00:00:00Z",
  commander: { slug: "lathril-blade-of-the-elves" },
};

describe("the saved decks' sitemap", () => {
  const paths = async (rows) => deckSitemapFiles(await loadIndexedDecks(visitor(rows))).flatMap((file) => file.entries.map((e) => e.path));

  it("lists a deck at its canonical address, and drops it on the next read once it no longer qualifies", async () => {
    assert.deepEqual(await paths([row]), ["/decks/lathril-blade-of-the-elves/abcd1234"]);
    const changes = [{ is_public: false }, { name: "example.xyz" }, { card_count: 99 }, { copied_from: "2" }, { commander: null }];
    for (const change of changes) assert.deepEqual(await paths([{ ...row, ...change }]), [], JSON.stringify(change));
    assert.deepEqual(await paths([]), [], "deleted");
  });
  it("is stored for minutes with no stale copy, so a hidden deck can't linger at the CDN", () => {
    const cache = DECK_SITEMAP_HEADERS["Cache-Control"];
    assert.ok(Number(/s-maxage=(\d+)/.exec(cache)?.[1]) <= 300, cache);
    assert.doesNotMatch(cache, /stale/);
  });
  it("is apart from the sections that are cached for days", () => {
    assert.ok(deckSitemapFiles([{ path: "/decks/x/abcd1234", lastModified: row.updated_at }]).every((file) => isDeckSitemap(file.name)));
    assert.ok(!sitemapFiles({ cards: [], commanders: [], index: [] }).some((file) => isDeckSitemap(file.name)));
  });
});
