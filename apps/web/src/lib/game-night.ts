import type { Route } from "next";
import type { Bracket, CardSummary, DeckInput } from "@mtg/core/contract";
import { appListed } from "@mtg/core/journey";
import { tableSegment } from "@mtg/core/collection";
import { GAME_NIGHT_HREF } from "./constants";

/**
 * Game Night's saved tables. A table is nothing but its decks: its link is made of their public codes, so there is no
 * table to store, to name or to delete, and a deck its owner hides simply leaves it.
 */

/**
 * The bracket a table is dealt at until the host picks another. Not `DEFAULT_START_BRACKET`: at 2 every deck of a table
 * comes out at 2, where at 3 some collections fill it with a mix of 2s and 3s, and an even table is the point.
 */
export const GAME_NIGHT_BRACKET: Bracket = 2;

export const tableHref = (codes: readonly string[]): Route => `${GAME_NIGHT_HREF}/${tableSegment(codes)}` as Route;

/** A dealt deck as it is saved. */
export interface TableDeck {
  name: string;
  deck: DeckInput;
  bracket: Bracket;
  /** Set once it is saved, so a table finished after sign-in doesn't save it again. */
  code?: string;
}

/** A dealt deck's save: public, for its link to open, and every card the app's, so none counts toward play rates. */
export const tableDeckSave = ({ name, deck, bracket }: TableDeck) => ({ name, deck, bracket, isPublic: true, ...appListed(deck) });

/** Tables waiting for their host to sign in live in localStorage, since a magic link may open another tab. */
const STORAGE_KEY = "mtg-deck-rec:pending-table";
/** A magic link takes minutes; a table older than this belongs to an abandoned sign-in. */
const MAX_AGE_MS = 60 * 60 * 1000;
export const RESUME_TABLE_PARAM = "resume";
export const RESUME_TABLE_VALUE = "save";

/** Keeps the table while the host signs in; returns the sign-in address, which comes back to finish the save. */
export function signInToSaveTable(decks: readonly TableDeck[]): Route {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ decks, savedAt: Date.now() }));
  } catch {
    // Storage is blocked: the host deals and saves again once signed in.
  }
  return `/sign-in?next=${encodeURIComponent(`${GAME_NIGHT_HREF}?${RESUME_TABLE_PARAM}=${RESUME_TABLE_VALUE}`)}` as Route;
}

const isTableDeck = (value: unknown): value is TableDeck => {
  const v = value as Partial<TableDeck> | null;
  return typeof v?.name === "string" && Array.isArray(v.deck?.commanders) && Array.isArray(v.deck.cards) && typeof v.bracket === "number";
};

/** The table kept before sign-in, once: cleared as it is read, so a reload can't save it twice. Checked again on save. */
export function takePendingTable(): TableDeck[] | null {
  try {
    const stored = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "null") as { decks?: unknown; savedAt?: unknown } | null;
    localStorage.removeItem(STORAGE_KEY);
    if (!stored || typeof stored.savedAt !== "number" || Date.now() - stored.savedAt > MAX_AGE_MS) return null;
    return Array.isArray(stored.decks) && stored.decks.length > 0 && stored.decks.every(isTableDeck) ? stored.decks : null;
  } catch {
    return null;
  }
}

/** One deck at the table, as the picker shows it: the same before it is saved and on the guests' page. */
export interface Seat {
  key: string;
  name: string;
  commanders: CardSummary[];
  /** What the deck's bracket line says: its estimate while it is dealt, the bracket it was built for once saved. */
  bracket: string | null;
  /** The cards that make the deck what it is, best first. */
  keyCards: CardSummary[];
  /** The commanders' rules text, for the guests' page: a card two across a phone is too small to read. */
  rules?: { name: string; text: string }[];
}
