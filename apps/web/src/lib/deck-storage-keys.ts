import { CONTRACT_VERSION } from "@mtg/core/contract";

/*
 * Where this browser remembers decks, and for how long. Apart from the stores (`saved-deck.ts`, `built-deck.ts`) and
 * their validators, so Home can ask whether there is anything remembered without loading them.
 */

/** The deck from the last visit: pasted, imported or taken into a round. */
export const SAVED_DECK_KEY = "mtg-deck-rec:last-deck";
/** The last built deck, as the built page shows it. */
export const BUILT_DECK_KEY = "mtg-deck-rec:last-build";
/**
 * The built deck's stored shape. It holds contract types (`BuildResult`, cards), so a contract change retires what was
 * kept under the old one; the second number is for a change to the store alone.
 */
export const BUILT_DECK_VERSION = `${CONTRACT_VERSION}.1`;
/** Days a signed-out visitor's last deck stays in this browser. /privacy prints this number. */
export const SAVED_DECK_DAYS = 30;
const MS_PER_DAY = 24 * 60 * 60 * 1000;
/** How long anything remembered is good for. */
export const SAVED_MAX_AGE_MS = SAVED_DECK_DAYS * MS_PER_DAY;
/** The built decks whose Upgrades the player closed: it opens by itself on every other. */
export const UPGRADES_CLOSED_KEY = "mtg-deck-rec:upgrades-closed";
