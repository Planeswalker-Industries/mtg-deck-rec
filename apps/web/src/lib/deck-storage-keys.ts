/*
 * Where this browser keeps the decks in progress, and for how long. Apart from the store (`draft-store.ts`) and its
 * validators, so Home can ask whether there is anything kept without loading them.
 */

/** The deck in progress: the last built one and the last pasted one, each with its round (`@mtg/core/stored-drafts`). */
export const DRAFTS_KEY = "spellchasm:drafts";
/** The stored shape's version, as `@mtg/core/stored-drafts` writes it. */
export const DRAFTS_VERSION = 1;

/*
 * The three values browsers kept before there were drafts. The store takes them over the first time it reads and removes
 * them; nothing writes them.
 */
/** The pasted deck. */
export const SAVED_DECK_KEY = "mtg-deck-rec:last-deck";
/** The built deck. */
export const BUILT_DECK_KEY = "mtg-deck-rec:last-build";
export const BUILT_DECK_VERSION = "1";
/** The round made on either. */
export const JOURNEY_KEY = "mtg-deck-rec:last-journey";

/** Days a signed-out visitor's last deck stays in this browser. /privacy prints this number. */
export const SAVED_DECK_DAYS = 30;
const MS_PER_DAY = 24 * 60 * 60 * 1000;
/** How long anything remembered is good for. */
export const SAVED_MAX_AGE_MS = SAVED_DECK_DAYS * MS_PER_DAY;
