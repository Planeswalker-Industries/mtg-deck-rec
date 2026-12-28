import type { DeckId } from '../contract';

/*
 * Saving from the deck tool, as two states that can be true at once:
 *
 * - `OpenDeck`: the account deck being edited. Its auto-saves write into a deck that exists, the newest one wins, and
 *   they may run while anything below does.
 * - `SaveMenu`: the open deck's Save changes or Save as copy, one at a time.
 *
 * A deck Buy or the Save sheet makes from the page needs neither: its id is made before it is saved (`new-deck.ts`).
 */

interface DeckWritesFields {
  /**
   * The cards the account holds (`deckKey`), as last read or written: a round that has moved on from them is unsaved.
   * Absent until the opened deck is read.
   */
  saved?: string | undefined;
  /** Buy was pressed while it was open, so its writes are said beside Buy too. */
  bought?: boolean | undefined;
}

/** How writing to the open account deck goes. Which deck that is, the draft says (`DraftAccount`). */
export type DeckWrites = DeckWritesFields &
  (
    | { status: 'saved' }
    /** `write` tells the newest write from one it replaced, whose answer changes nothing. */
    | { status: 'saving'; write: number }
    /** `message`: why the last write failed, so the player is told rather than losing work silently. */
    | { status: 'error'; message: string }
  );

interface OpenDeckIdentity {
  deckId: DeckId;
  code: string;
  name: string;
}

/** The account deck the tool is editing, and how its last write went. */
export type OpenDeck = OpenDeckIdentity & DeckWrites;

/** The open deck as the player is told of it: "dirty" is a saved deck the round has moved on from. */
export type ShownOpenDeck = OpenDeck | (OpenDeckIdentity & DeckWritesFields & { status: 'dirty' });

export type DeckWritesAction =
  /** Another deck is open, or none: what became of the last one's writes says nothing about it. `saved`: when known. */
  | { type: 'opened'; saved?: string }
  | { type: 'writing'; write: number; bought?: boolean }
  | { type: 'written'; write: number; saved: string }
  | { type: 'refused'; write: number; message: string }
  /** The deck just opened was read: these are the cards the account holds. */
  | { type: 'read'; saved: string };

export const NOTHING_WRITTEN: DeckWrites = { status: 'saved' };

const fieldsOf = ({ saved, bought }: DeckWrites): DeckWritesFields => ({ saved, bought });

/** A deck closed or replaced since a write began takes nothing from its answer. */
export function deckWritesReducer(open: DeckWrites, action: DeckWritesAction): DeckWrites {
  const awaited = 'write' in action && open.status === 'saving' && open.write === action.write;
  switch (action.type) {
    case 'opened':
      return { status: 'saved', saved: action.saved };
    case 'writing':
      return { ...fieldsOf(open), status: 'saving', write: action.write, bought: open.bought || action.bought };
    case 'written':
      return awaited ? { ...fieldsOf(open), status: 'saved', saved: action.saved } : open;
    case 'refused':
      return awaited ? { ...fieldsOf(open), status: 'error', message: action.message } : open;
    case 'read':
      return open.saved === undefined ? { ...open, saved: action.saved } : open;
  }
}

/** Whether the working deck (its `deckKey`, null without one) has moved on from what the open deck's account copy holds. */
export const hasUnsavedChanges = (open: OpenDeck | null, workingKey: string | null): boolean =>
  open?.saved !== undefined && workingKey !== null && workingKey !== open.saved;

export const shownOpenDeck = (open: OpenDeck | null, workingKey: string | null): ShownOpenDeck | null =>
  open?.status === 'saved' && hasUnsavedChanges(open, workingKey) ? { ...open, status: 'dirty' } : open;

/** The open deck's Save menu: what runs, or what became of the last press. */
export type SaveMenu = {
  /** The round's deck as last saved as a copy (`deckKey`): leaving it then loses nothing. It outlasts the message. */
  copied: string | null;
} & (
  | { status: 'idle' }
  | { status: 'saving'; action: 'changes' | 'copy' }
  | { status: 'copied'; name: string; code: string }
  | { status: 'failed'; action: 'changes' | 'copy'; message: string }
);

export type SaveMenuAction =
  | { type: 'pressed'; action: 'changes' | 'copy' }
  | { type: 'copied'; deck: string; name: string; code: string }
  | { type: 'failed'; message: string }
  /** Save changes is through. */
  | { type: 'finished' }
  | { type: 'newRound' };

export const IDLE_SAVE_MENU: SaveMenu = { status: 'idle', copied: null };

export function saveMenuReducer(state: SaveMenu, action: SaveMenuAction): SaveMenu {
  const { copied } = state;
  // While one runs, only its own answer counts: a second press waits for the menu, and a new round doesn't hide it.
  if (action.type === 'pressed') return state.status === 'saving' ? state : { status: 'saving', action: action.action, copied };
  if (action.type === 'newRound') return state.status === 'saving' || state.status === 'idle' ? state : { status: 'idle', copied };
  if (state.status !== 'saving') return state;
  switch (action.type) {
    case 'copied':
      return { status: 'copied', name: action.name, code: action.code, copied: action.deck };
    case 'failed':
      return { status: 'failed', action: state.action, message: action.message, copied };
    case 'finished':
      return { status: 'idle', copied };
  }
}
