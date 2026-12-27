import type { DeckId } from '../contract';

/*
 * Saving from the deck tool, as three states that can be true at once:
 *
 * - `OpenDeck`: the account deck being edited. Its auto-saves write into a deck that exists, the newest one wins, and
 *   they may run while anything below does.
 * - `NewDeckSaves`: a deck Buy or the Save sheet makes from the page. These run one after another, so a second save goes
 *   into the deck the first one made.
 * - `SaveMenu`: the open deck's Save changes or Save as copy. A copy is a second deck on purpose, so it needn't wait for
 *   the saves above, but only one of the two runs at a time.
 */

interface OpenDeckFields {
  deckId: DeckId;
  code: string;
  name: string;
  /**
   * The cards the account holds (`deckKey`), as last read or written: a round that has moved on from them is unsaved.
   * Absent until the opened deck is read.
   */
  saved?: string | undefined;
  /** Buy was pressed while it was open, so its writes are said beside Buy too. */
  bought?: boolean | undefined;
}

/** The account deck the tool is editing, and how its last write went. */
export type OpenDeck = OpenDeckFields &
  (
    | { status: 'saved' }
    /** `write` tells the newest write from one it replaced, whose answer changes nothing. */
    | { status: 'saving'; write: number }
    /** `message`: why the last write failed, so the player is told rather than losing work silently. */
    | { status: 'error'; message: string }
  );

/** The open deck as the player is told of it: "dirty" is a saved deck the round has moved on from. */
export type ShownOpenDeck = OpenDeck | (OpenDeckFields & { status: 'dirty' });

export type OpenDeckAction =
  | { type: 'writing'; write: number; bought?: boolean }
  | { type: 'written'; write: number; saved: string }
  | { type: 'refused'; write: number; message: string }
  | { type: 'renamed'; name: string }
  /** The deck just opened was read: these are the cards the account holds. */
  | { type: 'read'; saved: string };

const fieldsOf = ({ deckId, code, name, saved, bought }: OpenDeck): OpenDeckFields => ({ deckId, code, name, saved, bought });

/** A deck closed or replaced since a write began takes nothing from its answer. */
export function openDeckReducer(open: OpenDeck | null, action: OpenDeckAction): OpenDeck | null {
  if (!open) return null;
  const awaited = 'write' in action && open.status === 'saving' && open.write === action.write;
  switch (action.type) {
    case 'writing':
      return { ...fieldsOf(open), status: 'saving', write: action.write, bought: open.bought || action.bought };
    case 'written':
      return awaited ? { ...fieldsOf(open), status: 'saved', saved: action.saved } : open;
    case 'refused':
      return awaited ? { ...fieldsOf(open), status: 'error', message: action.message } : open;
    case 'renamed':
      return { ...open, name: action.name };
    case 'read':
      return open.saved === undefined ? { ...open, saved: action.saved } : open;
  }
}

/** Whether the working deck (its `deckKey`, null without one) has moved on from what the open deck's account copy holds. */
export const hasUnsavedChanges = (open: OpenDeck | null, workingKey: string | null): boolean =>
  open?.saved !== undefined && workingKey !== null && workingKey !== open.saved;

export const shownOpenDeck = (open: OpenDeck | null, workingKey: string | null): ShownOpenDeck | null =>
  open?.status === 'saved' && hasUnsavedChanges(open, workingKey) ? { ...open, status: 'dirty' } : open;

/** A save that makes a deck, or goes into the one made before it. */
export type NewDeckSave = {
  /** The deck's commanders as one comparable value. */
  commanders: string;
  /** Its cards (`deckKey`). */
  deck: string;
} & (
  | { by: 'sheet' }
  /** `content`: everything it writes, as one comparable value. */
  | { by: 'buy'; content: string }
);

/** The account deck a save from this page made. */
export interface MadeDeck {
  deckId: DeckId;
  code: string;
  name: string;
  commanders: string;
  /** Set by the Save sheet: only these cards go into it again, so another build never overwrites a deck that was kept. */
  onlyFor?: string | undefined;
  /** A Buy wrote it, which is said beside Buy. */
  bought: boolean;
}

export type NewDeckSaves =
  | { status: 'unsaved'; made: null }
  | { status: 'saving'; running: NewDeckSave; waiting: readonly NewDeckSave[]; made: MadeDeck | null }
  | { status: 'saved'; made: MadeDeck }
  | { status: 'failed'; failed: NewDeckSave; message: string; made: MadeDeck | null };

export type NewDeckSavesAction =
  | { type: 'asked'; save: NewDeckSave }
  /** The running save's answer. */
  | { type: 'landed'; deck: Pick<MadeDeck, 'deckId' | 'code' | 'name'> }
  | { type: 'refused'; message: string };

export const NO_NEW_DECK: NewDeckSaves = { status: 'unsaved', made: null };

/** The deck a save goes into: the one this page made for the same commanders, or null to make one. */
export function newDeckTarget({ made }: NewDeckSaves, save: Pick<NewDeckSave, 'commanders'> & { deck: string | null }): MadeDeck | null {
  if (!made || made.commanders !== save.commanders) return null;
  return made.onlyFor === undefined || made.onlyFor === save.deck ? made : null;
}

/** Whether a Buy asks for exactly what the save before it is already writing (a split cart's second button). */
const isRepeat = (last: NewDeckSave, save: NewDeckSave) =>
  last.by === 'buy' && save.by === 'buy' && last.commanders === save.commanders && last.content === save.content;

/** `asked` returns the same state when the save is a repeat of the one before it: nothing more is to be written. */
export function newDeckSavesReducer(state: NewDeckSaves, action: NewDeckSavesAction): NewDeckSaves {
  if (action.type === 'asked') {
    const { save } = action;
    if (state.status !== 'saving') return { status: 'saving', running: save, waiting: [], made: state.made };
    return isRepeat(state.waiting.at(-1) ?? state.running, save) ? state : { ...state, waiting: [...state.waiting, save] };
  }
  if (state.status !== 'saving') return state;
  const { running, waiting, made: before } = state;
  const made: MadeDeck | null =
    action.type === 'refused'
      ? before
      : {
          ...action.deck,
          commanders: running.commanders,
          ...(running.by === 'sheet' ? { onlyFor: running.deck } : {}),
          bought: running.by === 'buy' || (before?.deckId === action.deck.deckId && before.bought),
        };
  const [next, ...rest] = waiting;
  // A save still waiting writes the newer deck, so it is the one whose outcome is told.
  if (next) return { status: 'saving', running: next, waiting: rest, made };
  if (action.type === 'refused') return { status: 'failed', failed: running, message: action.message, made };
  return made ? { status: 'saved', made } : state;
}

/** What became of Buy's save of a deck with these commanders, as Buy says it. */
export function newDeckBuyStatus(
  state: NewDeckSaves,
  commanders: string,
): { status: 'idle' } | { status: 'saving' } | { status: 'saved'; code: string } | { status: 'error'; message: string } {
  const isBuy = (save: NewDeckSave) => save.by === 'buy' && save.commanders === commanders;
  if (state.status === 'saving' && [state.running, ...state.waiting].some(isBuy)) return { status: 'saving' };
  if (state.status === 'failed' && isBuy(state.failed)) return { status: 'error', message: state.message };
  const { made } = state;
  return made?.bought && made.commanders === commanders ? { status: 'saved', code: made.code } : { status: 'idle' };
}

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
