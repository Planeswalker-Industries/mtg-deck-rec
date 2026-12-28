"use client";

import { LeaveGuard } from "@/components/ui/leave-guard";
import { useDeckSession } from "./deck-session";

/**
 * Asks before a link leaves an open saved deck whose round has changes it doesn't hold, from the round or from the form over
 * it. A copy with those changes saves them too. Going between the two is not leaving.
 */
export function UnsavedGuard() {
  const { tool, saves, unsaved, workingDeckKey } = useDeckSession();
  return (
    <LeaveGuard
      when={unsaved && workingDeckKey !== saves.menu.copied}
      title="Unsaved changes"
      description={`Your latest changes aren't saved to ${tool.openDeck?.name}.`}
    />
  );
}
