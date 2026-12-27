import type { DeckAnalysis, ImportDeckUrlResult, ResolvedLine } from '../contract';

/** A decklist as it was last read. */
export interface ReadDeck {
  /** The text it was read from: once the box holds another, the deck on screen is out of date. */
  text: string;
  lines: ResolvedLine[];
  /** Null until every line matched a card. */
  analysis: DeckAnalysis | null;
  /** The site its link was imported from. */
  importedFrom: { source: ImportDeckUrlResult['source']; url: string } | null;
  /** The pasted lines the deck is read without: left out as headings, or skipped by the player. */
  skipped: readonly string[];
  /** The round on this deck picks up the choices kept for it in this browser. */
  resumed?: boolean;
}

interface ReadingCounts {
  /**
   * Counts what the player asked for: each read, Clear and Cancel. A read lands only while the count is still the one it
   * started at, and so does whatever follows a read and has to wait (`stillAsked` in the web app's hook).
   */
  asked: number;
  /** Counts the decks: each read that landed and each Clear, so what builds on one can tell a new deck from the same one. */
  round: number;
}

/**
 * Where reading the decklist box stands. `held` is the deck on screen, which stays through a new read and after one that
 * failed. The box's own text is not part of this: whether it still holds the deck that was read is `isStale`.
 */
export type DeckReading<Remembered extends { text: string }> = ReadingCounts &
  (
    | { status: 'empty' }
    /** The deck from the last visit was put back in the box; it has not been read. */
    | { status: 'restored'; remembered: Remembered }
    | { status: 'reading'; held: ReadDeck | null }
    | { status: 'read'; held: ReadDeck }
    | { status: 'failed'; message: string; held: ReadDeck | null }
  );

export type DeckReadingAction<Remembered extends { text: string }> =
  | { type: 'restored'; remembered: Remembered }
  | { type: 'started' }
  /** `request`: the count the read started at. */
  | { type: 'landed'; request: number; deck: ReadDeck }
  | { type: 'failed'; request: number; message: string }
  /** The deck was read, but what the player asked to do with it can't be done. */
  | { type: 'blocked'; message: string }
  /** The player skipped every line of the list: there is no deck left to hold. */
  | { type: 'emptied'; message: string }
  /** The player went back to the deck on screen. */
  | { type: 'cancelled' }
  | { type: 'cleared' }
  /** The deck of `round` analyzed again: the same deck, with newer play rates. */
  | { type: 'refreshed'; round: number; analysis: DeckAnalysis };

export const NOTHING_READ: DeckReading<never> = { status: 'empty', asked: 0, round: 0 };

/** The deck on screen, whatever is being read over it; null before one was read. */
export const heldDeck = (state: DeckReading<{ text: string }>): ReadDeck | null =>
  state.status === 'empty' || state.status === 'restored' ? null : state.held;

/** Whether the read started at `request` is still the one waited for. */
export const awaitsRead = (state: DeckReading<{ text: string }>, request: number): boolean =>
  state.status === 'reading' && state.asked === request;

/** Whether the box no longer holds the text the deck on screen was read from. */
export const isStale = (state: DeckReading<{ text: string }>, boxText: string): boolean => {
  const held = heldDeck(state);
  return held !== null && held.text !== boxText;
};

export function deckReadingReducer<Remembered extends { text: string }>(
  state: DeckReading<Remembered>,
  action: DeckReadingAction<Remembered>,
): DeckReading<Remembered> {
  const { asked, round } = state;
  const held = heldDeck(state);
  switch (action.type) {
    case 'restored':
      // Never over a deck the player has since brought.
      return held !== null || state.status === 'reading' ? state : { status: 'restored', remembered: action.remembered, asked, round };
    case 'started':
      return { status: 'reading', held, asked: asked + 1, round };
    case 'landed':
      return awaitsRead(state, action.request) ? { status: 'read', held: action.deck, asked, round: round + 1 } : state;
    case 'failed':
      return awaitsRead(state, action.request) ? { status: 'failed', message: action.message, held, asked, round } : state;
    case 'blocked':
      return { status: 'failed', message: action.message, held, asked, round };
    case 'emptied':
      return { status: 'failed', message: action.message, held: null, asked, round };
    case 'cancelled':
      // Back on the deck that was read, what stopped the last try says nothing about it.
      if (held) return { status: 'read', held, asked: asked + 1, round };
      return state.status === 'reading' ? { status: 'empty', asked: asked + 1, round } : { ...state, asked: asked + 1 };
    case 'cleared':
      return { status: 'empty', asked: asked + 1, round: round + 1 };
    case 'refreshed': {
      if (state.status === 'empty' || state.status === 'restored') return state;
      if (action.round !== round || !state.held?.analysis) return state;
      return { ...state, held: { ...state.held, analysis: action.analysis } };
    }
  }
}

/** What a deck's lists were made for: its round, and the count of times they were asked for. */
export interface ListsAsked {
  round: number;
  lists: number;
}

/**
 * What analyzing the deck again may still replace, by what happened while it ran. Another deck: nothing. The same deck
 * under a setting the player changed meanwhile: the analysis, but not the lists, which were asked for with that setting.
 */
export function refreshTakes(before: ListsAsked, now: ListsAsked): 'nothing' | 'analysis' | 'everything' {
  if (before.round !== now.round) return 'nothing';
  return before.lists === now.lists ? 'everything' : 'analysis';
}
