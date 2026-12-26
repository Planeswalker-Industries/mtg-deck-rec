import { BUILT_DECK_KEY, BUILT_DECK_VERSION, SAVED_DECK_KEY, SAVED_MAX_AGE_MS } from "@/lib/deck-storage-keys";

/*
 * Whether Home greets a returning visitor, decided before the first paint. The page is prerendered and the same for
 * everyone, and only the browser knows: an unsaved deck in its storage, or a session cookie for an account with decks.
 */

/** How many saved decks the signed-in account had when Home last read them: 0 keeps today's Home. */
const DECK_COUNT_KEY = "mtg-deck-rec:home-decks";
/** The recent decks Home shows. */
export const HOME_RECENT_DECKS = 3;
/**
 * How long a returning Home waits for its scripts or its decks before it stops holding places for them: well past a
 * slow phone's load, short of a player giving up.
 */
export const HOME_GIVE_UP_MS = 10_000;

/** What the check reads, passed to it so the same function also works as the page's inline script. */
export interface ReturningKeys {
  built: string;
  builtVersion: string;
  deck: string;
  maxAgeMs: number;
  count: string;
  rows: number;
  /** Rows held open before the account's count was ever read. */
  unknownRows: number;
  giveUpMs: number;
}

export const RETURNING_KEYS: ReturningKeys = {
  built: BUILT_DECK_KEY,
  builtVersion: BUILT_DECK_VERSION,
  deck: SAVED_DECK_KEY,
  maxAgeMs: SAVED_MAX_AGE_MS,
  count: DECK_COUNT_KEY,
  rows: HOME_RECENT_DECKS,
  // As many as are shown: an account signed in for the first time here most often has that many.
  unknownRows: HOME_RECENT_DECKS,
  giveUpMs: HOME_GIVE_UP_MS,
};

/**
 * Marks `el` with `data-view="back"` for a returning visitor, and says how much room to hold (`data-unsaved`,
 * `data-rows`); clears all three for anyone else. It only looks for the two remembered decks and Supabase's session
 * cookie (readable by scripts by design); what the decks hold is validated when they are drawn.
 *
 * As the page's script (nothing has set `data-hydrated` yet) it also takes the mark back after `giveUpMs` if the page's
 * scripts never arrive, so a returning visitor is left with the public page rather than empty places.
 *
 * Self-contained on purpose: its source is the script Home runs as the browser parses it, so it may use nothing from
 * outside its arguments.
 */
export function markReturning(el: HTMLElement, keys: ReturningKeys): void {
  try {
    const since = Date.now() - keys.maxAgeMs;
    const read = (key: string) => {
      try {
        return JSON.parse(localStorage.getItem(key) || "null");
      } catch {
        return null;
      }
    };
    const built = read(keys.built);
    const deck = read(keys.deck);
    const unsaved =
      !!(built && built.savedAt > since && built.version === keys.builtVersion) ||
      !!(deck && deck.savedAt > since && !deck.accountCode && deck.commanders && deck.deck);
    const count = localStorage.getItem(keys.count);
    const signedIn = /(?:^|;\s*)sb-[^=;]*-auth-token[^=;]*=/.test(document.cookie);
    const rows = signedIn ? Math.min(keys.rows, count === null ? keys.unknownRows : Number(count) || 0) : 0;
    if (unsaved || rows) {
      el.dataset.view = "back";
      el.dataset.unsaved = unsaved ? "1" : "0";
      el.dataset.rows = String(rows);
      if (!el.dataset.hydrated) {
        setTimeout(() => {
          if (!el.dataset.hydrated) delete el.dataset.view;
        }, keys.giveUpMs);
      }
    } else {
      delete el.dataset.view;
    }
  } catch {
    // Storage is blocked: everyone's Home.
  }
}

/**
 * This browser has had a deck: one is remembered here, or the account had saved ones when Home last read it. Before
 * that, no tour opens by itself.
 */
export function hasHadDeck(): boolean {
  try {
    return (
      [SAVED_DECK_KEY, BUILT_DECK_KEY].some((key) => localStorage.getItem(key) !== null) ||
      Number(localStorage.getItem(DECK_COUNT_KEY)) > 0
    );
  } catch {
    // Storage is blocked: nothing says they have, so nothing opens over the page.
    return false;
  }
}

export const hasSessionCookie = (): boolean => /(?:^|;\s*)sb-[^=;]*-auth-token[^=;]*=/.test(document.cookie);

export function writeHomeDeckCount(count: number): void {
  try {
    localStorage.setItem(DECK_COUNT_KEY, String(count));
  } catch {
    // Storage is blocked: the next visit decides from the cookie alone.
  }
}

/** A deck was just saved: the account has decks, however many the last read found. */
export function noteDeckSaved(): void {
  try {
    if (!Number(localStorage.getItem(DECK_COUNT_KEY))) writeHomeDeckCount(1);
  } catch {
    // Storage is blocked.
  }
}
