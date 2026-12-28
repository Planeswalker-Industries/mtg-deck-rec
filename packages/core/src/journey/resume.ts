import type { Bracket, DeckInput } from '../contract';
import { deckKey, type JourneyState } from './journey';

/** A round as the browser keeps it, with what it was made for. */
export interface StoredRound {
  state: JourneyState;
  /** The account deck the round was made on; absent for a deck only the browser held, and in rounds kept before this was. */
  accountCode?: string | undefined;
  /** The bracket its suggestions were asked for at; absent in the same older rounds. */
  bracket?: Bracket | undefined;
}

/** The deck the tool is opening, as it stands now. */
export interface OpenedDeck {
  base: DeckInput;
  /** Set for one of the player's saved decks. */
  accountCode?: string | undefined;
  bracket?: Bracket | undefined;
}

/** Whether the round was made at another bracket than the deck opens at now. */
export const madeAtAnotherBracket = (stored: StoredRound, bracket: Bracket | undefined): boolean =>
  stored.bracket !== undefined && bracket !== undefined && stored.bracket !== bracket;

/**
 * The stored round to carry on with, or null when it isn't this deck's. The list has to be the one the round started
 * from, and a saved deck takes only a round made on that very deck: another saved deck with the same list starts its
 * own. A round made at another bracket that had gone past Review lands on it, since Swap and Finish showed what fit the
 * old one; its choices stay. The round goes on from the deck as it is now, so what the key leaves out (the companion)
 * is today's.
 */
export function resumedRound(stored: StoredRound, deck: OpenedDeck): JourneyState | null {
  if (deckKey(stored.state.base) !== deckKey(deck.base)) return null;
  if (deck.accountCode !== undefined && stored.accountCode !== deck.accountCode) return null;
  const rebracketed = madeAtAnotherBracket(stored, deck.bracket);
  const past = stored.state.phase === 'replace' || stored.state.phase === 'review';
  return { ...stored.state, base: deck.base, ...(rebracketed && past ? { phase: 'fix' as const } : {}) };
}
