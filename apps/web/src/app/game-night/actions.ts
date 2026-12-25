"use server";

import type { Result } from "@mtg/core/contract";
import { freeCopies } from "@mtg/core/collection";
import { accountCollectionCopies } from "@/lib/server/account-collection";
import { createAuthClient, getCurrentUser } from "@/lib/server/auth";
import { logError } from "@/lib/server/error-log";

const READ_FAILED = "Couldn't read your collection. Try again in a moment.";

/** The signed-in player's copies free to deal, by card id: a card in a deck marked built stays in that deck. */
export async function getFreeCopiesAction(): Promise<Result<[cardId: number, copies: number][]>> {
  try {
    if (!(await getCurrentUser()))
      return { ok: false, error: { code: "UNAUTHENTICATED", message: "Sign in to use your saved collection." } };
    const { owned, builtDecks } = await accountCollectionCopies(await createAuthClient());
    const held = new Map<number, number>();
    for (const { copies } of builtDecks) for (const [id, n] of copies) held.set(id, (held.get(id) ?? 0) + n);
    return { ok: true, data: [...freeCopies(owned, held)] };
  } catch (error) {
    logError({ area: "gameNight.freeCopies", error, code: "UPSTREAM_UNAVAILABLE", shown: READ_FAILED });
    return { ok: false, error: { code: "UPSTREAM_UNAVAILABLE", message: READ_FAILED } };
  }
}
