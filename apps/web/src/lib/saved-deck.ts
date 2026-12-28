import type { StatChoices } from "@mtg/core/contract";
import {
  askedFor,
  buildDecklist,
  builtDeckOf,
  builtPlacement,
  makeDeckId,
  resumedRound,
  type DeckDraft,
  type JourneyState,
  type OpenedDeck,
  type ReadyBuild,
} from "@mtg/core/journey";
import { changeDrafts, currentDrafts } from "@/lib/draft-store";

/**
 * Keeps a build as the pasted deck too, with what the Save sheet was told, as the player is sent to sign in: its round's
 * page asks for the deck there.
 */
export function rememberBuild(
  { request, result, upgrade }: ReadyBuild,
  { statChoices, name, isPrivate }: { statChoices: StatChoices; name: string; isPrivate: boolean },
): void {
  const asked = askedFor(changeDrafts({ type: "asked", slot: "pasted", deckId: makeDeckId() }), "pasted");
  if (!asked) return;
  const { bracket, competitive = false } = request;
  const settings = { bracket, competitive, budget: upgrade?.budget ?? request.budget ?? null, statChoices };
  changeDrafts({
    type: "read",
    asked,
    list: { text: buildDecklist(result), importedFrom: null, deck: builtDeckOf(result), commanders: result.commanderKey.commanders },
    how: { as: "taken", settings, name, isPrivate, placement: builtPlacement(result) },
  });
}

/** The pasted deck from the last visit, for the decklist box. */
export function lastPasted(): DeckDraft | null {
  const { pasted, built } = currentDrafts();
  // A build whose round was under way before there were drafts: that round's page asks for the deck here.
  if (pasted || !built?.round) return pasted;
  return changeDrafts({ type: "put", slot: "pasted", draft: { ...built, build: null } }).pasted;
}

/** The kept round to carry on with for the deck being opened, or null when none was kept for it (`resumedRound`). */
export function loadJourney(deck: OpenedDeck): JourneyState | null {
  const { pasted, built } = currentDrafts();
  for (const draft of [pasted, built]) {
    const state = draft?.round && resumedRound(draft.round, deck);
    if (state) return state;
  }
  return null;
}
