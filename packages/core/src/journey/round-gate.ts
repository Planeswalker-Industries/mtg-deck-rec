import type { Bracket, DeckAnalysis, IsoDateTime, ResolvedLine } from '../contract';

/*
 * What stands between the decklist box (/upgrade) and the deck's round (/upgrade/deck): what was asked of the list, the
 * warnings on the way and the waits. Reading the box itself is `DeckReading`; which of the two is on screen, the address says.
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
  /** The field a warning's Cancel came back to, for when its dialog hands focus back. */
  focus: 'bracket' | 'budget' | null;
  /** The player waved away the question whether to carry on with the last visit's deck, which stays in the box. */
  waved: boolean;
  /** Why the saved deck a link named couldn't be opened. */
  refused: string | null;
}

export type RoundGate = {
  /** Home's "Save deck": the Save sheet opens with the round, however much is asked on the way. */
  thenSave: boolean;
} & (
  | PasteForm
  /** Reading the collection, to fit the list to it. */
  | { status: 'fitting' }
  | BracketWarning
  /** Reading the store's prices, to hold the deck against Max to spend. */
  | { status: 'checkingBudget' }
  | BudgetWarning
);

export type RoundGateAction =
  /** Analyze or Fit it to my collection was pressed, or the last visit's deck is carried on with. */
  | { type: 'asked'; asked: 'analyze' | 'fit'; thenSave?: boolean }
  | { type: 'fitting' }
  | { type: 'overBracket'; estimated: Bracket; chosen: Bracket; deck: GatedDeck }
  | { type: 'checkingBudget' }
  | { type: 'overBudget'; costUsd: number; asOf: IsoDateTime | null; spendUsd: number; deck: GatedDeck }
  /** Back to the form alone: a warning's Cancel, a collection that couldn't be read, or a page the player left meanwhile. */
  | { type: 'sentBack' }
  /** The round takes over. */
  | { type: 'opened' }
  /** Its Save sheet is open. */
  | { type: 'saving' }
  | { type: 'cleared' }
  | { type: 'waved' }
  /** A link's saved deck couldn't be opened. */
  | { type: 'refused'; message: string };

export const AT_THE_FORM: PasteForm & { thenSave: boolean } = {
  status: 'form',
  asked: 'analyze',
  focus: null,
  waved: false,
  refused: null,
  thenSave: false,
};

export function roundGateReducer(state: RoundGate, action: RoundGateAction): RoundGate {
  const { thenSave } = state;
  switch (action.type) {
    case 'asked':
      return { ...AT_THE_FORM, asked: action.asked, thenSave: thenSave || action.thenSave === true };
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
      return { ...AT_THE_FORM, focus, thenSave };
    }
    case 'opened':
      return { ...AT_THE_FORM, thenSave };
    case 'saving':
      return { ...state, thenSave: false };
    case 'cleared':
      return AT_THE_FORM;
    case 'waved':
      return state.status === 'form' ? { ...state, waved: true } : { ...AT_THE_FORM, waved: true };
    case 'refused':
      return { ...AT_THE_FORM, refused: action.message };
  }
}
