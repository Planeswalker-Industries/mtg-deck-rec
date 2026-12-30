// What a link naming a commander reads (Build's, the collection import's): the commanders, and never the 500 cards their
// page ranks. Runs with `node --test` under tsx (apps/web has no vitest), against a database that notes what it is asked.
import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { loadCommanderCards } from "./src/lib/server/commander-page.ts";
import { clearConfigCache } from "./src/lib/server/config-cache.ts";

const CARDS = [
  { id: 1, name: "Thrasios, Triton Hero", slug: "thrasios-triton-hero", partner_kind: "partner" },
  { id: 2, name: "Tymna the Weaver", slug: "tymna-the-weaver", partner_kind: "partner" },
  { id: 3, name: "Nobody's Commander", slug: "nobodys-commander", partner_kind: null },
  { id: 4, name: "Raised by Giants", slug: "raised-by-giants", partner_kind: "background" },
].map((card) => ({ ...card, type_line: "Legendary Creature", mana_value: 2, color_identity: 0, keywords: [], legal_commander: "legal" }));
const KEYS = [
  { slug: "thrasios-triton-hero", commander_1: 1, commander_2: null },
  { slug: "thrasios-triton-hero--tymna-the-weaver", commander_1: 1, commander_2: 2 },
];

/** Answers `eq("slug")` and `in("id")`, which is all these reads filter by here, and keeps the tables and functions asked. */
function database() {
  const asked = [];
  const from = (table) => {
    asked.push(table);
    let rows = table === "commander_keys" ? KEYS : CARDS;
    const query = {
      eq: (column, value) => ((rows = column === "slug" ? rows.filter((r) => r.slug === value) : rows), query),
      in: (_column, ids) => ((rows = rows.filter((r) => ids.includes(r.id))), query),
      select: () => query,
      gt: () => query,
      is: () => query,
      maybeSingle: async () => ({ data: rows[0] ?? null, error: null }),
      then: (done) => done({ data: rows, error: null }),
    };
    return query;
  };
  const rpc = async (name) => (asked.push(name), { data: null, error: null });
  return { db: { from, rpc }, asked };
}

beforeEach(clearConfigCache);

for (const [slug, names, what] of [
  ["thrasios-triton-hero", ["Thrasios, Triton Hero"], "a commander"],
  ["thrasios-triton-hero--tymna-the-weaver", ["Thrasios, Triton Hero", "Tymna the Weaver"], "both of a pair, in their order"],
  ["nobodys-commander", ["Nobody's Commander"], "a commander no deck leads with yet"],
  ["raised-by-giants", undefined, "no Background, which can't lead alone"],
  ["not-a-commander", undefined, "nobody for an unknown name"],
]) {
  test(`a link picks ${what}, and reads no other cards`, async () => {
    const { db, asked } = database();
    const cards = await loadCommanderCards(db, slug);
    assert.deepEqual(
      cards?.map((card) => card.name),
      names,
    );
    assert.deepEqual(
      asked.filter((name) => !["commander_keys", "cards", "prices_checked_at"].includes(name)),
      [],
    );
  });
}
