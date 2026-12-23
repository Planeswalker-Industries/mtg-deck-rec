import type { CardId } from "@mtg/core/contract";

/*
 * The commander last picked from Discover, for this browser session, so the later steps of its build are counted as
 * Discover's (`steps.ts`). Apart from the counting, because server pages read `pending-save.ts`, which uses this.
 */

/** sessionStorage: the commanders last picked from Discover. */
const DISCOVER_PICK_KEY = "spellchasm:discover-pick";

const pickKey = (commanderIds: readonly CardId[]) => [...commanderIds].sort((a, b) => a - b).join(",");

/** Keeps the commanders as this session's pick from Discover. */
export function rememberDiscoverPick(commanderIds: readonly CardId[]): void {
  try {
    sessionStorage.setItem(DISCOVER_PICK_KEY, pickKey(commanderIds));
  } catch {
    // Storage blocked: the pick isn't remembered.
  }
}

/** Whether these commanders were picked from Discover this session, for the later steps of their build. */
export function pickedFromDiscover(commanderIds: readonly CardId[]): boolean {
  try {
    return sessionStorage.getItem(DISCOVER_PICK_KEY) === pickKey(commanderIds);
  } catch {
    return false;
  }
}

export function forgetDiscoverPick(): void {
  try {
    sessionStorage.removeItem(DISCOVER_PICK_KEY);
  } catch {
    // Storage blocked: nothing was remembered.
  }
}
