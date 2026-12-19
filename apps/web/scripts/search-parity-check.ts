/**
 * Compares what the search index answers with what Postgres answers, against the real local catalog. This is the
 * check that says the index is telling the truth; `search-index-check.ts` is the one that says the app survives
 * without it.
 *
 * The values the Go service, the TypeScript client and the SQL fallback share (collection names, colour letters, the
 * 7+ bar, the type list, the loose name key) are held together by `yarn lint`; this script checks the data and the
 * logic, and nothing runs it for you. Run it after a change to how the index is built or read (a document field, a
 * filter, the ranking, `sync:typesense`) or to the Postgres function it falls back to, and after a `--rebuild`.
 *
 * Needs the local Supabase stack with a synced catalog, and a built index behind a running search API:
 *   docker compose -f ../../docker-compose.search.yml up -d
 *   yarn workspace @mtg/worker cli sync:typesense --rebuild
 *   cd apps/web && yarn tsx --env-file=.env.local scripts/search-parity-check.ts
 *
 * Against a deployment, with env files holding its Supabase URL, publishable key and the search API's URL and read
 * token. Nothing here writes, provided the env files hold no `SUPABASE_SECRET_KEY`: sections 1-3 read through
 * `fromIndex`, which opens an error ticket when the index fails and that key is set (sections 4-5 ask the index
 * directly and never do):
 *   cd apps/web && yarn tsx --env-file=.env.hosted --env-file=../worker/.env.hosted.readonly scripts/search-parity-check.ts
 */
import { CURVE_TOP_MANA_VALUE } from "@mtg/core/journey";
import { cardTypes } from "@mtg/core/scoring";
import { searchCards } from "../src/lib/server/card-search";
import { fetchCardTags } from "../src/lib/server/card-tags";
import { fetchCardsById } from "../src/lib/server/cards";
import { fromIndex, getSearchIndex, setSearchIndexForTesting } from "../src/lib/server/search-index";
import { createPublicClient } from "../src/lib/server/supabase";

const failures: string[] = [];
const check = (label: string, ok: boolean, detail: string) => {
  console.log(`${ok ? "pass" : "FAIL"}  ${label}: ${detail}`);
  if (!ok) failures.push(label);
};

/** Runs something with the index switched off, so the same code path reads Postgres. */
async function withoutIndex<T>(run: () => Promise<T>): Promise<T> {
  const index = getSearchIndex();
  setSearchIndexForTesting(null);
  try {
    return await run();
  } finally {
    setSearchIndexForTesting(index);
  }
}

/** The tiers public.search_cards ranks by: a name start, a name from inside, a typo, and a back face. */
const QUERIES = [
  "sol ring",
  "swords",
  "plowshares",
  "lightening bolt",
  "cultivat",
  "rhystic",
  "smothering",
  "counterspel",
  "esper sent",
  "doubling",
];

/** Commander keys with the most decks, whose pools are long and full of near ties. */
const BIG_KEYS = 8;
/** Commander keys with the fewest decks, whose pools are short (often every row they have). */
const SMALL_KEYS = 4;
/** Ids compared per key: a fifth of a commander page's 500-card pool, which keeps one request per key. */
const COMMANDER_TOP_CHECKED = 100;
/** Rows read past the cut-off to find the cards tied with it; a tie longer than this is reported as a difference. */
const TIE_LOOKAHEAD = 50;
/** The oldest commander keys, added to the sampled ones so the page check covers more than 20 slugs. */
const OLDEST_KEYS = 15;
/** Card slugs checked, taken from the card-row sample above. */
const CARD_SLUGS = 25;
/** Shaped like a real slug, so it reaches the index rather than being refused by the shape check. */
const MADE_UP_SLUG = "no-such-page-parity-check";

async function main() {
  const db = createPublicClient();
  if (!getSearchIndex()) {
    console.log("SEARCH_API_URL / SEARCH_API_TOKEN are not set, so there is nothing to compare against.");
    process.exitCode = 1;
    return;
  }

  // Every read path falls back to Postgres when the index does not answer, which means a check like this can pass
  // for the wrong reason — comparing Postgres with itself. Prove the index is actually answering first, with a read
  // that needs the token: /v1/health is unauthenticated and answers "ok" to a caller with no credentials at all.
  const reachable = await fromIndex("probe", async (index) => (await index.searchCards({ q: "sol", limit: 1 })).length > 0);
  if (reachable?.value !== true) {
    console.log("FAIL  the index is not answering, so there is nothing to compare. Check SEARCH_API_URL and SEARCH_API_TOKEN.");
    process.exitCode = 1;
    return;
  }
  check("the index is answering", true, "so a pass below means the two sources agree, not that both fell back");

  // 1. Search.
  //
  //    The index must not *invent* a result: its top hit has to be a card `public.search_cards` also returned. It is
  //    deliberately not asserted to be the *same* top hit. Both rank a name start above a name it is merely inside,
  //    but below that the SQL falls through similarity to `c.name` — alphabetical, in practice — where the index
  //    breaks the tie on how played the card is. Measured on the local catalog, every case where the two disagree is
  //    one where that is plainly better: "rhystic" gives Rhystic Study rather than Rhystic Cave, "doubling" gives
  //    Doubling Season rather than Doubling Chant, and a typo'd "lightening bolt" gives Lightning Bolt rather than
  //    the double-faced card whose back is Lightning Bolt.
  for (const q of QUERIES) {
    const [{ cards: indexed }, { cards: postgres }] = [
      await searchCards(db, { q, limit: 8 }),
      await withoutIndex(() => searchCards(db, { q, limit: 8 })),
    ];
    const top = indexed[0];
    const known = top !== undefined && postgres.some((p) => p.id === top.id);
    const overlap = indexed.filter((c) => postgres.some((p) => p.id === c.id)).length;
    const order =
      top?.name === postgres[0]?.name
        ? "same top hit"
        : `top hit ${top?.name ?? "(none)"} where the database gives ${postgres[0]?.name ?? "(none)"}`;
    check(`search "${q}"`, known && overlap > 0, `${order}, ${overlap}/${indexed.length} shared`);
  }

  // The commander picker filters the same pool down to cards that can actually lead a deck.
  {
    const { cards: commanders } = await searchCards(db, { q: "atraxa", commanderEligible: true, limit: 5 });
    const { cards: fromDb } = await withoutIndex(() => searchCards(db, { q: "atraxa", commanderEligible: true, limit: 5 }));
    const sameSet = commanders.length === fromDb.length && commanders.every((c) => fromDb.some((d) => d.id === c.id));
    check(
      "commander-only search returns the same cards",
      sameSet,
      `${commanders.length} commander(s): ${commanders.map((c) => c.name).join(", ")}`,
    );
  }

  // 1b. The deckbuilder's search, which moved off Postgres once the documents gained a card-type field (now `card_types`).
  //
  //     What is asserted is the *filtering*, not the order. Both sides rank by play rate and break ties on the name,
  //     but they collate names differently, so with an empty corpus — every rate 0, the tiebreak deciding everything —
  //     the two walk the catalog in slightly different orders. What must never differ is which cards are eligible:
  //     a card outside the deck's colours, of the wrong type or in the wrong mana bar is a wrong answer either way.
  {
    const FILTERED: { label: string; input: Parameters<typeof searchCards>[1] }[] = [
      { label: "browse WB", input: { q: "", colorIdentity: "WB", limit: 50 } },
      { label: "browse WB creatures", input: { q: "", colorIdentity: "WB", cardTypes: ["creature"], limit: 50 } },
      { label: "browse WB lands", input: { q: "", colorIdentity: "WB", cardTypes: ["land"], limit: 50 } },
      { label: "browse WB artifact creatures", input: { q: "", colorIdentity: "WB", cardTypes: ["artifact", "creature"], limit: 50 } },
      { label: "browse colourless", input: { q: "", colorIdentity: "", limit: 50 } },
      { label: "browse WB mana value 3", input: { q: "", colorIdentity: "WB", manaValues: [3], limit: 50 } },
      { label: "browse WB mana value 7+", input: { q: "", colorIdentity: "WB", manaValues: [7], limit: 50 } },
      { label: "browse WB mana value 1 or 4", input: { q: "", colorIdentity: "WB", manaValues: [1, 4], limit: 50 } },
      { label: "name within WB", input: { q: "angel", colorIdentity: "WB", limit: 50 } },
    ];
    for (const { label, input } of FILTERED) {
      const { cards, source } = await searchCards(db, input);
      const wrongColor = cards.filter((c) =>
        [..."WUBRG"].some((l) => !(input.colorIdentity ?? "WUBRG").includes(l) && c.colorIdentity.includes(l)),
      );
      const types = input.cardTypes ?? [];
      const bars = input.manaValues ?? [];
      const wrongType = cards.filter((c) => !types.every((t) => cardTypes(c.typeLine).includes(t)));
      const wrongMana =
        bars.length === 0 ? [] : cards.filter((c) => !bars.includes(Math.min(CURVE_TOP_MANA_VALUE, Math.floor(c.manaValue))));
      const bad = wrongColor.length + wrongType.length + wrongMana.length;
      check(
        `filtered search "${label}"`,
        source === "index-filtered" && cards.length > 0 && bad === 0,
        `${cards.length} from ${source}${bad === 0 ? ", every one within the filters" : `, ${bad} outside them (first: ${(wrongColor[0] ?? wrongType[0] ?? wrongMana[0])?.name})`}`,
      );
    }

    // "More cards" walks forward by a page. Pages that repeat or skip a card mean the sort is not total.
    const pages = await Promise.all(
      [0, 50, 100].map((offset) => searchCards(db, { q: "", colorIdentity: "WB", cardTypes: ["creature"], limit: 50, offset })),
    );
    const names = pages.flatMap((p) => p.cards.map((c) => c.name));
    check(
      "paging is disjoint",
      new Set(names).size === names.length,
      `${names.length} cards over 3 pages, ${new Set(names).size} distinct`,
    );

    // The regression that made infix necessary: Typesense matches whole tokens, so without it "bolt" stops at
    // Guiding Bolt and never reaches General Thunderbolt Ross, which Postgres's `%bolt%` always found.
    const { cards: midWord } = await searchCards(db, { q: "thunderbolt", limit: 8 });
    const { cards: inside } = await searchCards(db, { q: "underbolt", limit: 8 });
    check(
      "a name matches from inside a word",
      inside.length > 0 && midWord.length > 0,
      `"underbolt" gives ${inside.length} result(s): ${
        inside
          .slice(0, 3)
          .map((c) => c.name)
          .join(", ") || "(none)"
      }`,
    );
  }

  // 2. Card rows: a document must rebuild a row byte for byte, or something downstream is reading a different card.
  const { data: sample, error } = await db.from("cards").select("id").is("deleted_at", null).limit(500);
  if (error) throw new Error(error.message);
  const ids = sample.map((r) => r.id);
  const [fromIndexRows, fromDb] = [await fetchCardsById(db, ids), await withoutIndex(() => fetchCardsById(db, ids))];
  const mismatched = ids.filter((id) => JSON.stringify(fromIndexRows.get(id)) !== JSON.stringify(fromDb.get(id)));
  check(
    "card rows are identical",
    mismatched.length === 0,
    `${ids.length - mismatched.length}/${ids.length} identical${mismatched.length ? `, first difference on card ${mismatched[0]}` : ""}`,
  );

  // 3. Functional tags, including the two-step walk up the hierarchy and the depth each tag was reached at.
  const tagIds = ids.slice(0, 100);
  const [tagsIndexed, tagsDb] = [await fetchCardTags(db, tagIds), await withoutIndex(() => fetchCardTags(db, tagIds))];
  const key = (rows: Awaited<ReturnType<typeof fetchCardTags>>) =>
    new Map(
      rows.map((r) => [
        r.cardId,
        [...r.tags]
          .map((t) => `${t.id}@${t.depth}`)
          .sort()
          .join(","),
      ]),
    );
  const [a, b] = [key(tagsIndexed), key(tagsDb)];
  const tagMismatch = [...b].filter(([id, value]) => a.get(id) !== value);
  check(
    "functional tags agree",
    tagMismatch.length === 0 && a.size === b.size,
    `${b.size} cards with tags${tagMismatch.length ? `, first difference on card ${tagMismatch[0]?.[0]}` : ""}`,
  );

  // The two sections below ask the index client directly rather than through `fromIndex`: a failed call is a FAIL
  // here, never a quiet fall back to Postgres (and never an error ticket on the deploy being checked).
  const index = getSearchIndex();
  if (!index) throw new Error("the index went away mid-run");

  // 4. commander_cards: a commander page's ranking pool. For each key, the index's top ids must be the same set as
  //    Postgres's top ids by `inclusion_shrunk`. Cards tied at the cut-off value can fall either side of it on either
  //    source, so that tie group is left out of both sides.
  const [{ data: biggest, error: bigErr }, { data: smallest, error: smallErr }] = await Promise.all([
    db.from("commander_stats").select("commander_key_id, deck_count").order("deck_count", { ascending: false }).limit(BIG_KEYS),
    db.from("commander_stats").select("commander_key_id, deck_count").order("deck_count", { ascending: true }).limit(SMALL_KEYS),
  ]);
  if (bigErr ?? smallErr) throw new Error((bigErr ?? smallErr)!.message);
  const sampledKeys = [...biggest, ...smallest];
  check("commander keys sampled", sampledKeys.length > 0, `${sampledKeys.length} keys from commander_stats`);
  for (const { commander_key_id: keyId, deck_count: decks } of sampledKeys) {
    const label = `commander cards for key ${keyId} (${decks} deck${decks === 1 ? "" : "s"})`;
    // Read past the cut-off so the rows tied with it are in hand. The column is `real`, so the tie group is found by
    // comparing the values as returned, never by an equality filter that has to round-trip a float.
    const { data: rows, error: topErr } = await db
      .from("commander_card_stats")
      .select("card_id, inclusion_shrunk")
      .eq("commander_key_id", keyId)
      .order("inclusion_shrunk", { ascending: false })
      .limit(COMMANDER_TOP_CHECKED + TIE_LOOKAHEAD);
    if (topErr) throw new Error(topErr.message);
    const top = rows.slice(0, COMMANDER_TOP_CHECKED);
    const last = top.at(-1);
    if (!last) {
      check(label, false, "Postgres has no commander_card_stats rows for it");
      continue;
    }
    // A key with more rows than are compared has a cut through some value; a key with fewer is compared whole.
    const cut = rows.length > COMMANDER_TOP_CHECKED;
    const tied = new Set(cut ? rows.filter((r) => r.inclusion_shrunk === last.inclusion_shrunk).map((r) => r.card_id) : []);
    const expected = new Set(top.filter((r) => !tied.has(r.card_id)).map((r) => r.card_id));

    let indexed: number[];
    try {
      indexed = await index.commanderCardsTop({ keyIds: [keyId], limit: COMMANDER_TOP_CHECKED });
    } catch (err) {
      check(label, false, `the index failed: ${err instanceof Error ? err.message : String(err)}`);
      continue;
    }
    const got = indexed.filter((id) => !tied.has(id));
    const extra = got.filter((id) => !expected.has(id));
    const missing = [...expected].filter((id) => !got.includes(id));
    check(
      label,
      expected.size > 0 && extra.length === 0 && missing.length === 0,
      `${expected.size - missing.length}/${expected.size} agreed outside a tie group of ${tied.size}` +
        (extra.length + missing.length === 0
          ? ""
          : `; first difference: ${extra.length ? `index has card ${extra[0]}` : `index lacks card ${missing[0]}`}`),
    );
  }

  // 5. Page existence, which the proxy asks on every card and commander page view. Every real slug must be a hit (a
  //    miss costs a database query per view), and a slug no page has must be a miss (a hit would serve a page that
  //    then has nothing to show).
  const { data: keyRows, error: keyErr } = await db
    .from("commander_keys")
    .select("id, slug")
    .in(
      "id",
      sampledKeys.map((k) => k.commander_key_id),
    );
  if (keyErr) throw new Error(keyErr.message);
  const { data: oldestKeys, error: oldErr } = await db.from("commander_keys").select("id, slug").order("id").limit(OLDEST_KEYS);
  if (oldErr) throw new Error(oldErr.message);
  const { data: cardSlugs, error: slugErr } = await db
    .from("cards")
    .select("slug")
    .in("id", ids.slice(0, CARD_SLUGS))
    .is("deleted_at", null);
  if (slugErr) throw new Error(slugErr.message);

  const pages: { kind: "card" | "commander"; slugs: string[] }[] = [
    { kind: "commander", slugs: [...new Set([...keyRows, ...oldestKeys].map((k) => k.slug))] },
    { kind: "card", slugs: cardSlugs.map((c) => c.slug) },
  ];
  for (const { kind, slugs } of pages) {
    const answers = await Promise.all(slugs.map(async (slug) => ({ slug, exists: await index.pageExists(kind, slug).catch(() => false) })));
    const misses = answers.filter((a) => !a.exists);
    check(
      `${kind} pages exist`,
      slugs.length > 0 && misses.length === 0,
      `${slugs.length - misses.length}/${slugs.length} slugs found${misses.length ? `, first miss: ${misses[0]?.slug}` : ""}`,
    );
    let phantom: boolean;
    try {
      phantom = await index.pageExists(kind, MADE_UP_SLUG);
    } catch (err) {
      check(`a made-up ${kind} page does not`, false, `the index failed: ${err instanceof Error ? err.message : String(err)}`);
      continue;
    }
    check(`a made-up ${kind} page does not`, !phantom, phantom ? `the index says "${MADE_UP_SLUG}" exists` : `"${MADE_UP_SLUG}" is a miss`);
  }

  console.log(failures.length === 0 ? "\nAll checks passed." : `\n${failures.length} check(s) FAILED: ${failures.join(", ")}`);
  process.exitCode = failures.length === 0 ? 0 : 1;
}

void main();
