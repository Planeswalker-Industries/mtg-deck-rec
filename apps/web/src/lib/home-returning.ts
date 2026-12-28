import { BUILT_DECK_KEY, BUILT_DECK_VERSION, DRAFTS_KEY, DRAFTS_VERSION, SAVED_DECK_KEY, SAVED_MAX_AGE_MS } from "@/lib/deck-storage-keys";

/*
 * Whether the homepage's second sheet is "Pick up where you left off" rather than How it works, decided before the first
 * paint. The page is prerendered and the same for everyone, and only the browser knows: a session cookie, for an account
 * with decks or beside an unsaved deck in its storage.
 */

/** How many saved decks the signed-in account had when the homepage last read them: 0 keeps How it works. */
const DECK_COUNT_KEY = "mtg-deck-rec:home-decks";
/** The recent decks the homepage shows. */
export const HOME_RECENT_DECKS = 3;
/**
 * How long the section waits for its scripts or its decks before it stops holding places for them: well past a
 * slow phone's load, short of a player giving up.
 */
export const HOME_GIVE_UP_MS = 10_000;

/** What the check reads, passed to it so the same function also works as the page's inline script. */
export interface ReturningKeys {
  drafts: string;
  draftsVersion: number;
  /** The two decks kept before there were drafts, until the store takes them over. */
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
  drafts: DRAFTS_KEY,
  draftsVersion: DRAFTS_VERSION,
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

/** The parts of a stored draft the check looks at, none of them validated. */
interface StoredDraft {
  changedAt: number;
  account?: { state: string } | null;
  deck?: unknown;
  commanders?: unknown[];
  build?: unknown;
}

/**
 * Marks `el` with `data-view="back"` for a signed-in player with a deck, and says how much room to hold (`data-unsaved`,
 * `data-rows`); clears the mark for anyone else. It only looks for the two decks in progress and Supabase's session
 * cookie (readable by scripts by design); what the decks hold is validated when they are drawn.
 *
 * As the page's script (nothing has set `data-hydrated` yet) it also takes the mark back after `giveUpMs` if the page's
 * scripts never arrive, so the player is left with How it works rather than empty places.
 *
 * Self-contained on purpose: its source is the script the homepage runs as the browser parses it, so it may use nothing
 * from outside its arguments.
 */
export function markReturning(el: HTMLElement, keys: ReturningKeys): void {
  try {
    if (!/(?:^|;\s*)sb-[^=;]*-auth-token[^=;]*=/.test(document.cookie)) {
      delete el.dataset.view;
      return;
    }
    const since = Date.now() - keys.maxAgeMs;
    const read = (key: string) => {
      try {
        return JSON.parse(localStorage.getItem(key) || "null");
      } catch {
        return null;
      }
    };
    const kept = read(keys.drafts);
    const drafts = (kept && kept.version === keys.draftsVersion && kept) || {};
    const isUnsaved = (draft: StoredDraft | undefined) =>
      !!draft &&
      draft.changedAt >= since &&
      (!draft.account || draft.account.state === "behind") &&
      !!draft.deck &&
      !!draft.commanders &&
      draft.commanders.length > 0;
    // The store takes over only what is newer than its own.
    const isNews = (old: { savedAt: number } | null, draft: StoredDraft | undefined) =>
      !!old && old.savedAt >= since && !(draft && draft.changedAt >= old.savedAt);
    const built = read(keys.built);
    const deck = read(keys.deck);
    const unsaved =
      (isUnsaved(drafts.built) && !!drafts.built.build) ||
      isUnsaved(drafts.pasted) ||
      (isNews(built, drafts.built) && built.version === keys.builtVersion) ||
      (isNews(deck, drafts.pasted) && !deck.accountCode && !!deck.commanders && !!deck.deck);
    const count = localStorage.getItem(keys.count);
    const rows = Math.min(keys.rows, count === null ? keys.unknownRows : Number(count) || 0);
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
    // Storage is blocked: How it works.
  }
}

/**
 * This browser has had a deck: one is remembered here, or the account had saved ones when Home last read it. Before
 * that, no tour opens by itself.
 */
export function hasHadDeck(): boolean {
  try {
    return (
      [DRAFTS_KEY, SAVED_DECK_KEY, BUILT_DECK_KEY].some((key) => localStorage.getItem(key) !== null) ||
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
