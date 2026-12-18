import type { SavedDeckSummary } from "@mtg/core/contract";
import { createAuthClient, getCurrentUser } from "@/lib/server/auth";
import { logError } from "@/lib/server/error-log";
import { listMyDecks } from "@/lib/server/saved-decks";
import { RecentDecksDrawer } from "./recent-decks-drawer";

/**
 * The Recent decks drawer for a signed-in player with saved decks; nothing otherwise. Their decks are read on every
 * visit, so a renamed deck shows its new name and a deleted one is gone. The drawer is extra: if the read fails, the
 * collection still shows, without it.
 */
export async function RecentDecks() {
  const user = await getCurrentUser();
  if (!user) return null;
  let decks: SavedDeckSummary[];
  try {
    decks = await listMyDecks(await createAuthClient(), user.id);
  } catch (error) {
    logError({ area: "collection.recentDecks", error });
    return null;
  }
  return decks.length > 0 ? <RecentDecksDrawer decks={decks} /> : null;
}
