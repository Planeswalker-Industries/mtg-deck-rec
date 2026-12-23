import type { CardId, PlayerStep } from "@mtg/core/contract";
import { getApis } from "@/lib/api/client";
import { forgetDiscoverPick, pickedFromDiscover, rememberDiscoverPick } from "@/lib/discover-pick";

/**
 * Counts the steps from a collection to a saved deck (v59), each at most once per browser session, so the admin home
 * can say how many visits reached each one. Fire and forget: nothing here awaits, throws or shows the player anything.
 * With sessionStorage blocked a step may count again, and a pick from Discover isn't remembered.
 */

/** sessionStorage: one key per step and Discover flag already sent. */
const SENT_KEY_PREFIX = "spellchasm:step:";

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

/**
 * Counts `commander_selected` and keeps the Discover pick: a pick from Discover is remembered, another commander picked
 * anywhere else forgets it, and the same commander picked again (the Build page a Discover link opens) keeps it.
 */
export function countCommanderPick(commanderIds: readonly CardId[], { fromDiscovery = false }: { fromDiscovery?: boolean } = {}): void {
  if (fromDiscovery) rememberDiscoverPick(commanderIds);
  else if (!pickedFromDiscover(commanderIds)) forgetDiscoverPick();
  countStep("commander_selected", { fromDiscovery: fromDiscovery || pickedFromDiscover(commanderIds) });
}
