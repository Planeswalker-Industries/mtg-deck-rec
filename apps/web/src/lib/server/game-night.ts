import type { CardId, CardRules, CardSummary } from "@mtg/core/contract";
import type { Seat } from "@/lib/game-night";
import { displayName } from "@/lib/cards";
import { fetchCardRules } from "./card-rules";
import { loadDeckPage, type DeckPageData } from "./deck-page";
import { logError } from "./error-log";
import type { PublicClient } from "./supabase";

/** Key cards shown for a deck, as the host saw them: one row on a phone. */
const KEY_CARDS = 5;

/** A saved table's seat: the deck's page beside what the picker shows. */
export interface SavedSeat extends Seat {
  code: string;
  deckPath: string;
  /** Only the host can see a deck of theirs that isn't: it is left out of the link they send. */
  isPublic: boolean;
  artists: Record<number, string | null>;
}

export interface SavedTable {
  seats: SavedSeat[];
  /** The viewer saved these decks: they share the table rather than pick from it. */
  isHost: boolean;
  /** Codes in the address whose deck is hidden or gone. */
  missing: number;
}

/** The nonland cards of a deck its commander's decks play most above other decks; its dearest to cast without play data. */
async function keyCards(db: PublicClient, deck: DeckPageData): Promise<CardSummary[]> {
  const cards = deck.groups.filter((group) => group.category !== "land").flatMap((group) => group.cards.map(({ card }) => card));
  const fallback = () => [...cards].sort((a, b) => b.manaValue - a.manaValue || a.name.localeCompare(b.name)).slice(0, KEY_CARDS);
  const ids = deck.commanders.map((card) => card.id);
  if (ids.length === 0) return fallback();
  // A pair's key holds its commanders in either order.
  const keys = await db.from("commander_keys").select("id, commander_1, commander_2").in("commander_1", ids);
  if (keys.error) throw new Error(`Loading a table's commanders failed: ${keys.error.message}`);
  const key = keys.data.find((k) => {
    const pair = [k.commander_1, ...(k.commander_2 === null ? [] : [k.commander_2])];
    return pair.length === ids.length && pair.every((id) => ids.includes(id as CardId));
  });
  if (!key) return fallback();
  const favored = await db
    .from("commander_card_stats")
    .select("card_id")
    .eq("commander_key_id", key.id)
    .in(
      "card_id",
      cards.map((card) => card.id),
    )
    .gt("synergy", 0)
    .order("synergy", { ascending: false })
    .limit(KEY_CARDS);
  if (favored.error) throw new Error(`Loading a table's key cards failed: ${favored.error.message}`);
  const byId = new Map(cards.map((card) => [card.id as number, card]));
  const found = favored.data.flatMap(({ card_id }) => byId.get(card_id) ?? []);
  return [...new Set([...found, ...fallback()])].slice(0, KEY_CARDS);
}

/** A card's rules text, both faces of a double-faced one. */
const rulesOf = ({ oracleText, faces }: CardRules): string =>
  oracleText || (faces ?? []).flatMap((face) => face.oracleText || []).join("\n");

/** The decks of a table's address the viewer may see, in its order; null when there are none. */
export async function loadTable(db: PublicClient, codes: readonly string[], viewerId: string | null): Promise<SavedTable | null> {
  const decks = (await Promise.all(codes.map((code) => loadDeckPage(db, code, viewerId)))).filter((deck) => deck !== null);
  if (decks.length === 0) return null;
  // The table opens without rules text, as it does without key cards, rather than not at all.
  const rules = await fetchCardRules(
    db,
    decks.flatMap((deck) => deck.commanders.map((card) => card.id)),
  ).then(
    (cards) => new Map(cards.map((card) => [card.cardId, rulesOf(card)])),
    (error: unknown) => {
      logError({ area: "gameNight.rules", error, level: "warning" });
      return new Map<CardId, string>();
    },
  );
  const seats = await Promise.all(
    decks.map(async (deck): Promise<SavedSeat> => ({
      key: deck.code,
      code: deck.code,
      name: deck.name,
      commanders: deck.commanders,
      bracket: deck.bracket === null ? null : `Built for bracket ${deck.bracket}`,
      isPublic: deck.isPublic,
      rules: deck.commanders.flatMap((card) => {
        const text = rules.get(card.id);
        return text ? [{ name: displayName(card), text }] : [];
      }),
      deckPath: `/decks/${deck.commanderSlug}/${deck.code}`,
      artists: deck.artists,
      // The table opens without its key cards rather than not at all.
      keyCards: await keyCards(db, deck).catch((error: unknown) => {
        logError({ area: "gameNight.keyCards", error, level: "warning" });
        return [];
      }),
    })),
  );
  return { seats, isHost: decks.every((deck) => deck.isOwner), missing: codes.length - decks.length };
}
