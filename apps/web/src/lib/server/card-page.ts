import type { CardDetail, CardSummary, CommanderLegality, RecContext, SwapResult, TagId, TagRef } from "@mtg/core/contract";
import { rankSwaps } from "@mtg/core/scoring";
import { toFaces } from "./card-rules";
import { fetchCardsById, toCardSummary } from "./cards";
import { loadCorpusConfig } from "./corpus";
import { indexedByDecks } from "./indexing";
import { loadSwapPool } from "./recs";
import { loadScoringConfig } from "./scoring-config";
import type { PublicClient } from "./supabase";
import { loadTcgplayerProductIds } from "./tcgplayer-products";
import { RECS_ATTEMPTS, RECS_RETRY_DELAYS_MS } from "@/lib/constants";

/** Similar cards a card page shows: two rows of six on a wide screen. The page's loading grid shows as many backs. */
export const CARD_PAGE_ALTERNATIVES = 12;
const ALTERNATIVE_POOL = 120;
const PLAYED_WITH = 12;

/** A card page has no deck: alternatives are for any deck in the card's colors, Game Changers included. */
const NO_DECK: RecContext = {
  deck: { commanders: [], cards: [] },
  bracket: 3,
  bracketSource: "inferred",
  includeGameChangers: true,
  ownership: null,
};

export interface CardPageCommander {
  slug: string;
  commanders: CardSummary[];
  decksWith: number;
  /** The commander's decks that could have run the card (updated since it came out). */
  deckCount: number;
  inclusionRate: number;
}

export interface CardPageData {
  card: CardDetail;
  /** The card's color identity as a bit mask, for its alternatives (`loadCardAlternatives`). */
  identityMask: number;
  /** Commanders whose decks run the card most, as a share of their decks that could have. */
  playedWith: CardPageCommander[];
  /** The card's own commander page, when it leads decks in the corpus. */
  commanderSlug: string | null;
  /** Artist of the printing the images come from, for crediting art shown as a backdrop. */
  artist: string | null;
  /**
   * TCGplayer product of the cheapest printing (its etched product when the etched finish is cheapest), by card id. A
   * card missing here links a TCGplayer search instead.
   */
  tcgplayerProductIds: Record<number, number>;
  /** Whether the page asks to be indexed: the card is in enough corpus decks (`indexedByDecks`). */
  indexed: boolean;
}

/** A card page's Similar cards, read apart from the rest of the page so a slow read never holds up the card. */
export interface CardAlternatives {
  /** Cards that do the same job in the card's own colors. */
  alternatives: SwapResult;
  /** As `CardPageData.tcgplayerProductIds`, for the alternatives. */
  tcgplayerProductIds: Record<number, number>;
}

/** Data for a public card page. Null when the slug isn't a card in the catalog. */
export async function loadCardPage(db: PublicClient, slug: string): Promise<CardPageData | null> {
  const { data: found, error } = await db
    .from("cards")
    .select("id, oracle_text, layout, card_faces, scryfall_uri")
    .eq("slug", slug)
    .is("deleted_at", null)
    .maybeSingle();
  if (error) throw new Error(`Loading card failed: ${error.message}`);
  if (!found) return null;

  const [rows, tagsResult, corpusConfig, keyResult, globalResult] = await Promise.all([
    fetchCardsById(db, [found.id]),
    db.rpc("card_functional_tags", { p_card_id: found.id }),
    loadCorpusConfig(db),
    db.from("commander_keys").select("id").eq("slug", slug).is("commander_2", null).maybeSingle(),
    db.from("card_global_stats").select("decks_with").eq("card_id", found.id).maybeSingle(),
  ]);
  if (tagsResult.error) throw new Error(`Loading card tags failed: ${tagsResult.error.message}`);
  if (keyResult.error) throw new Error(`Loading commander key failed: ${keyResult.error.message}`);
  if (globalResult.error) throw new Error(`Loading card stats failed: ${globalResult.error.message}`);
  const row = rows.get(found.id);
  if (!row) return null;

  const { minDecks } = corpusConfig.settings;
  const [topResult, keyStats] = await Promise.all([
    db.rpc("card_top_commanders", { p_card_id: row.id, p_min_decks: minDecks, p_limit: PLAYED_WITH }),
    keyResult.data
      ? db.from("commander_stats").select("deck_count").eq("commander_key_id", keyResult.data.id).maybeSingle()
      : Promise.resolve({ data: null, error: null }),
  ]);
  if (topResult.error) throw new Error(`Loading commanders for card failed: ${topResult.error.message}`);
  if (keyStats.error) throw new Error(`Loading commander stats failed: ${keyStats.error.message}`);

  const topRows = topResult.data ?? [];
  const commanderRows = await fetchCardsById(
    db,
    topRows.flatMap((r) => (r.commander_2 === null ? [r.commander_1] : [r.commander_1, r.commander_2])),
  );
  const playedWith = topRows.flatMap((r): CardPageCommander[] => {
    const ids = r.commander_2 === null ? [r.commander_1] : [r.commander_1, r.commander_2];
    const commanders = ids.flatMap((id) => {
      const commander = commanderRows.get(id);
      return commander ? [toCardSummary(commander)] : [];
    });
    if (commanders.length !== ids.length) return [];
    return [
      {
        slug: r.slug,
        commanders,
        decksWith: r.decks_with,
        deckCount: r.eligible_decks,
        inclusionRate: Math.round((r.decks_with / Math.max(r.eligible_decks, 1)) * 1000) / 1000,
      },
    ];
  });

  const tagRefs = (tagsResult.data ?? []).map((t): TagRef => ({ id: t.tag_id as TagId, slug: t.slug, label: t.label, depth: t.depth }));
  const summary = toCardSummary(row);
  const card: CardDetail = {
    ...summary,
    oracleText: found.oracle_text,
    layout: found.layout,
    faces: toFaces(found.card_faces),
    legalCommander: row.legal_commander as CommanderLegality,
    canBeCommander: row.can_be_commander,
    tags: tagRefs.filter((t) => t.depth === 0),
    tagAncestors: tagRefs.filter((t) => (t.depth ?? 0) > 0),
    scryfallUri: found.scryfall_uri,
  };

  const productIds = await loadTcgplayerProductIds(db, [found.id]);

  return {
    card,
    identityMask: row.color_identity,
    playedWith,
    commanderSlug: (keyStats.data?.deck_count ?? 0) > 0 ? slug : null,
    artist: row.artist,
    tcgplayerProductIds: Object.fromEntries(productIds),
    // The sitemap's rule (`loadIndexedCardSlugs`): Commander-legal or banned, in enough corpus decks.
    indexed: row.legal_commander !== "not_legal" && indexedByDecks(globalResult.data?.decks_with ?? 0, corpusConfig.settings),
  };
}

const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * The swap candidates for a card page, tried up to `RECS_ATTEMPTS` times. A crawler opening cards nobody has viewed
 * lately meets a cold database, whose first read can pass anonymous visitors' 3 s statement limit (ticket 50); the
 * next try finds the data in memory. Throws once every try has failed.
 */
async function loadAlternativePool(db: PublicClient, target: CardSummary, identityMask: number) {
  const read = () =>
    loadSwapPool(db, {
      targetCardId: target.id,
      commanderIds: [],
      includeGameChangers: true,
      excludeIds: [],
      ownedIds: null,
      poolSize: ALTERNATIVE_POOL,
      identityMask,
    });
  for (const delay of RECS_RETRY_DELAYS_MS.slice(0, RECS_ATTEMPTS - 1)) {
    try {
      return await read();
    } catch {
      await pause(delay);
    }
  }
  return read();
}

/** A card page's Similar cards: the cards that do its job in its colors, ranked as a swap with no deck. */
export async function loadCardAlternatives(db: PublicClient, target: CardSummary, identityMask: number): Promise<CardAlternatives> {
  const [pool, scoring] = await Promise.all([loadAlternativePool(db, target, identityMask), loadScoringConfig()]);
  const alternatives: SwapResult = pool
    ? rankSwaps(pool, { context: NO_DECK, limit: CARD_PAGE_ALTERNATIVES, ownedBoost: 0, scoring })
    : { mode: "collection_less", target, confidence: "none", suggestions: [], emptyReason: "NO_CANDIDATES" };
  const productIds = await loadTcgplayerProductIds(
    db,
    alternatives.suggestions.map((s) => s.card.id),
  );
  return { alternatives, tcgplayerProductIds: Object.fromEntries(productIds) };
}
