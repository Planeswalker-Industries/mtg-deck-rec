import type { CardId, CardSummary } from "@mtg/core/contract";
import type { ReadyBuild } from "@mtg/core/journey";
import { storableBuild, storedBuildSchema } from "@mtg/core/stored-build";
import { z } from "zod";
import { BUILT_DECK_KEY, BUILT_DECK_VERSION, SAVED_MAX_AGE_MS } from "@/lib/deck-storage-keys";
import { clearSavedDeck, peekSavedDeck, updateSavedDeck, type SavedDeck } from "@/lib/saved-deck";

/*
 * The built deck, kept in this browser beside the last pasted one (`saved-deck.ts`) until it is saved or a newer build
 * replaces it, so a reload and Back show it again. One deck is kept. The viewer's collection isn't stored with it: it
 * is read where it lives when the deck comes back.
 */

/** A build is about 150 KB; one far past that isn't kept rather than crowd the deck and round out of the quota. */
const MAX_BUILT_CHARS = 500_000;

const datedSchema = z.looseObject({ version: z.literal(BUILT_DECK_VERSION), savedAt: z.number() });

/** Keeps the build, replacing the one kept before. */
export function saveBuiltDeck(build: ReadyBuild): void {
  try {
    const json = JSON.stringify({ version: BUILT_DECK_VERSION, savedAt: Date.now(), ...storableBuild(build) });
    if (json.length > MAX_BUILT_CHARS) localStorage.removeItem(BUILT_DECK_KEY);
    else localStorage.setItem(BUILT_DECK_KEY, json);
  } catch {
    // Storage is blocked or full: a reload starts over.
  }
}

/** The kept build and when it was built, its context without a collection; null when there is none to trust. */
export function loadBuiltDeck(): (ReadyBuild & { savedAt: number }) | null {
  try {
    const stored = localStorage.getItem(BUILT_DECK_KEY);
    if (stored === null) return null;
    const value: unknown = JSON.parse(stored);
    const dated = datedSchema.safeParse(value);
    const build = storedBuildSchema.safeParse(value);
    if (!dated.success || !build.success || Date.now() - dated.data.savedAt > SAVED_MAX_AGE_MS) {
      clearBuiltDeck();
      return null;
    }
    return { ...build.data, savedAt: dated.data.savedAt };
  } catch {
    return null;
  }
}

export function clearBuiltDeck(): void {
  try {
    localStorage.removeItem(BUILT_DECK_KEY);
  } catch {
    // Storage is blocked; there's nothing stored to clear.
  }
}

const sameCommanders = (a: readonly CardId[], b: readonly CardId[]) =>
  a.length === b.length && [...a].sort((x, y) => x - y).join() === [...b].sort((x, y) => x - y).join();

const idsOf = (cards: readonly CardSummary[]) => cards.map((card) => card.id);

/** Drops the kept build when it is for these commanders: the player saved that deck, or put it aside. */
export function forgetBuiltDeck(commanderIds: readonly CardId[]): void {
  const build = loadBuiltDeck();
  if (build && sameCommanders(idsOf(build.request.commanders), commanderIds)) clearBuiltDeck();
}

/** A deck with these commanders is in the account now: neither remembered copy is an unsaved deck any more. */
export function markDeckSaved(commanderIds: readonly CardId[], code: string): void {
  forgetBuiltDeck(commanderIds);
  const deck = peekSavedDeck();
  if (deck?.commanders && !deck.accountCode && sameCommanders(idsOf(deck.commanders), commanderIds)) updateSavedDeck({ accountCode: code });
}

/**
 * What the Save sheet should open on for a deck with these commanders, as the remembered deck holds it: a round's save
 * given up at sign-in is the built deck's choice too.
 */
export function rememberedSaveChoice(commanderIds: readonly CardId[]): { name: string | null; isPrivate: boolean } | null {
  const deck = peekSavedDeck();
  if (!deck?.commanders || deck.accountCode || !sameCommanders(idsOf(deck.commanders), commanderIds)) return null;
  return { name: deck.deckName ?? null, isPrivate: deck.isPublic === false };
}

/** The player cleared the deck: nothing of theirs stays remembered, the built one included (/privacy names Clear). */
export function discardRememberedDeck(): void {
  clearBuiltDeck();
  clearSavedDeck();
}

/**
 * The deck in this browser that isn't in an account: the built deck or the pasted one, whichever is newer. `build` also
 * comes with a pasted deck that began as it (taken into a round), for what its cards cost to buy without a collection.
 */
export type UnsavedDeck =
  | { kind: "build"; commanders: CardSummary[]; name: string | null; build: ReadyBuild }
  | { kind: "deck"; commanders: CardSummary[]; name: string | null; deck: SavedDeck; build: ReadyBuild | null };

export function readUnsavedDeck(): UnsavedDeck | null {
  const build = loadBuiltDeck();
  const stored = peekSavedDeck();
  const deck = stored && !stored.accountCode && stored.commanders && stored.deck ? stored : null;
  if (build && (!deck || build.savedAt >= (deck.savedAt ?? 0))) {
    return { kind: "build", commanders: build.request.commanders, name: build.request.savedAs?.name ?? null, build };
  }
  if (!deck?.commanders) return null;
  const began = build && sameCommanders(idsOf(build.request.commanders), idsOf(deck.commanders)) ? build : null;
  return { kind: "deck", commanders: deck.commanders, name: deck.deckName ?? null, deck, build: began };
}
