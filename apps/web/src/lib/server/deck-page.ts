import { deckListed } from "@/lib/deck-indexing";
import type { Bracket, CardCategory, CardId, CardSummary, DeckId, DeckInput } from "@mtg/core/contract";
import { deckDiff, savedSection } from "@mtg/core/journey";
import { cardCategory } from "@mtg/core/scoring";
import { CEDH_BRACKET } from "@mtg/core/commander";
import { cardAsPrinting } from "@mtg/core/collection";
import { z } from "zod";
import { fetchCardsById, toCardSummary } from "./cards";
import { logError } from "./error-log";
import { deckPrintingKey, loadDeckCompetitive, loadDeckPrintings } from "./saved-decks";
import type { PublicClient } from "./supabase";

export interface DeckPageCard {
  card: CardSummary;
  quantity: number;
  category: CardCategory;
}

export interface DeckPageData {
  id: DeckId;
  code: string;
  /** The commander's slug, or "deck" when there is none. The path segment beside the code. */
  commanderSlug: string;
  name: string;
  isPublic: boolean;
  /** The page asks search engines to list it (`deckListed`). */
  isListed: boolean;
  isBuilt: boolean;
  isOwner: boolean;
  /** How many other players copied it, its Public lock and where it was copied from (deck_build_info). */
  build: DeckBuildInfo;
  commanders: CardSummary[];
  /** The companion kept beside the 100 (T126), apart from the groups. Null when the deck has none. */
  companion: CardSummary | null;
  /** Who painted each commander's (and the companion's) art, by card id: the hero plate's credit. Null when Scryfall names nobody. */
  artists: Record<number, string | null>;
  /** The 99, grouped by card type in the order a decklist is usually written. */
  groups: { category: CardCategory; cards: DeckPageCard[] }[];
  cardCount: number;
  bracket: Bracket | null;
  /** The Tournament (cEDH) switch (v49), read only at bracket 5. */
  competitive: boolean;
  updatedAt: string;
  /** The deck as the player first brought it, when the tool changed it before saving. Null when there is none. */
  original: DeckOriginal | null;
}

export interface DeckBuildInfo {
  /** Other players who ever copied the deck (Edit or BUILT!), once each. Never goes down. */
  builtCount: number;
  /** Another player's copy keeps the deck public: its owner can't make it private. */
  publicLocked: boolean;
  /** The other player's deck this one was copied from, while the viewer can see it. */
  copiedFrom: { code: string; slug: string; name: string } | null;
  /** It was copied from another player's deck that has since been deleted. */
  clonedFromDeleted: boolean;
}

/** What the deck page shows when deck_build_info can't be read (a preview on main's schema): nothing extra. */
const NO_BUILD_INFO: DeckBuildInfo = { builtCount: 0, publicLocked: false, copiedFrom: null, clonedFromDeleted: false };

const buildInfoSchema = z.object({
  builtCount: z.number().int().nonnegative(),
  publicLocked: z.boolean(),
  copiedFrom: z.object({ code: z.string(), slug: z.string(), name: z.string() }).nullable(),
  clonedFromDeleted: z.boolean(),
});

export interface DeckOriginal {
  deck: DeckInput;
  savedAt: string;
  /** What the saved deck has lost and gained since the original, main deck only. Both empty once it's restored. */
  out: DeckPageCard[];
  in: DeckPageCard[];
}

interface SnapshotRow {
  cardId: number;
  quantity: number;
  section: "commander" | "companion" | "main";
}

const CATEGORY_ORDER: readonly CardCategory[] = [
  "creature",
  "instant",
  "sorcery",
  "artifact",
  "enchantment",
  "planeswalker",
  "battle",
  "land",
];

/**
 * One saved deck, for its owner or for anyone when it is public.
 *
 * Returns null when the deck does not exist *or* the viewer may not see it, so a private deck is indistinguishable
 * from a missing one and its id cannot be probed. Row-level security already hides other people's private decks;
 * `viewerId` is what tells an owner's view apart from a stranger's.
 */
export async function loadDeckPage(db: PublicClient, code: string, viewerId: string | null): Promise<DeckPageData | null> {
  const { data: deck, error } = await db
    .from("decks")
    .select("id, code, user_id, name, is_public, is_built, card_count, bracket, commander_1, copied_from, created_at, updated_at")
    .eq("code", code)
    .maybeSingle();
  if (error) throw new Error(`Loading the deck failed: ${error.message}`);
  if (!deck) return null;

  const isOwner = viewerId !== null && deck.user_id === viewerId;
  if (!isOwner && !deck.is_public) return null;

  const [{ data: rows, error: cardsError }, { data: snapshot, error: snapshotError }, build, printings] = await Promise.all([
    db.from("deck_cards").select("card_id, section, quantity").eq("deck_id", deck.id),
    db.from("deck_snapshots").select("cards, created_at").eq("deck_id", deck.id).eq("kind", "original").maybeSingle(),
    loadBuildInfo(db, deck.id),
    loadDeckPrintings(db, deck.id),
  ]);
  if (cardsError) throw new Error(`Loading the deck's cards failed: ${cardsError.message}`);
  if (snapshotError) throw new Error(`Loading the deck's original failed: ${snapshotError.message}`);
  const originalRows = (snapshot?.cards ?? []) as unknown as SnapshotRow[];

  const cards = await fetchCardsById(db, [...new Set([...(rows ?? []).map((r) => r.card_id), ...originalRows.map((r) => r.cardId)])]);

  const commanders: CardSummary[] = [];
  let companion: CardSummary | null = null;
  const artists: Record<number, string | null> = {};
  const byCategory = new Map<CardCategory, DeckPageCard[]>();
  for (const row of rows ?? []) {
    const found = cards.get(row.card_id);
    if (!found) continue;
    // The art the deck was saved with (v51): its printing's images and artist, else the card's own.
    const printing = printings.get(deckPrintingKey(row.section, row.card_id));
    const card = cardAsPrinting(toCardSummary(found), printing);
    const artist = printing ? printing.artist : found.artist;
    if (row.section === "commander") {
      commanders.push(card);
      artists[card.id] = artist;
      continue;
    }
    if (row.section === "companion") {
      companion = card;
      artists[card.id] = artist;
      continue;
    }
    const category = cardCategory(card.typeLine);
    byCategory.set(category, [...(byCategory.get(category) ?? []), { card, quantity: row.quantity, category }]);
  }

  const groups = CATEGORY_ORDER.flatMap((category) => {
    const group = byCategory.get(category);
    if (!group) return [];
    return [{ category, cards: [...group].sort((a, b) => a.card.name.localeCompare(b.card.name)) }];
  });

  const toDeck = (list: { cardId: number; quantity: number; section: string }[]): DeckInput => ({
    commanders: list.filter((r) => r.section === "commander").map((r) => r.cardId as CardId),
    cards: list.map((r) => ({ cardId: r.cardId as CardId, quantity: r.quantity, section: savedSection(r.section) })),
  });
  const pageCards = (changes: { cardId: CardId; quantity: number }[]): DeckPageCard[] =>
    changes.flatMap(({ cardId, quantity }) => {
      const found = cards.get(cardId);
      if (!found) return [];
      const card = toCardSummary(found);
      return [{ card, quantity, category: cardCategory(card.typeLine) }];
    });
  let original: DeckOriginal | null = null;
  if (snapshot) {
    const originalDeck = toDeck(originalRows);
    const current = toDeck((rows ?? []).map((r) => ({ cardId: r.card_id, quantity: r.quantity, section: r.section })));
    const diff = deckDiff(originalDeck, current);
    original = { deck: originalDeck, savedAt: snapshot.created_at, out: pageCards(diff.removed), in: pageCards(diff.added) };
  }

  return {
    id: deck.id as DeckId,
    code: deck.code,
    commanderSlug: commanders[0]?.slug ?? "deck",
    name: deck.name,
    isPublic: deck.is_public,
    isListed: deckListed({
      name: deck.name,
      isPublic: deck.is_public,
      cardCount: deck.card_count,
      hasCommander: deck.commander_1 !== null,
      isCopy: deck.copied_from !== null,
      createdAt: deck.created_at,
    }),
    isBuilt: deck.is_built,
    isOwner,
    build,
    commanders: [...commanders].sort((a, b) => a.name.localeCompare(b.name)),
    companion,
    artists,
    groups,
    cardCount: deck.card_count,
    bracket: (deck.bracket as Bracket | null) ?? null,
    competitive: deck.bracket === CEDH_BRACKET && (await loadDeckCompetitive(db, deck.id)),
    updatedAt: deck.updated_at,
    original,
  };
}

/**
 * The deck's build facts through deck_build_info, one call. Read apart and empty on failure: a develop preview runs
 * against main's schema, where the function may not exist yet, and the deck page must still open.
 */
async function loadBuildInfo(db: PublicClient, deckId: string): Promise<DeckBuildInfo> {
  const { data, error } = await db.rpc("deck_build_info", { p_deck_id: deckId });
  if (error) {
    logError({ area: "decks.buildInfo", error, level: "warning", shown: "The deck opened without its build details." });
    return NO_BUILD_INFO;
  }
  const parsed = buildInfoSchema.safeParse(data);
  if (!parsed.success) {
    logError({ area: "decks.buildInfo", error: parsed.error, level: "warning", shown: "The deck opened without its build details." });
    return NO_BUILD_INFO;
  }
  return parsed.data;
}
