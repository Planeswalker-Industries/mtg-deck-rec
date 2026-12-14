import type {
  Bracket,
  CardId,
  CardSummary,
  DeckBudget,
  DeckId,
  DeckInput,
  SavedDeckContents,
  SavedDeckSummary,
  StatChoices,
} from "@mtg/core/contract";
import { deckSaveRows, savedSection } from "@mtg/core/journey";
import { deckBudgetSchema, statChoicesSchema } from "@mtg/core/schemas";
import { decklistText } from "@mtg/core/parse";
import { fetchCardsById, toCardSummary } from "./cards";
import type { createAuthClient } from "./auth";
import { logError } from "./error-log";
import type { PublicClient } from "./supabase";

/** The cookie-backed client; row-level security scopes every read here to the signed-in user. */
type AuthClient = Awaited<ReturnType<typeof createAuthClient>>;

/** Why the database refused a deck write. The messages the user sees are chosen by the action. */
export type DeckRefusal = "NOT_SIGNED_IN" | "DECK_NOT_FOUND" | "DECK_NAME_REQUIRED" | "DECK_TOO_LARGE" | "TOO_MANY_DECKS" | "PUBLIC_LOCKED";

const REFUSALS: readonly DeckRefusal[] = [
  "NOT_SIGNED_IN",
  "DECK_NOT_FOUND",
  "DECK_NAME_REQUIRED",
  "DECK_TOO_LARGE",
  "TOO_MANY_DECKS",
  "PUBLIC_LOCKED",
];

export class DeckRefused extends Error {
  constructor(readonly reason: DeckRefusal) {
    super(reason);
    this.name = "DeckRefused";
  }
}

/**
 * The save functions raise their reason as the exception message, so a refusal the user can act on is told apart
 * from a real fault here rather than by matching strings at the call site.
 */
function rethrow(message: string | undefined): never {
  const hit = REFUSALS.find((reason) => (message ?? "").includes(reason));
  if (hit) throw new DeckRefused(hit);
  throw new Error(message ?? "Deck write failed");
}

interface DeckRow {
  id: string;
  code: string;
  name: string;
  is_public: boolean;
  is_built: boolean;
  commander_1: number | null;
  commander_2: number | null;
  card_count: number;
  bracket: number | null;
  updated_at: string;
  /** The deck's companion row, embedded (at most one: `save_deck` keeps one). */
  companion: { card_id: number }[];
}

/** The deck's own columns, and its companion row embedded, so the list stays one read before the cards. */
const DECK_COLUMNS =
  "id, code, name, is_public, is_built, commander_1, commander_2, card_count, bracket, updated_at, companion:deck_cards(card_id)" as const;

/**
 * The caller's decks, newest change first. A built copy of another player's deck is the caller's own deck.
 *
 * Filtered by user_id on purpose, and NOT left to row-level security: the public_decks_read policy lets anyone read
 * a public deck, and new decks are public, so relying on RLS alone would list every public deck on the site here.
 */
export async function listMyDecks(db: AuthClient, userId: string): Promise<SavedDeckSummary[]> {
  const { data, error } = await db
    .from("decks")
    .select(DECK_COLUMNS)
    .eq("user_id", userId)
    .eq("companion.section", "companion")
    .order("updated_at", { ascending: false });
  if (error) throw new Error(`Loading decks failed: ${error.message}`);
  const rows = (data ?? []) as unknown as DeckRow[];

  const shownIds = [
    ...new Set(
      rows.flatMap((r) => [r.commander_1, r.commander_2, r.companion[0]?.card_id ?? null].filter((id): id is number => id !== null)),
    ),
  ];
  const cards = await fetchCardsById(db, shownIds);

  return rows.map((row) => {
    const commanders = [row.commander_1, row.commander_2]
      .filter((id): id is number => id !== null)
      .flatMap((id) => {
        const card = cards.get(id);
        return card ? [toCardSummary(card)] : [];
      });
    const companionId = row.companion[0]?.card_id;
    const companion = companionId === undefined ? undefined : cards.get(companionId);
    return {
      id: row.id as DeckId,
      code: row.code,
      name: row.name,
      // A saved deck is not a corpus key, so it carries no deck counts of its own; the commander page has those.
      commanderKey: { id: null, slug: null, commanders, deckCount: 0, confidence: "none" },
      isPublic: row.is_public,
      isBuilt: row.is_built,
      cardCount: row.card_count,
      ...(row.bracket === null ? {} : { bracket: row.bracket as Bracket }),
      ...(companion ? { companion: toCardSummary(companion) } : {}),
      updatedAt: row.updated_at,
    };
  });
}

/**
 * One of the caller's own decks, as the decklist text the tool edits.
 *
 * Owner-only, and deliberately not the public deck page's loader: reopening a deck puts it in the player's editor,
 * which is theirs alone, while a public deck page is a read-only view anyone may see. A deck belonging to someone
 * else is reported missing rather than refused, so no id can be probed here either.
 */
export async function openSavedDeck(db: AuthClient, code: string, userId: string): Promise<SavedDeckContents> {
  const { data: deck, error } = await db
    .from("decks")
    .select("id, code, name, bracket")
    .eq("code", code)
    .eq("user_id", userId)
    .maybeSingle();
  if (error) throw new Error(`Loading the deck failed: ${error.message}`);
  if (!deck) throw new DeckRefused("DECK_NOT_FOUND");

  const [{ data: rows, error: cardsError }, statChoices, budget, competitive] = await Promise.all([
    db.from("deck_cards").select("card_id, section, quantity").eq("deck_id", deck.id),
    loadStatChoices(db, deck.id),
    loadBudget(db, deck.id),
    loadDeckCompetitive(db, deck.id),
  ]);
  if (cardsError) throw new Error(`Loading the deck's cards failed: ${cardsError.message}`);

  const cards = await fetchCardsById(
    db,
    (rows ?? []).map((r) => r.card_id),
  );
  // A card the catalog has since dropped would otherwise come back as a blank line the parser rejects.
  const entries = (rows ?? []).flatMap((row) => {
    const card = cards.get(row.card_id);
    if (!card) return [];
    return [{ name: card.name, quantity: row.quantity, commander: row.section === "commander", companion: row.section === "companion" }];
  });

  return {
    deckId: deck.id as DeckId,
    code: deck.code,
    name: deck.name,
    ...(deck.bracket === null ? {} : { bracket: deck.bracket as Bracket }),
    ...(competitive ? { competitive: true } : {}),
    text: decklistText(entries),
    statChoices,
    ...(budget ? { budget } : {}),
  };
}

/**
 * The owner's budget for the deck (v37), through `my_deck_budget`: the table is the owner's alone. Read apart and
 * absent on failure, like the Deck stats choices: a develop preview runs against main's schema, where the function may
 * not exist yet, and the deck must still open.
 */
async function loadBudget(db: AuthClient, deckId: string): Promise<DeckBudget | undefined> {
  const { data, error } = await db.rpc("my_deck_budget", { p_deck_id: deckId });
  if (error) {
    logError({ area: "savedDeck.budget", error, level: "warning", shown: "The deck opened without its budget." });
    return undefined;
  }
  const parsed = deckBudgetSchema.safeParse(data ?? {});
  return parsed.success ? parsed.data : undefined;
}

/**
 * The deck's Tournament (cEDH) switch (v49). Read apart and off on failure, like the Deck stats choices: a develop
 * preview runs against main's schema, where the column may not exist yet, and the deck must still open.
 */
export async function loadDeckCompetitive(db: PublicClient, deckId: string): Promise<boolean> {
  const { data, error } = await db.from("decks").select("competitive").eq("id", deckId).maybeSingle();
  if (error) {
    logError({ area: "savedDeck.competitive", error, level: "warning", shown: "The deck opened with the Tournament switch off." });
    return false;
  }
  return data?.competitive === true;
}

/**
 * The player's choices for the deck's Deck stats lines. Read apart from the deck and empty on failure: a develop
 * preview runs against main's schema, where the column may not exist yet, and the deck must still open.
 */
async function loadStatChoices(db: AuthClient, deckId: string): Promise<StatChoices> {
  const { data, error } = await db.from("decks").select("stat_choices").eq("id", deckId).maybeSingle();
  if (error) {
    logError({ area: "savedDeck.statChoices", error, level: "warning", shown: "The deck opened without its Deck stats choices." });
    return {};
  }
  const parsed = statChoicesSchema.safeParse(data?.stat_choices ?? {});
  return parsed.success ? parsed.data : {};
}

export async function saveDeck(
  db: AuthClient,
  input: {
    deckId?: DeckId;
    name: string;
    deck: DeckInput;
    isPublic: boolean;
    bracket?: Bracket;
    competitive?: boolean;
    original?: DeckInput;
    statChoices?: StatChoices;
    budget?: DeckBudget;
  },
): Promise<{ deckId: DeckId; code: string }> {
  const { data, error } = await db.rpc("save_deck", {
    p_deck_id: input.deckId ?? undefined,
    p_name: input.name,
    p_cards: deckSaveRows(input.deck),
    p_bracket: input.bracket ?? undefined,
    // Sent only when the player made choices: a save without them keeps the stored ones.
    ...(input.statChoices === undefined ? {} : { p_stat_choices: input.statChoices }),
    // The same for the budget: absent keeps the stored one, an empty one clears it.
    ...(input.budget === undefined ? {} : { p_budget: { ...input.budget } }),
    // The switch the same way: absent keeps the stored one.
    ...(input.competitive === undefined ? {} : { p_competitive: input.competitive }),
  });
  if (error) rethrow(error.message);
  const deckId = data as string;

  // Visibility is its own call: save_deck deliberately does not touch it, so re-saving a deck can never
  // republish one the owner has hidden.
  if (input.deckId === undefined && !input.isPublic) {
    await setDeckVisibility(db, deckId as DeckId, false);
  }

  // Written once per deck; the function leaves an existing original alone.
  if (input.original) {
    const { error: originalError } = await db.rpc("save_deck_original", { p_deck_id: deckId, p_cards: deckSaveRows(input.original) });
    if (originalError) rethrow(originalError.message);
  }

  // The code is generated by the database, so a new deck's link isn't known until it has been written.
  const { data: row, error: codeError } = await db.from("decks").select("code").eq("id", deckId).maybeSingle();
  if (codeError) throw new Error(`Reading the saved deck failed: ${codeError.message}`);
  if (!row) throw new DeckRefused("DECK_NOT_FOUND");
  return { deckId: deckId as DeckId, code: row.code };
}

export async function renameDeck(db: AuthClient, deckId: DeckId, name: string): Promise<void> {
  const { error } = await db.rpc("rename_deck", { p_deck_id: deckId, p_name: name });
  if (error) rethrow(error.message);
}

export async function duplicateDeck(db: AuthClient, deckId: DeckId, name?: string): Promise<DeckId> {
  const { data, error } = await db.rpc("duplicate_deck", { p_deck_id: deckId, p_name: name ?? undefined });
  if (error) rethrow(error.message);
  return data as DeckId;
}

/**
 * Copies another player's public deck into the caller's decks, through copy_deck; `built` marks the copy built (Assemble's
 * BUILT!). Returns the copy's commander slug too, so the caller can link straight to it.
 */
export async function copyDeck(
  db: AuthClient,
  deckId: DeckId,
  built: boolean,
): Promise<{ deckId: DeckId; code: string; commanderSlug: string }> {
  const { data, error } = await db.rpc("copy_deck", { p_deck_id: deckId, p_built: built });
  if (error) rethrow(error.message);
  const copy = data[0];
  if (!copy) throw new Error("copy_deck returned no deck");

  const { data: row, error: rowError } = await db.from("decks").select("commander_1").eq("id", copy.id).maybeSingle();
  if (rowError) throw new Error(`Reading the copied deck failed: ${rowError.message}`);
  const lead = row?.commander_1 ?? null;
  // The commander segment is decoration beside the code, "deck" without a commander, as on the deck page.
  const slug = lead === null ? undefined : (await fetchCardsById(db, [lead])).get(lead)?.slug;
  return { deckId: copy.id as DeckId, code: copy.code, commanderSlug: slug ?? "deck" };
}

export async function setDeckVisibility(db: AuthClient, deckId: DeckId, isPublic: boolean): Promise<void> {
  const { error } = await db.rpc("set_deck_visibility", { p_deck_id: deckId, p_is_public: isPublic });
  if (error) rethrow(error.message);
}

/** Marks one of the caller's decks put together (its cards are taken) or not, through set_deck_built. */
export async function setDeckBuilt(db: AuthClient, deckId: DeckId, isBuilt: boolean): Promise<void> {
  const { error } = await db.rpc("set_deck_built", { p_deck_id: deckId, p_is_built: isBuilt });
  if (error) rethrow(error.message);
}

/**
 * Deletes through row-level security, which already limits it to the caller's own decks. Copies of it keep their cards;
 * the database clears their link to it.
 */
export async function deleteDeck(db: AuthClient, deckId: DeckId): Promise<void> {
  const { error, count } = await db.from("decks").delete({ count: "exact" }).eq("id", deckId);
  if (error) throw new Error(`Deleting the deck failed: ${error.message}`);
  if (count === 0) throw new DeckRefused("DECK_NOT_FOUND");
}

export interface DeckForEdit {
  deckId: DeckId;
  code: string;
  name: string;
  bracket: Bracket | null;
  /** The Tournament (cEDH) switch (v49), read only at bracket 5. */
  competitive: boolean;
  deck: DeckInput;
  /** Every card in the deck, for names and images. */
  cards: CardSummary[];
  /** Each commander's and the companion's artist, so the editor's header can credit the art it shows. */
  artists: Record<number, string | null>;
}

/**
 * One of the caller's own decks, as cards, for the deckbuilder. Owner-only like openSavedDeck: someone else's deck,
 * public or not, is reported missing, because editing is theirs alone. Cards the catalog has since dropped are left
 * out, so the first save writes a deck the catalog can still describe.
 */
export async function loadDeckForEdit(db: AuthClient, code: string, userId: string): Promise<DeckForEdit | null> {
  const { data: deck, error } = await db
    .from("decks")
    .select("id, code, name, bracket")
    .eq("code", code)
    .eq("user_id", userId)
    .maybeSingle();
  if (error) throw new Error(`Loading the deck failed: ${error.message}`);
  if (!deck) return null;

  const [{ data: rows, error: cardsError }, competitive] = await Promise.all([
    db.from("deck_cards").select("card_id, section, quantity").eq("deck_id", deck.id),
    loadDeckCompetitive(db, deck.id),
  ]);
  if (cardsError) throw new Error(`Loading the deck's cards failed: ${cardsError.message}`);
  const found = await fetchCardsById(
    db,
    (rows ?? []).map((r) => r.card_id),
  );
  const kept = (rows ?? []).filter((r) => found.has(r.card_id));

  return {
    deckId: deck.id as DeckId,
    code: deck.code,
    name: deck.name,
    bracket: (deck.bracket as Bracket | null) ?? null,
    competitive,
    deck: {
      commanders: kept.filter((r) => r.section === "commander").map((r) => r.card_id as CardId),
      cards: kept.map((r) => ({ cardId: r.card_id as CardId, quantity: r.quantity, section: savedSection(r.section) })),
    },
    cards: [...found.values()].map((row) => toCardSummary(row)),
    artists: Object.fromEntries(kept.filter((r) => r.section !== "main").map((r) => [r.card_id, found.get(r.card_id)?.artist ?? null])),
  };
}
