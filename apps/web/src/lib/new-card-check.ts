import { coverageDeck, freeCardIds, newCardAdds, newCardOwnership, unjudgedCount, type NewCards } from "@mtg/core/collection";
import { defaultIncludeGameChangers, isTournament, needsCommanderPick } from "@mtg/core/commander";
import type {
  AddSuggestion,
  ApiError,
  Bracket,
  CardId,
  CutSuggestion,
  DeckAnalysis,
  RecContext,
  SavedDeckSummary,
} from "@mtg/core/contract";
import type { DeckEntry } from "@mtg/core/scoring";
import { getApis } from "@/lib/api/client";
import { ADDS_PER_TYPE } from "@/lib/constants";
import { readDecklist } from "@/lib/read-decklist";

/** What a check read of one deck. The swaps are paired from it on screen, once Deck stats and the cuts' tags are in. */
export interface NewCardRead {
  analysis: DeckAnalysis;
  /** The main deck and its commanders, for Deck stats. */
  entries: DeckEntry[];
  bracket: Bracket;
  competitive: boolean;
  cuts: CutSuggestion[];
  /** The new cards with a copy no other built deck holds, as adds to this deck. */
  incoming: AddSuggestion[];
  /** New cards the commander's decks have too little play data on to judge. */
  unjudged: number;
  /** The commander has too few decks for any play rate, so nothing could be compared. */
  noDecks: boolean;
}

export type NewCardCheck =
  { status: "read"; read: NewCardRead } | { status: "failed"; message: string } | { status: "limited"; message: string };

const failed = (error: Pick<ApiError, "code" | "message">): NewCardCheck => ({
  status: error.code === "RATE_LIMITED" ? "limited" : "failed",
  message: error.message,
});

/**
 * Reads one saved deck against the cards just added: the deck as it is now, then, together, Add from a collection
 * holding the new cards alone and Cut without a collection. That collection only narrows which cards are suggested: a
 * coverage read of the account's own says which of them have a copy no other built deck holds, and the rest are
 * dropped. Reads only; nothing is saved and no rec event is logged.
 */
export async function checkDeckForNewCards(deck: Pick<SavedDeckSummary, "code">, newCards: NewCards): Promise<NewCardCheck> {
  const { actions, recs } = getApis();
  const saved = await actions.openSavedDeck({ code: deck.code });
  if (!saved.ok) return failed(saved.error);
  const list = await readDecklist(saved.data.text);
  if (!list.ok) return failed(list.error);
  const { analysis, lines } = list.data;
  if (!analysis || needsCommanderPick(analysis.issues)) {
    return { status: "failed", message: "Couldn't read this deck's list. Open it to check its cards." };
  }

  const bracket = saved.data.bracket ?? analysis.estimatedBracket;
  const competitive = isTournament(bracket, saved.data.competitive ?? false);
  const context: RecContext = {
    deck: analysis.deck,
    bracket,
    bracketSource: saved.data.bracket ? "user" : "inferred",
    ...(competitive ? { competitive: true } : {}),
    includeGameChangers: defaultIncludeGameChangers(bracket),
    ownership: null,
  };
  const [add, cut] = await Promise.all([
    recs.add({ context: { ...context, ownership: newCardOwnership(newCards), ownershipMode: "only" }, limitPerCategory: ADDS_PER_TYPE }),
    recs.cut({ context }),
  ]);
  if (!add.ok) return failed(add.error);
  if (!cut.ok) return failed(cut.error);

  const deckCardIds: CardId[] = [...analysis.deck.commanders, ...analysis.deck.cards.map((c) => c.cardId)];
  const candidates = newCardAdds(add.data, newCards, deckCardIds);
  let incoming: AddSuggestion[] = [];
  if (candidates.length > 0) {
    const covered = await actions.getDeckCoverage({
      deck: coverageDeck(candidates),
      ownership: { kind: "account", deckId: saved.data.deckId },
    });
    if (!covered.ok) return failed(covered.error);
    const free = freeCardIds(covered.data.coverage);
    incoming = candidates.filter((s) => free.has(s.card.id));
  }

  const cards = new Map(lines.flatMap((l) => (l.resolution.status === "resolved" ? [[l.resolution.card.id, l.resolution.card]] : [])));
  const inMain = [
    ...analysis.deck.commanders.map((cardId) => ({ cardId, quantity: 1 })),
    ...analysis.deck.cards.filter((c) => c.section === "main"),
  ];
  return {
    status: "read",
    read: {
      analysis,
      entries: inMain.flatMap((c) => {
        const card = cards.get(c.cardId);
        return card ? [{ card, quantity: c.quantity }] : [];
      }),
      bracket,
      competitive,
      cuts: cut.data.suggestions,
      incoming,
      unjudged: unjudgedCount(candidates),
      noDecks: add.data.confidence === "none",
    },
  };
}
