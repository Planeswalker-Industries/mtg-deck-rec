import { readPendingSave, writePendingSave, type PendingSave } from "@mtg/core/parse";
import { IMPORT_DECK_HREF, UPGRADE_DECK_HREF } from "@/lib/constants";
import { pickedFromDiscover, rememberDiscoverPick } from "@/lib/discover-pick";

/*
 * A deck a signed-out player asked to save, kept in this browser while they sign in (`PendingSave`). The page they saved
 * from picks it up when they come back (`?resume=save`) and saves it to the new account. Their collection needs no
 * stash: a browser collection moves to the account on its own at sign-in.
 */

/** Where the player is sent back to after signing in, to finish the save. */
export const RESUME_PARAM = "resume";
export const RESUME_SAVE = "save";
/**
 * Back from a trip the deck tool sent the player on (importing their collection): the deck they were working on carries
 * on, where any other fresh link to the tool starts a new deck.
 */
export const RESUME_ROUND = "round";
export const DECK_TOOL_RETURN_HREF = `/upgrade?${RESUME_PARAM}=${RESUME_ROUND}`;

const STORAGE_KEY = "mtg-deck-rec:pending-save";

/** The pages that finish a save after sign-in. */
type SavePage = typeof UPGRADE_DECK_HREF | typeof IMPORT_DECK_HREF;

/** Keeps the save for after sign-in and returns the sign-in page's address, which comes back to `page` to finish it. */
export function signInToSave(save: PendingSave, page: SavePage): string {
  try {
    // A sign-in link may come back in another tab, which knows nothing of this one's pick.
    const fromDiscovery = pickedFromDiscover(save.deck.commanders);
    localStorage.setItem(STORAGE_KEY, writePendingSave({ ...save, ...(fromDiscovery ? { fromDiscovery } : {}) }, Date.now()));
  } catch {
    // Storage is blocked: the player signs in and saves again by hand.
  }
  return `/sign-in?next=${encodeURIComponent(`${page}?${RESUME_PARAM}=${RESUME_SAVE}`)}`;
}

/** The stashed save, once; it is cleared as it is read, so a reload can't save the deck twice. */
export function takePendingSave(): PendingSave | null {
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    localStorage.removeItem(STORAGE_KEY);
    const save = readPendingSave(stored, Date.now());
    if (save?.fromDiscovery) rememberDiscoverPick(save.deck.commanders);
    return save;
  } catch {
    return null;
  }
}

/** The built deck's own address once it is built (`?resume=build`), so a reload and Back show it rather than the form. */
export const RESUME_BUILD = "build";
/** Home's Continue on a deck only this browser holds: it is read and its round opens, with no question first. */
export const RESUME_DECK = "deck";
