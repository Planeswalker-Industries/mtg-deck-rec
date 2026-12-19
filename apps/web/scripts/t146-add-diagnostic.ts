/**
 * Compare hosted Add through the production scoring path and two local pair ablations.
 * Load the hosted web env and the read-only database env, then pass the cached collection JSON and output directory.
 * Set T146_ADD_GATE=1 to include the candidate 1% gate. The script makes no configuration writes.
 * Once hosted `app_config.ease.enabled` is true (T125), a v4 arm runs Add with the hosted EASE settings and deck row,
 * and production is compared with it: the T125 release's production check.
 */
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createClient } from "@supabase/supabase-js";
import postgres from "postgres";
import { USER_AGENT } from "@mtg/core";
import { sessionCopies } from "@mtg/core/collection";
import { defaultIncludeGameChangers } from "@mtg/core/commander";
import type { AddResult, AddSuggestion, CardId, RecContext } from "@mtg/core/contract";
import { ADD_POOL_SIZE, byStaple, mainDeckIds, parseLearnedRanker, parseScoringConfig } from "@mtg/core/scoring";
import { getAddSuggestions, getBuild } from "../src/lib/server/recs";
import { cachedConfig, dropCachedConfig } from "../src/lib/server/config-cache";
import { loadServedAdds } from "../src/lib/server/serving";
import { createPublicClient } from "../src/lib/server/supabase";
import type { Database } from "../src/lib/server/database.types";

function withoutPairLifts() {
  return createClient<Database>(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: {
      async fetch(input, init) {
        const response = await fetch(input, init);
        if (!response.ok || !String(input).endsWith("/rpc/serving_deck_affinity")) return response;
        const payload = await response.json();
        return Response.json({ ...payload, own: [], global: [] });
      },
    },
  });
}

function ranked(result: AddResult): AddSuggestion[] {
  return result.groups.flatMap((group) => group.suggestions).sort((a, b) => b.score.total - a.score.total || byStaple(a.score, b.score));
}

const top = 15;
const apiLimit = 30;
const pct = (value: number | null) => (value === null ? "—" : `${(100 * value).toFixed(2)}%`);

async function main() {
  const [collectionsPath, outputDir] = process.argv.slice(2);
  assert(collectionsPath && outputDir, "Pass the cached collection JSON and output directory");
  const snapshot = JSON.parse(readFileSync(collectionsPath, "utf8")) as {
    collections: Array<{ name: string; cardIds: CardId[]; quantities?: number[] }>;
  };
  const binder = snapshot.collections.find((entry) => entry.name === "manabox");
  assert(binder, "ManaBox collection not found");
  const ownership = {
    kind: "session" as const,
    catalogEpoch: "t146-diagnostic",
    ownedCardIds: binder.cardIds,
    quantities: binder.quantities ?? binder.cardIds.map(() => 1),
  };
  const collection = sessionCopies(ownership);
  assert(collection);
  const db = createPublicClient();
  assert(process.env.DATABASE_URL, "Load the hosted read-only database environment");
  const sql = postgres(process.env.DATABASE_URL, { max: 1, prepare: false, ssl: "require" });
  const appConfig = await sql<{ key: string; value: unknown }[]>`
    select key, value from public.app_config where key in ('scoring', 'learned_ranker', 'learned_ranker_deck', 'ease')
  `.finally(() => sql.end());
  const values = new Map(appConfig.map((row) => [row.key, row.value]));
  const scoring = values.get("scoring");
  const learned = parseLearnedRanker(values.get("learned_ranker"));
  assert(scoring && typeof scoring === "object", "Hosted scoring row is missing");
  const config = parseScoringConfig({ ...scoring, learned });
  const deckRow = parseLearnedRanker(values.get("learned_ranker_deck"));
  const deckModel = deckRow?.version ?? null;
  const gate = process.env.T146_ADD_GATE === "1";
  const easeRow = values.get("ease");
  const easeOn = Boolean(easeRow && typeof easeRow === "object" && "enabled" in easeRow && easeRow.enabled === true);
  // This diagnostic compares the T146 v2 arms, even after the deck ranker is enabled.
  const cacheBaseline = (scoring: typeof config) =>
    cachedConfig("scoring", async () => ({ scoring, ease: undefined, deckLearned: undefined }));
  await cacheBaseline(config);
  const model = config.learned?.version ?? null;
  process.stderr.write(`Hosted learned_ranker version: ${model}; learned_ranker_deck version: ${deckModel}\n`);
  if (deckRow?.version === 4) process.stderr.write(`V4 provenance: ${deckRow.fittedOn}; ${JSON.stringify(deckRow.ease)}\n`);
  const noPairsDb = withoutPairLifts();
  const targetNames = ["Gwen Stacy // Ghost-Spider", "Rin and Seri, Inseparable"];
  const { data: commanders, error } = await db.from("cards").select("id, name").in("name", targetNames);
  if (error) throw new Error(error.message);
  assert.equal(commanders?.length, targetNames.length, "Both commanders must resolve");
  const markdown = [
    "# T146 hosted Add comparison",
    "",
    `Hosted default learned ranker: v${model}. Separate learned_ranker_deck row: ${deckModel === null ? "absent" : `v${deckModel}`}. Corpus bracket matching: ${config.corpus.bandMatched}. ManaBox: ${binder.cardIds.length} distinct cards.`,
    "",
    "Each fixture was built with the hosted pool and settings at bracket 3, in owned-only mode. The Add comparison uses the same built cards, including the mana base, and the same hosted pair neighbours in both arms. The comparison arm replaces only the own and global lift rows with empty arrays, leaving card weights and all other signals in place.",
    "Ranks are global descending Add scores with the journey's staple tie-break. These score ranks use all category results and hold mana-base priority aside. A bracket 3+ play rate is the observed count divided by the commander deck count across the mid, high and cEDH bands. A card absent from the commander stats contributes zero observed decks.",
    "The set is the earliest dated English paper printing in the hosted catalogue.",
    easeOn
      ? "EASE is on: production's Add reads the v4 deck row, and the v4 arm runs that path locally on hosted data. Other rank in the v4 table is the card's v2 rank."
      : "The v4 row is stored separately and the live Add path reads the default v2 row.",
  ];
  const fixtures = [];
  for (const name of targetNames) {
    const commander = commanders.find((row) => row.name === name);
    assert(commander);
    const bracket = 3;
    const context: RecContext = {
      deck: { commanders: [commander.id as CardId], cards: [] },
      bracket,
      bracketSource: "user",
      includeGameChangers: defaultIncludeGameChangers(bracket),
      ownership,
      ownershipMode: "only",
    };
    const build = await getBuild(db, { context, collection });
    const deck = [...build.groups.flatMap((group) => group.cards).map((pick) => ({ card: pick.card, quantity: 1 })), ...build.basics];
    context.deck.cards = deck.map(({ card, quantity }) => ({ cardId: card.id, quantity, section: "main" }));
    const mainIds = mainDeckIds(context);
    const response = await Promise.all([
      getAddSuggestions(db, { context, collection, limitPerCategory: Number.MAX_SAFE_INTEGER }),
      getAddSuggestions(noPairsDb, { context, collection, limitPerCategory: Number.MAX_SAFE_INTEGER }),
      loadServedAdds(db, {
        commanderIds: context.deck.commanders,
        mainIds,
        exclude: [...new Set([...context.deck.commanders, ...mainIds])],
        allowGameChangers: context.includeGameChangers,
        owned: binder.cardIds,
        limit: ADD_POOL_SIZE,
      }),
      fetch("https://www.spellchasm.com/api/recs/add", {
        method: "POST",
        headers: { "content-type": "application/json", "user-agent": USER_AGENT },
        body: JSON.stringify({ context, limitPerCategory: apiLimit }),
      })
        .then(async (res) => ({ status: res.status, body: (await res.json()) as { ok: boolean; data?: AddResult; error?: unknown } }))
        .catch((exception: unknown) => ({ status: 0, body: { ok: false, error: String(exception) } })),
    ]);
    const [withPairs, withoutPairs, served, api] = response;
    const live = ranked(withPairs);
    const off = ranked(withoutPairs);
    assert(live.length >= top && off.length >= top, `${name} has too few candidates`);
    assert(
      off.every((item) => !item.pairedWith?.length),
      "The pair-ablation arm still has pair explanations",
    );
    assert.deepEqual(live.map((item) => item.card.id).sort(), off.map((item) => item.card.id).sort());
    // The arm production serves: v4 once EASE is on (a silent fallback to v2 would show as v4Moved false).
    const v4 = easeOn
      ? await (async () => {
          dropCachedConfig("scoring");
          await cachedConfig("scoring", async () => ({ scoring: config, ease: easeRow, deckLearned: values.get("learned_ranker_deck") }));
          try {
            return ranked(await getAddSuggestions(db, { context, collection, limitPerCategory: Number.MAX_SAFE_INTEGER }));
          } finally {
            dropCachedConfig("scoring");
            await cacheBaseline(config);
          }
        })()
      : null;
    const v4Moved = v4
      ? v4.slice(0, top).some((item, i) => item.card.id !== live[i]?.card.id || item.score.total !== live[i]?.score.total)
      : null;
    const expected = v4 ?? live;
    const hosted = "data" in api.body && api.body.data ? ranked(api.body.data) : [];
    const onlineParity =
      hosted.length > 0 &&
      hosted.slice(0, top).every((item, i) => item.card.id === expected[i]?.card.id && item.score.total === expected[i]?.score.total);
    const gated = gate
      ? await (async () => {
          const gatedConfig = parseScoringConfig({
            ...config,
            affinity: { ...config.affinity, addPairGatePlayedMin: 0.01 },
          });
          assert.equal(gatedConfig.affinity.addPairGatePlayedMin, 0.01, "Candidate switch did not load");
          dropCachedConfig("scoring");
          await cacheBaseline(gatedConfig);
          try {
            return ranked(await getAddSuggestions(db, { context, collection, limitPerCategory: Number.MAX_SAFE_INTEGER }));
          } finally {
            dropCachedConfig("scoring");
            await cacheBaseline(config);
          }
        })()
      : null;
    const bands = served.corpus.bandDeckCounts;
    const denominator = bands?.slice(1).reduce((sum, count) => sum + count, 0) ?? 0;
    assert(denominator > 0, `${name} lacks bracket 3+ deck counts`);
    const names = new Map(deck.map(({ card }) => [card.id, card.name]));
    if (gated) assert(gated.length >= top, "The gate arm has too few candidates");
    const gateRank = (id: CardId) => (gated ? gated.findIndex((item) => item.card.id === id) + 1 || null : null);
    const ids = [...new Set([live, off, gated ?? [], v4 ?? []].flatMap((arm) => arm.slice(0, top).map((item) => item.card.id)))];
    const [stats, prints] = await Promise.all([
      db.from("commander_card_stats").select("card_id, band_decks_with").eq("commander_key_id", served.corpus.keyId!).in("card_id", ids),
      db
        .from("printings")
        .select("card_id, set_code, released_at")
        .in("card_id", ids)
        .eq("lang", "en")
        .eq("is_digital", false)
        .is("deleted_at", null)
        .order("released_at", { ascending: true, nullsFirst: false })
        .order("set_code"),
    ]);
    if (stats.error) throw new Error(stats.error.message);
    if (prints.error) throw new Error(prints.error.message);
    const statsByCard = new Map(stats.data.map((row) => [row.card_id, row.band_decks_with]));
    const setByCard = new Map<number, string>();
    for (const print of prints.data) {
      if (!setByCard.has(print.card_id)) setByCard.set(print.card_id, print.set_code);
    }
    const rows = (current: AddSuggestion[], other: AddSuggestion[], paired: AddSuggestion[]) =>
      current.slice(0, top).map((suggestion, index) => {
        const id = suggestion.card.id;
        const otherRank = other.findIndex((item) => item.card.id === id) + 1;
        const bandsWith = statsByCard.get(id);
        const numerator = bandsWith === undefined ? 0 : (bandsWith?.slice(1).reduce((sum, count) => sum + count, 0) ?? null);
        return {
          rank: index + 1,
          card: suggestion.card.name,
          cardId: id,
          set: setByCard.get(id) ?? null,
          score: suggestion.score.total,
          otherRank,
          gateRank: gateRank(id),
          decksWith: numerator,
          playRate: numerator === null ? null : numerator / denominator,
          pairedWith: paired.find((item) => item.card.id === id)?.pairedWith?.map((partner) => names.get(partner) ?? String(partner)) ?? [],
        };
      });
    const liveRows = rows(live, off, live);
    const offRows = rows(off, live, live);
    const gateRows = gated ? rows(gated, live, gated) : null;
    const v4Rows = v4 ? rows(v4, live, v4) : null;
    markdown.push(
      "",
      `## ${name}`,
      "",
      `${denominator} bracket 3+ corpus decks. The build has ${deck.reduce((count, entry) => count + entry.quantity, 0)} main-deck cards and ${build.feasibility.open} open slots. Each arm has ${live.length} eligible owned candidates.`,
      `Production API HTTP ${api.status}. Top ${top} IDs and scores match the same serving path (${v4 ? "v4 arm" : "v2"}) run against hosted data: ${onlineParity}.`,
      ...(v4 ? [`The v4 arm's top ${top} differs from v2 (EASE read, no silent fallback): ${v4Moved}.`] : []),
      ...(gateRows
        ? [
            "The local candidate applies the 1% bracket 3+ threshold to both endpoints of both pair sources. The gate ranking column refers to that candidate.",
          ]
        : []),
    );
    for (const [title, items] of [
      ["Hosted pair scores", liveRows],
      ["Without pair scores", offRows],
      ["Candidate 1% bracket 3+ pair gate", gateRows],
      ["v4 deck row with EASE", v4Rows],
    ] as const) {
      if (!items) continue;
      markdown.push(
        "",
        `### ${title}`,
        "",
        "| Rank | Card | Set | Score | Other rank | Gate rank | B3+ decks with | B3+ play | Strongest held partners |",
        "| ---: | --- | --- | ---: | ---: | ---: | ---: | ---: | --- |",
        ...items.map(
          (row) =>
            `| ${row.rank} | ${row.card} | ${row.set ?? "—"} | ${row.score.toFixed(3)} | ${row.otherRank || "—"} | ${row.gateRank ?? "—"} | ${row.decksWith ?? "—"} | ${pct(row.playRate)} | ${row.pairedWith.join(", ")} |`,
        ),
      );
    }
    const tracked =
      name === targetNames[0]
        ? ["Web Up", "Whoosh!", "Doc Ock, Sinister Scientist", "Beetle, Legacy Criminal"].map((card) => {
            const position = (arm: AddSuggestion[]) => arm.findIndex((item) => item.card.name === card) + 1 || null;
            return { card, live: position(live), off: position(off), gated: gated ? position(gated) : null };
          })
        : [];
    if (tracked.length) {
      markdown.push(
        "",
        "### Original T146 cards",
        "",
        "A dash means the card was absent from the ranked suggestions or the arm was skipped.",
        "",
        "| Card | Live | Without pairs | Gated |",
        "| --- | ---: | ---: | ---: |",
        ...tracked.map((row) => [row.card, row.live, row.off, row.gated].map((v) => v ?? "-").join(" | ")),
      );
    }
    fixtures.push({
      tracked,
      name,
      context: { ...context, ownership: undefined },
      bands,
      model,
      apiStatus: api.status,
      onlineParity,
      v4Moved,
      apiError: api.body.error,
      liveRows,
      offRows,
      gateRows,
      v4Rows,
    });
    process.stderr.write(
      `${name}: ${live.length} owned candidates, online comparison (${v4 ? "v4" : "v2"}) ${onlineParity}, lead: ${live[0]?.card.name}\n`,
    );
    writeFileSync(join(outputDir, "hosted-add.json"), JSON.stringify(fixtures, null, 2));
    writeFileSync(join(outputDir, "hosted-add.md"), markdown.join("\n") + "\n");
  }
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
