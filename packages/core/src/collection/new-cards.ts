/**
 * Whether cards a player has just added belong in a deck they saved: which decks to offer, the collection a check
 * names (the new cards alone), and which of the engine's swaps to show. Scores nothing itself: the targets are the
 * deck's cut suggestions and the replacements are Swap's, in their order.
 */
import type {
  CardId,
  CardSummary,
  CutReason,
  CutSuggestion,
  DeckInput,
  OwnershipInput,
  SavedDeckSummary,
  SwapResult,
  SwapSuggestion,
} from '../contract';
import { PLAY_MARK_MIN_SHARE } from '../journey/compare';
import { comparablePlayRates } from '../journey/impact';
import type { DeckCoverage } from './coverage';

/** Decks offered after an import: enough to reach the ones in play without the list taking over the import page. */
export const NEW_CARD_DECKS_SHOWN = 5;
/** Weak cards of a deck whose replacements one check reads, all at once: one Swap request each. */
export const NEW_CARD_SWAP_TARGETS = 5;
/** Swaps shown for one deck: a short list the player can act on. */
export const NEW_CARD_SWAPS_SHOWN = 3;

/** Built decks first, then the most recently changed. */
export function decksToOffer(decks: readonly SavedDeckSummary[]): SavedDeckSummary[] {
  return [...decks]
    .sort((a, b) => Number(b.isBuilt) - Number(a.isBuilt) || b.updatedAt.localeCompare(a.updatedAt))
    .slice(0, NEW_CARD_DECKS_SHOWN);
}

/** The cards one import added: copies by card id. */
export interface NewCards {
  catalogEpoch: string;
  copies: ReadonlyMap<CardId, number>;
}

/** The batch with these matched rows added to it (a new batch when there is none yet). */
export function withNewCards(
  batch: NewCards | null,
  rows: readonly { cardId: CardId; quantity: number }[],
  catalogEpoch: string,
): NewCards {
  const copies = new Map(batch?.copies);
  for (const row of rows) copies.set(row.cardId, (copies.get(row.cardId) ?? 0) + row.quantity);
  return { catalogEpoch, copies };
}

/** A collection holding the new cards alone, so an 'only' mode request can suggest nothing else. */
export function newCardOwnership({ catalogEpoch, copies }: NewCards): OwnershipInput {
  return { kind: 'session', catalogEpoch, ownedCardIds: [...copies.keys()], quantities: [...copies.values()] };
}

/**
 * The new cards any of the answers suggests, as a list to read coverage for with the account's collection: the session
 * collection the swaps were asked with knows nothing of the copies other built decks hold.
 */
export function suggestedNewCards(results: readonly SwapResult[], newCards: NewCards): DeckInput {
  const ids = new Set(results.flatMap((r) => r.suggestions.map((s) => s.card.id)).filter((id) => newCards.copies.has(id)));
  return { commanders: [], cards: [...ids].map((cardId) => ({ cardId, quantity: 1, section: 'main' as const })) };
}

/** The cards of a coverage read with a copy of their own that no other built deck holds. */
export function freeCardIds(coverage: DeckCoverage): Set<CardId> {
  return new Set(coverage.cards.filter((c) => c.allocations.some((a) => a.status === 'owned')).map((c) => c.cardId));
}

export interface NewCardSwap {
  out: CardSummary;
  /** Why the deck's card is a weak one (Cut's reasons). */
  outReasons: readonly CutReason[];
  in: SwapSuggestion;
  /** Both play rates were counted over the same decks, and the new card's is higher by a mark's worth. */
  playedMore: boolean;
}

const isBasic = (card: CardSummary) => /\bBasic\b/.test(card.typeLine);

/**
 * The new card's play rate minus the deck card's, when the two were counted over the same decks and differ by enough
 * to be said (`compareCards`' own line); 0 otherwise, so a card with little play data is neither raised nor lowered.
 */
function playGap(cut: CutSuggestion, suggestion: SwapSuggestion): number {
  if (!cut.corpus || !suggestion.corpus || !comparablePlayRates(cut.corpus, suggestion.corpus)) return 0;
  const gap = suggestion.corpus.inclusionRate - cut.corpus.inclusionRate;
  return Math.abs(gap) >= PLAY_MARK_MIN_SHARE ? gap : 0;
}

/**
 * The swaps to show, one per deck card, at most `NEW_CARD_SWAPS_SHOWN`, in the deck cards' order (weakest first).
 * Swap's answer carries no comparison with the card replaced, so the evidence used is the play rate's own mark:
 *
 * - first, a new card played more than the deck's card, whichever rung of the swap ladder found it;
 * - then, for the room left, a new card found by shared tags (the buy list's rung) where the rates say nothing either
 *   way. One played less is taken only for a card that has to go.
 *
 * Never suggested: a card that is not new, has no free copy (`free`), is in the deck or listed for another card, is a
 * basic land, has the same rules as the card it would replace, or would add a second Game Changer that no Game Changer
 * makes room for (Swap checks the bracket one move at a time).
 */
export function pickNewCardSwaps(
  checked: readonly { cut: CutSuggestion; result: SwapResult }[],
  newCards: NewCards,
  deckCardIds: readonly CardId[],
  free: ReadonlySet<CardId>,
): NewCardSwap[] {
  const inDeck = new Set(deckCardIds);
  const taken = new Set<CardId>();
  const picks = new Map<number, NewCardSwap>();
  let addsGameChanger = false;
  const pick = (accepts: (cut: CutSuggestion, suggestion: SwapSuggestion) => boolean) => {
    for (const [index, { cut, result }] of checked.entries()) {
      if (picks.size >= NEW_CARD_SWAPS_SHOWN) return;
      if (picks.has(index)) continue;
      const best = result.suggestions.find(
        (s) =>
          newCards.copies.has(s.card.id) &&
          free.has(s.card.id) &&
          !inDeck.has(s.card.id) &&
          !taken.has(s.card.id) &&
          !isBasic(s.card) &&
          !s.functionalTwin &&
          !(addsGameChanger && s.card.gameChanger && !cut.card.gameChanger) &&
          accepts(cut, s),
      );
      if (!best) continue;
      taken.add(best.card.id);
      addsGameChanger ||= best.card.gameChanger && !cut.card.gameChanger;
      picks.set(index, { out: cut.card, outReasons: cut.reasons, in: best, playedMore: playGap(cut, best) > 0 });
    }
  };
  pick((cut, s) => playGap(cut, s) > 0);
  pick((cut, s) => s.match === 'tags' && (cut.severity === 'mandatory' || playGap(cut, s) === 0));
  return [...picks].sort(([a], [b]) => a - b).map(([, swap]) => swap);
}
