import { readPendingSave, writePendingSave, type PendingSave } from "@mtg/core/parse";
import { ROUND_HREF, UPGRADE_DECK_HREF } from "@/lib/constants";
import { pickedFromDiscover, rememberDiscoverPick } from "@/lib/discover-pick";
import { RESUME_PARAM, RESUME_ROUND, toFinishSave } from "@/lib/save-return";

/*
 * A deck a signed-out player asked to save, kept in this browser while they sign in (`PendingSave`). The page they saved
 * from picks it up when they come back (`?resume=save`) and saves it to the new account. Their collection needs no
 * stash: a browser collection moves to the account on its own at sign-in.
 */

/** The ways back to the deck tool from a collection import: to the list, and to the round. */
export const FORM_RETURN_HREF = `${UPGRADE_DECK_HREF}?${RESUME_PARAM}=${RESUME_ROUND}`;
export const ROUND_RETURN_HREF = `${ROUND_HREF}?${RESUME_PARAM}=${RESUME_ROUND}`;

const STORAGE_KEY = "mtg-deck-rec:pending-save";

/**
 * Keeps the save for after sign-in and returns the sign-in page's address, which comes back to `page` to finish it: one of
 * the deck tool's, or My decks' import.
 */
export function signInToSave(save: PendingSave, page: string): string {
  try {
    // A sign-in link may come back in another tab, which knows nothing of this one's pick.
    const fromDiscovery = pickedFromDiscover(save.deck.commanders);
    localStorage.setItem(STORAGE_KEY, writePendingSave({ ...save, ...(fromDiscovery ? { fromDiscovery } : {}) }, Date.now()));
  } catch {
    // Storage is blocked: the player signs in and saves again by hand.
  }
  return `/sign-in?next=${encodeURIComponent(toFinishSave(page))}`;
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
