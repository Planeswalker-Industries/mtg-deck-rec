import type { CardId, PlayerStep } from "@mtg/core/contract";
import { getApis } from "@/lib/api/client";

/**
 * Counts the steps from a collection to a saved deck (v57), each at most once per browser session, so the admin home
 * can say how many visits reached each one. Fire and forget: nothing here awaits, throws or shows the player anything.
 * With sessionStorage blocked a step may count again, and a pick from Discover isn't remembered.
 */

/** sessionStorage: one key per step and Discover flag already sent. */
const SENT_KEY_PREFIX = "spellchasm:step:";
/** sessionStorage: the commanders last picked from Discover. */
const DISCOVER_PICK_KEY = "spellchasm:discover-pick";

const pickKey = (commanderIds: readonly CardId[]) => [...commanderIds].sort((a, b) => a - b).join(",");

/** Marks the step sent, before sending, so two calls at once count once. False when this session already sent it. */
function claim(step: PlayerStep, fromDiscovery: boolean): boolean {
  try {
    const key = `${SENT_KEY_PREFIX}${step}:${fromDiscovery}`;
    if (sessionStorage.getItem(key) !== null) return false;
    sessionStorage.setItem(key, "1");
  } catch {
    // Storage blocked: count it anyway.
  }
  return true;
}

export function countStep(step: PlayerStep, { fromDiscovery = false }: { fromDiscovery?: boolean } = {}): void {
  if (!claim(step, fromDiscovery)) return;
  void getApis()
    .actions.recordStep({ step, fromDiscovery })
    .catch(() => undefined);
}

/** Whether these commanders were picked from Discover this session, for the later steps of their build. */
export function pickedFromDiscover(commanderIds: readonly CardId[]): boolean {
  try {
    return sessionStorage.getItem(DISCOVER_PICK_KEY) === pickKey(commanderIds);
  } catch {
    return false;
  }
}

/**
 * Counts `commander_selected` and keeps the Discover pick: a pick from Discover is remembered, another commander picked
 * anywhere else forgets it, and the same commander picked again (the Build page a Discover link opens) keeps it.
 */
export function countCommanderPick(commanderIds: readonly CardId[], { fromDiscovery = false }: { fromDiscovery?: boolean } = {}): void {
  try {
    if (fromDiscovery) sessionStorage.setItem(DISCOVER_PICK_KEY, pickKey(commanderIds));
    else if (!pickedFromDiscover(commanderIds)) sessionStorage.removeItem(DISCOVER_PICK_KEY);
  } catch {
    // Storage blocked: the pick isn't remembered.
  }
  countStep("commander_selected", { fromDiscovery: fromDiscovery || pickedFromDiscover(commanderIds) });
}
