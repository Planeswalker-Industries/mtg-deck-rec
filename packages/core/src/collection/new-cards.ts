/**
 * Whether cards a player has just added belong in a deck they saved: which decks to offer, the collection a check
 * names (the new cards alone), and which of the engine's adds are candidates. Scores nothing and pairs nothing itself:
 * the adds are Add's, and `playedUpgrades` (`../shop/upgrades`) pairs them with the deck's cuts.
 */
import type {
  AddResult,
  AddSuggestion,
  Bracket,
  BracketLimits,
  BracketSignals,
  CardId,
  DeckInput,
  OwnershipInput,
  SavedDeckSummary,
} from '../contract';
import { categoryLimit, gameChangerLimit } from '../formats/commander/bracket';
import { commanderEvidence } from '../shop/upgrades';
import { isFrontLand } from '../scoring/add';
import type { DeckCoverage } from './coverage';

/** Decks offered after an import: enough to reach the ones in play without the list taking over the import page. */
export const NEW_CARD_DECKS_SHOWN = 5;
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
 * The adds that are cards just added: not in the deck already, and not an owned twin standing in under another name,
 * whose play counts are the other card's.
 */
export function newCardAdds(add: AddResult, newCards: NewCards, deckCardIds: readonly CardId[]): AddSuggestion[] {
  const inDeck = new Set(deckCardIds);
  return add.groups
    .flatMap((group) => group.suggestions)
    .filter((s) => newCards.copies.has(s.card.id) && !inDeck.has(s.card.id) && s.owned !== null && !s.owned.standsInFor);
}

/** How many of them (lands aside, which are never paired) the commander's decks can't say anything about yet. */
export function unjudgedCount(adds: readonly AddSuggestion[]): number {
  return adds.filter((s) => !isFrontLand(s.card.typeLine) && !commanderEvidence(s.corpus)).length;
}

/**
 * The adds as a list to read coverage for with the account's collection: the session collection they were asked with
 * knows nothing of the copies other built decks hold.
 */
export function coverageDeck(adds: readonly AddSuggestion[]): DeckInput {
  return { commanders: [], cards: adds.map((s) => ({ cardId: s.card.id, quantity: 1, section: 'main' as const })) };
}

/** The cards of a coverage read with a copy of their own that no other built deck holds. */
export function freeCardIds(coverage: DeckCoverage): Set<CardId> {
  return new Set(coverage.cards.filter((c) => c.allocations.some((a) => a.status === 'owned')).map((c) => c.cardId));
}

/**
 * Whether the deck's bracket has room for one more of a Game Changer: under the bracket's count, and under the count of
 * each official category the card is in (`PlayedUpgradesInput.allowGameChanger`).
 */
export function gameChangerRoom(
  bracket: Bracket,
  signals: Pick<BracketSignals, 'gameChangerCount' | 'gameChangerCategoryIds'>,
  limits: Pick<BracketLimits, 'gameChangerLimits' | 'categoryLimits' | 'gameChangerCategories'>,
): (cardId: number) => boolean {
  return (cardId) =>
    signals.gameChangerCount < gameChangerLimit(bracket, limits) &&
    limits.gameChangerCategories
      .filter((category) => category.cardIds.some((id) => id === cardId))
      .every((category) => (signals.gameChangerCategoryIds[category.key]?.length ?? 0) < categoryLimit(category.key, bracket, limits));
}
