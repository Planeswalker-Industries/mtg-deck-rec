import {
  freeCardIds,
  NEW_CARD_SWAP_TARGETS,
  newCardOwnership,
  pickNewCardSwaps,
  suggestedNewCards,
  type NewCards,
  type NewCardSwap,
} from "@mtg/core/collection";
import { defaultIncludeGameChangers, isTournament, needsCommanderPick } from "@mtg/core/commander";
import type { ApiError, CardId, RecContext, SavedDeckSummary } from "@mtg/core/contract";
import { getApis } from "@/lib/api/client";
import { readDecklist } from "@/lib/read-decklist";

export type NewCardCheck =
  /** `compared`: how many of the deck's weak cards had their replacements read. */
  | { status: "done"; swaps: NewCardSwap[]; compared: number; tournament: boolean }
  | { status: "failed"; message: string }
  | { status: "limited"; message: string };

const failed = (error: Pick<ApiError, "code" | "message">): NewCardCheck => ({
  status: error.code === "RATE_LIMITED" ? "limited" : "failed",
  message: error.message,
});

/**
 * Checks one saved deck against the cards just added: its weakest cards (Cut, asked without a collection), then each
 * one's replacements (Swap, sent together) from a collection holding the new cards alone. That collection only
 * narrows which cards are suggested: a coverage read of the account's own says which of them have a copy no other
 * built deck holds, and the rest are dropped. Reads only; nothing is
 * saved and no rec event is logged.
 */
export async function checkDeckForNewCards(deck: Pick<SavedDeckSummary, "code">, newCards: NewCards): Promise<NewCardCheck> {
  const { actions, recs } = getApis();
  const saved = await actions.openSavedDeck({ code: deck.code });
  if (!saved.ok) return failed(saved.error);
  const read = await readDecklist(saved.data.text);
  if (!read.ok) return failed(read.error);
  const analysis = read.data.analysis;
  if (!analysis || needsCommanderPick(analysis.issues)) {
    return { status: "failed", message: "Couldn't read this deck's list. Open it to check its cards." };
  }

  const bracket = saved.data.bracket ?? analysis.estimatedBracket;
  const tournament = isTournament(bracket, saved.data.competitive ?? false);
  const context: RecContext = {
    deck: analysis.deck,
    bracket,
    bracketSource: saved.data.bracket ? "user" : "inferred",
    ...(tournament ? { competitive: true } : {}),
    includeGameChangers: defaultIncludeGameChangers(bracket),
    ownership: null,
  };
  const cuts = await recs.cut({ context, limit: NEW_CARD_SWAP_TARGETS });
  if (!cuts.ok) return failed(cuts.error);

  const only: RecContext = { ...context, ownership: newCardOwnership(newCards), ownershipMode: "only" };
  const swaps = await Promise.all(
    cuts.data.suggestions.map(async (cut) => ({ cut, answer: await recs.swap({ context: only, targetCardId: cut.card.id }) })),
  );
  const checked = [];
  for (const { cut, answer } of swaps) {
    if (answer.ok) checked.push({ cut, result: answer.data });
    // A card that has left the catalog has no replacements; anything else fails the check.
    else if (answer.error.code !== "NOT_FOUND") return failed(answer.error);
  }
  const suggested = suggestedNewCards(
    checked.map((c) => c.result),
    newCards,
  );
  let free = new Set<CardId>();
  if (suggested.cards.length > 0) {
    const covered = await actions.getDeckCoverage({ deck: suggested, ownership: { kind: "account", deckId: saved.data.deckId } });
    if (!covered.ok) return failed(covered.error);
    free = freeCardIds(covered.data.coverage);
  }
  const deckCardIds: CardId[] = [...analysis.deck.commanders, ...analysis.deck.cards.map((c) => c.cardId)];
  return { status: "done", swaps: pickNewCardSwaps(checked, newCards, deckCardIds, free), compared: checked.length, tournament };
}
