import type { DeckId } from "@mtg/core/contract";

/**
 * A copy a signed-out player asked for (Edit or BUILT! on another player's deck), remembered in this browser while
 * they sign in. Sign-in comes back with `?edit=1` or `?built=1`; the copy is made only when this browser holds the
 * matching request, so a shared link carrying the param never copies a deck for whoever opens it.
 */
export type PendingCopyKind = "edit" | "built";

const STORAGE_KEY = "mtg-deck-rec:pending-copy";
/** A magic link takes minutes; a request older than this belongs to an abandoned sign-in. */
const MAX_AGE_MS = 60 * 60 * 1000;

export function stashPendingCopy(deckId: DeckId, kind: PendingCopyKind): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ deckId, kind, savedAt: Date.now() }));
  } catch {
    // Storage is blocked: the player presses Edit or BUILT! again after signing in.
  }
}

/** True once when this browser asked for this copy of this deck; the request is cleared as it is read. */
export function takePendingCopy(deckId: DeckId, kind: PendingCopyKind): boolean {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    localStorage.removeItem(STORAGE_KEY);
    const v = JSON.parse(raw ?? "null") as { deckId?: unknown; kind?: unknown; savedAt?: unknown } | null;
    return v !== null && v.deckId === deckId && v.kind === kind && typeof v.savedAt === "number" && Date.now() - v.savedAt <= MAX_AGE_MS;
  } catch {
    return false;
  }
}
