import type { CardId } from "@mtg/core/contract";
import { askedFor, DRAFT_SLOTS, isUnsaved, makeDeckId, sameCommanders, type ReadyBuild } from "@mtg/core/journey";
import { changeDrafts, currentDrafts, holdDraft } from "@/lib/draft-store";

/*
 * The built draft (`draft-store.ts`) as the built page reads and writes it. The viewer's collection isn't stored with a
 * build: it is read where it lives when the deck comes back.
 */

/** Keeps the build, replacing the one kept before. */
export function saveBuiltDeck(build: ReadyBuild): void {
  const asked = askedFor(changeDrafts({ type: "asked", slot: "built", deckId: makeDeckId() }), "built");
  if (asked) changeDrafts({ type: "built", asked, build });
}

/**
 * The kept build, for the page that goes on with it; null when there is none, or the account has it: that deck waits in
 * My decks.
 */
export function loadBuiltDeck(): ReadyBuild | null {
  const { built } = currentDrafts();
  if (!built?.build || !isUnsaved(built)) return null;
  holdDraft("built");
  return built.build;
}

/**
 * What the Save sheet should open on for a deck with these commanders, as an unsaved draft holds it: a round's save given
 * up at sign-in is the built deck's choice too. Private if any of them says so.
 */
export function rememberedSaveChoice(commanderIds: readonly CardId[]): { name: string | null; isPrivate: boolean } | null {
  const { pasted, built } = currentDrafts();
  const kept = [pasted, built].flatMap((draft) =>
    draft &&
    isUnsaved(draft) &&
    sameCommanders(
      draft.commanders.map((card) => card.id),
      commanderIds,
    )
      ? [draft]
      : [],
  );
  if (kept.length === 0) return null;
  return { name: kept.find((draft) => draft.name !== null)?.name ?? null, isPrivate: kept.some((draft) => draft.isPrivate) };
}

/** The player cleared the deck: nothing of theirs stays remembered, the built one included (/privacy names Clear). */
export function discardRememberedDeck(): void {
  changeDrafts({ type: "cleared", slots: DRAFT_SLOTS });
}
