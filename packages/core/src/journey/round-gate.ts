import type { Bracket, DeckAnalysis, IsoDateTime, ResolvedLine } from '../contract';

/*
 * What stands between the decklist box and the deck's round: what was asked of the list, the warnings on the way and the
 * waits. Reading the box itself is `DeckReading`; what is on screen from the two is `deckScreen`'s.
 */

/** A deck on its way into its round. */
export interface GatedDeck {
  analysis: DeckAnalysis;
  lines: readonly ResolvedLine[];
}

/** A deck stronger than the bracket asked for: the round would bring it down. */
export interface BracketWarning {
  status: 'bracketWarning';
  estimated: Bracket;
  chosen: Bracket;
  deck: GatedDeck;
}

/** A deck whose missing copies already cost more than Max to spend. */
export interface BudgetWarning {
  status: 'budgetWarning';
  costUsd: number;
  asOf: IsoDateTime | null;
  spendUsd: number;
  deck: GatedDeck;
}

export interface PasteForm {
  status: 'form';
  /** What was asked of the list, which is what follows once its unmatched lines are settled. */
  asked: 'analyze' | 'fit';
  /** A deck that was read has its round under the form while it is edited, or held back until the player goes on. */
  round: 'behind' | 'held';
  /** The field a warning's Cancel came back to, for when its dialog hands focus back. */
  focus: 'bracket' | 'budget' | null;
  /** The player waved away the question whether to carry on with the last visit's deck, which stays in the box. */
  waved: boolean;
}

export type RoundGate =
  | ({
      /** Home's "Save deck": the Save sheet opens with the round. */
      thenSave: boolean;
    } & (
      | PasteForm
      /** Reading the collection, to fit the list to it. */
      | { status: 'fitting' }
      | BracketWarning
      /** Reading the store's prices, to hold the deck against Max to spend. */
      | { status: 'checkingBudget' }
      | BudgetWarning
    ))
  /**
   * Through to the round. `opening`: straight from the built deck, with a shuffle over the page until the round's first step
   * has its cards. The built deck is still on screen under it until the address changes.
   */
  | { status: 'round'; opening: boolean };

export type RoundGateAction =
  /** Analyze or Fit it to my collection was pressed, or the last visit's deck is carried on with. */
  | { type: 'asked'; asked: 'analyze' | 'fit'; thenSave?: boolean }
  | { type: 'fitting' }
  | { type: 'overBracket'; estimated: Bracket; chosen: Bracket; deck: GatedDeck }
  | { type: 'checkingBudget' }
  | { type: 'overBudget'; costUsd: number; asOf: IsoDateTime | null; spendUsd: number; deck: GatedDeck }
  /** Back to the form alone: a warning's Cancel, or a collection that couldn't be read. */
  | { type: 'sentBack' }
  /** The round, or the built deck that was made of its list, takes over. */
  | { type: 'opened'; opening?: boolean }
  /** The round's first step has its cards. */
  | { type: 'settled' }
  /** The round's decklist is opened for editing. */
  | { type: 'edited' }
  /** The form's Cancel: back to the deck that was read. */
  | { type: 'cancelled' }
  | { type: 'cleared' }
  | { type: 'waved' };

const FORM = { status: 'form', asked: 'analyze', round: 'behind', focus: null, waved: false } as const satisfies PasteForm;

export const AT_THE_FORM: PasteForm & { thenSave: boolean } = { ...FORM, thenSave: false };

/** A deck that was read has a round that must stay off the screen. */
const holdsRound = (state: RoundGate) => state.status !== 'round' && (state.status !== 'form' || state.round === 'held');

export function roundGateReducer(state: RoundGate, action: RoundGateAction): RoundGate {
  const thenSave = state.status !== 'round' && state.thenSave;
  switch (action.type) {
    case 'asked':
      return {
        ...FORM,
        asked: action.asked,
        round: holdsRound(state) ? 'held' : 'behind',
        thenSave: thenSave || action.thenSave === true,
      };
    case 'fitting':
      return { status: 'fitting', thenSave };
    case 'overBracket': {
      const { estimated, chosen, deck } = action;
      return { status: 'bracketWarning', estimated, chosen, deck, thenSave };
    }
    case 'checkingBudget':
      return { status: 'checkingBudget', thenSave };
    case 'overBudget': {
      if (state.status !== 'checkingBudget') return state;
      const { costUsd, asOf, spendUsd, deck } = action;
      return { status: 'budgetWarning', costUsd, asOf, spendUsd, deck, thenSave };
    }
    case 'sentBack': {
      const focus = state.status === 'bracketWarning' ? 'bracket' : state.status === 'budgetWarning' ? 'budget' : null;
      return { ...FORM, round: 'held', focus, thenSave };
    }
    case 'opened':
      return { status: 'round', opening: action.opening === true };
    case 'settled':
      return state.status === 'round' && state.opening ? { status: 'round', opening: false } : state;
    case 'edited':
      return state.status === 'round' ? AT_THE_FORM : state;
    case 'cancelled':
      return { status: 'round', opening: false };
    case 'cleared':
      return AT_THE_FORM;
    case 'waved':
      return state.status === 'form' ? { ...state, waved: true } : { ...AT_THE_FORM, waved: true };
  }
}
