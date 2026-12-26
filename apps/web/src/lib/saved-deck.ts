import type { Bracket, CardSummary, DeckBudget, DeckInput, StatChoices } from "@mtg/core/contract";
import {
  JOURNEY_PHASES,
  isDeckPlacement,
  resumedRound,
  type DeckPlacement,
  type JourneyState,
  type OpenedDeck,
  type StoredRound,
} from "@mtg/core/journey";
import { isDeckLinkSource } from "@mtg/core/parse";
import { deckBudgetSchema, deckInputSchema, MAX_DECK_NAME_CHARS, statChoicesSchema } from "@mtg/core/schemas";
import type { ImportedFrom } from "@/lib/read-decklist";
import { SAVED_DECK_DAYS, SAVED_DECK_KEY, SAVED_MAX_AGE_MS } from "@/lib/deck-storage-keys";
import { storedCardSchema } from "@/lib/stored-card";

export { SAVED_DECK_DAYS };

/** The deck from the player's last visit, kept in this browser only, so the tool opens where they left off. */
export interface SavedDeck {
  text: string;
  bracketOverride: Bracket | null;
  importedFrom: ImportedFrom | null;
  /** The deck's commanders by name, for asking whether to carry on with it. Absent in decks remembered before it was kept. */
  commanderName?: string | null;
  /** A name the player gave a deck not saved to an account yet; null keeps the commanders' names. */
  deckName?: string | null;
  /**
   * False once the player chose Private in the Save sheet for a deck not saved yet (a sign-in not finished): the sheet
   * opens on it again, and no save of this deck makes it public by default.
   */
  isPublic?: boolean;
  /** The player's choices for Deck stats lines (ignore, or allow buying), until the deck is saved to an account. */
  statChoices?: StatChoices;
  /** The player's budget (T091), until the deck is saved to an account. */
  budget?: DeckBudget;
  /** The Tournament (cEDH) switch (v49), read only at bracket 5. Absent in decks remembered before it. */
  competitive?: boolean;
  /** Who placed the deck's cards (T135), as the tool knew when it was remembered; absent in decks remembered before it. */
  placement?: DeckPlacement;
  /**
   * The account deck this one is, once saved there or opened from there; absent for a deck only this browser holds.
   * A fresh visit to the paste screen offers back only a deck without one: a saved deck waits in My decks.
   */
  accountCode?: string;
  /**
   * The deck as it was read, and its commanders as cards: what Home shows an unsaved deck with. Absent in decks
   * remembered before they were kept, and for a list whose lines didn't all match a card.
   */
  deck?: DeckInput;
  commanders?: CardSummary[];
  /** When the browser last wrote it; set by the store, ignored on a write. */
  savedAt?: number;
}

interface StoredDeck extends SavedDeck {
  savedAt: number;
}

const MAX_TEXT_CHARS = 20_000;
/** Deck codes are 8 to 32 letters and digits (`openSavedDeckInputSchema`); anything longer isn't one. */
const MAX_DECK_CODE_CHARS = 32;

/** An optional text field: absent, null, or a string no longer than `max`. */
const isOptionalText = (value: unknown, max: number) =>
  value === undefined || value === null || (typeof value === "string" && value.length <= max);

const isBracket = (value: unknown): value is Bracket => value === 1 || value === 2 || value === 3 || value === 4 || value === 5;

function readStored(): StoredDeck | null {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(SAVED_DECK_KEY) ?? "null");
    if (typeof value !== "object" || value === null) return null;
    const v = value as Record<string, unknown>;
    const imported = v.importedFrom;
    const importedOk =
      imported === null ||
      (typeof imported === "object" &&
        imported !== undefined &&
        isDeckLinkSource((imported as Record<string, unknown>).source) &&
        typeof (imported as Record<string, unknown>).url === "string");
    const valid =
      typeof v.text === "string" &&
      v.text.length <= MAX_TEXT_CHARS &&
      typeof v.savedAt === "number" &&
      Date.now() - v.savedAt <= SAVED_MAX_AGE_MS &&
      (v.bracketOverride === null || isBracket(v.bracketOverride)) &&
      isOptionalText(v.commanderName, MAX_TEXT_CHARS) &&
      isOptionalText(v.deckName, MAX_DECK_NAME_CHARS) &&
      (v.statChoices === undefined || statChoicesSchema.safeParse(v.statChoices).success) &&
      (v.budget === undefined || deckBudgetSchema.safeParse(v.budget).success) &&
      (v.competitive === undefined || typeof v.competitive === "boolean") &&
      (v.placement === undefined || isDeckPlacement(v.placement)) &&
      (v.accountCode === undefined || (typeof v.accountCode === "string" && v.accountCode.length <= MAX_DECK_CODE_CHARS)) &&
      importedOk;
    return valid ? (v as unknown as StoredDeck) : null;
  } catch {
    return null;
  }
}

/** The commanders Home draws: a deck has one or two. */
const storedCommandersSchema = storedCardSchema.array().min(1).max(2);

/** The remembered deck for the tool: one that can't be trusted any more is cleared, with its round. */
export function loadSavedDeck(): SavedDeck | null {
  const deck = peekSavedDeck();
  if (!deck) clearSavedDeck();
  return deck;
}

/** The remembered deck, leaving the browser's storage as it is: for those who only look. */
export function peekSavedDeck(): SavedDeck | null {
  const stored = readStored();
  if (!stored) return null;
  const {
    text,
    bracketOverride,
    importedFrom,
    commanderName = null,
    deckName = null,
    statChoices,
    budget,
    competitive,
    placement,
    accountCode,
    isPublic,
    savedAt,
  } = stored;
  // Extras for Home: a bad one is dropped rather than costing the player the deck itself.
  const deck = deckInputSchema.safeParse(stored.deck);
  const commanders = storedCommandersSchema.safeParse(stored.commanders);
  return {
    text,
    bracketOverride,
    importedFrom,
    commanderName,
    deckName,
    ...(statChoices ? { statChoices } : {}),
    ...(budget ? { budget } : {}),
    ...(competitive === undefined ? {} : { competitive }),
    ...(placement ? { placement } : {}),
    ...(accountCode ? { accountCode } : {}),
    // Anything but a plain yes stays private, as a save waiting on sign-in does.
    ...(isPublic === undefined || isPublic === true ? {} : { isPublic: false }),
    ...(deck.success ? { deck: deck.data } : {}),
    ...(commanders.success ? { commanders: commanders.data } : {}),
    savedAt,
  };
}

export function saveDeck(deck: SavedDeck): void {
  if (deck.text.length > MAX_TEXT_CHARS) return;
  try {
    localStorage.setItem(SAVED_DECK_KEY, JSON.stringify({ ...deck, savedAt: Date.now() } satisfies StoredDeck));
  } catch {
    // Storage is blocked or full. Remembering the deck is only a convenience.
  }
}

/**
 * Keeps a bracket choice, the Tournament switch, a deck name, the stat choices, the budget or the account deck for the
 * saved deck, if there is one.
 */
export function updateSavedDeck(
  changes: Partial<
    Pick<SavedDeck, "bracketOverride" | "competitive" | "deckName" | "isPublic" | "statChoices" | "budget" | "accountCode">
  >,
): void {
  const stored = loadSavedDeck();
  if (!stored) return;
  const next: SavedDeck = { ...stored, ...changes };
  // No budget is no key: JSON would drop an undefined one anyway, but the read checks only what is there.
  if (next.budget === undefined) delete next.budget;
  saveDeck(next);
}

export function clearSavedDeck(): void {
  try {
    localStorage.removeItem(SAVED_DECK_KEY);
  } catch {
    // Storage is blocked; there's nothing saved to clear.
  }
  clearJourney();
}

const JOURNEY_KEY = "mtg-deck-rec:last-journey";
/** A round's choices are tens of kilobytes; one past this isn't kept rather than push the deck out of the quota. */
const MAX_JOURNEY_CHARS = 500_000;

interface StoredJourney extends StoredRound {
  savedAt: number;
}

/** The round's lists of choices; each must be an array in a stored journey. */
const LIST_FIELDS = ["cuts", "kept", "adds", "declinedAdds", "swaps", "keptInReplace", "declinedSwaps", "fixes", "declinedFixes"] as const;

function isStoredJourney(value: unknown): value is StoredJourney {
  if (typeof value !== "object" || value === null) return false;
  const { state, savedAt, accountCode, bracket } = value as Record<string, unknown>;
  if (typeof savedAt !== "number" || typeof state !== "object" || state === null) return false;
  if (accountCode !== undefined && (typeof accountCode !== "string" || accountCode.length > MAX_DECK_CODE_CHARS)) return false;
  if (bracket !== undefined && !isBracket(bracket)) return false;
  const s = state as Record<string, unknown>;
  const base = s.base as Record<string, unknown> | null | undefined;
  return (
    JOURNEY_PHASES.includes(s.phase as never) &&
    JOURNEY_PHASES.includes(s.reached as never) &&
    typeof base === "object" &&
    base !== null &&
    Array.isArray(base.commanders) &&
    Array.isArray(base.cards) &&
    LIST_FIELDS.every((field) => Array.isArray(s[field]))
  );
}

/**
 * Keeps the round's choices in this browser, so a refresh or a saved deck opened again can pick the round up. One round
 * is kept: the latest.
 */
export function saveJourney(round: StoredRound): void {
  try {
    const json = JSON.stringify({ ...round, savedAt: Date.now() } satisfies StoredJourney);
    if (json.length > MAX_JOURNEY_CHARS) localStorage.removeItem(JOURNEY_KEY);
    else localStorage.setItem(JOURNEY_KEY, json);
  } catch {
    // Storage is blocked or full; a refresh will start the round over.
  }
}

/** The stored round to carry on with for the deck being opened, or null when none was kept for it (`resumedRound`). */
export function loadJourney(deck: OpenedDeck): JourneyState | null {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(JOURNEY_KEY) ?? "null");
    if (!isStoredJourney(value) || Date.now() - value.savedAt > SAVED_MAX_AGE_MS) return null;
    // Rounds stored before T099 have no built cards: nothing was bought before them.
    const state: JourneyState = Array.isArray(value.state.bought) ? value.state : { ...value.state, bought: [] };
    return resumedRound({ ...value, state }, deck);
  } catch {
    return null;
  }
}

export function clearJourney(): void {
  try {
    localStorage.removeItem(JOURNEY_KEY);
  } catch {
    // Storage is blocked; there's nothing stored to clear.
  }
}
