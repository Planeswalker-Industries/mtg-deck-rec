import type { DeckAnalysis, DeckInput, ImportDeckUrlResult, ResolvedLine } from '../contract';
import type { DraftSlot } from './draft';

/** A decklist as it was last read. */
export interface ReadDeck {
  /** The ask it answers (`Asked`): another reading is another version, so what builds on the deck can tell it from the last. */
  version: number;
  /** The text it was read from: once the box holds another, the deck on screen is out of date. */
  text: string;
  lines: ResolvedLine[];
  /** Null until every line matched a card. */
  analysis: DeckAnalysis | null;
  /** The site its link was imported from. */
  importedFrom: { source: ImportDeckUrlResult['source']; url: string } | null;
  /** The pasted lines the deck is read without: left out as headings, or skipped by the player. */
  skipped: readonly string[];
  /** The deck the player brought, when a round's result was read in its place. */
  origin?: DeckInput | null;
}

/**
 * Where reading the decklist box stands. `held` is the deck on screen, which stays through a new read and after one that
 * failed. Whether an answer is still wanted is not asked here but of the drafts (`stillFor`), before it is sent. The box's
 * own text is not part of this either: whether it still holds the deck that was read is `isStale`. `putBack`: until a list
 * is read, the last visit's deck is still only put back (`isPutBack`). `slot`: which of the two drafts the tool works on.
 */
export type DeckReading = { slot: DraftSlot } & (
  | { status: 'empty' }
  /** The deck from the last visit was put back in the box; it has not been read. */
  | { status: 'restored' }
  | { status: 'reading'; held: ReadDeck | null; putBack?: true }
  | { status: 'read'; held: ReadDeck }
  | { status: 'failed'; message: string; held: ReadDeck | null; putBack?: true }
);

export type DeckReadingAction =
  | { type: 'restored'; slot: DraftSlot }
  /** An account deck is to be read: it is the pasted draft from here on, whatever was on screen. */
  | { type: 'opened' }
  | { type: 'started' }
  | { type: 'landed'; slot: DraftSlot; deck: ReadDeck }
  /** The list couldn't be read, or what the player asked to do with it can't be done. */
  | { type: 'failed'; message: string }
  /** The player skipped every line of the list: there is no deck left to hold. */
  | { type: 'emptied'; message: string }
  /** The player went back to the deck on screen. */
  | { type: 'cancelled' }
  | { type: 'cleared' }
  /** The deck on screen analyzed again: the same deck, with newer play rates. */
  | { type: 'refreshed'; analysis: DeckAnalysis };

export const NOTHING_READ: DeckReading = { status: 'empty', slot: 'pasted' };

/** The deck on screen, whatever is being read over it; null before one was read. */
export const heldDeck = (state: DeckReading): ReadDeck | null =>
  state.status === 'empty' || state.status === 'restored' ? null : state.held;

/** Whether the box no longer holds the text the deck on screen was read from. */
export const isStale = (state: DeckReading, boxText: string): boolean => {
  const held = heldDeck(state);
  return held !== null && held.text !== boxText;
};

/**
 * Whether the deck in progress is only the last visit's, put back and not read on this one, whatever became of a try to read
 * it. The account deck it may have been isn't open then: another list would be written over it.
 */
export const isPutBack = (state: DeckReading): boolean =>
  state.status === 'restored' || ((state.status === 'reading' || state.status === 'failed') && state.putBack === true);

export function deckReadingReducer(state: DeckReading, action: DeckReadingAction): DeckReading {
  const held = heldDeck(state);
  const { slot } = state;
  const putBack = isPutBack(state) ? { putBack: true as const } : {};
  switch (action.type) {
    case 'restored':
      // Never over a deck the player has since brought.
      return held !== null || state.status === 'reading' ? state : { status: 'restored', slot: action.slot };
    case 'opened':
      return { ...state, slot: 'pasted' };
    case 'started':
      return { status: 'reading', slot, held, ...putBack };
    case 'landed':
      return { status: 'read', slot: action.slot, held: action.deck };
    case 'failed':
      return { status: 'failed', slot, message: action.message, held, ...putBack };
    case 'emptied':
      return { status: 'failed', slot, message: action.message, held: null };
    case 'cancelled':
      // Back on the deck that was read, what stopped the last try says nothing about it.
      if (held) return { status: 'read', slot, held };
      if (isPutBack(state)) return { status: 'restored', slot };
      return state.status === 'reading' ? { status: 'empty', slot } : state;
    case 'cleared':
      return NOTHING_READ;
    case 'refreshed':
      if (state.status === 'empty' || state.status === 'restored' || !state.held?.analysis) return state;
      return { ...state, held: { ...state.held, analysis: action.analysis } };
  }
}
