import { needsCommanderPick } from '../formats/commander/validate';
import { heldDeck, type DeckReading } from './reading';
import type { BracketWarning, BudgetWarning, RoundGate } from './round-gate';

/** What the Upgrade page has on screen. Where things are there together, the screen says which. */
export type DeckScreen =
  | {
      name: 'pasteForm';
      /** The box is being read. */
      reading: boolean;
      /** Under the form: the lines that matched no card, or the round of the deck that was read, with its deck bar. */
      below: 'unmatchedLines' | 'round' | null;
      /** Over the form, waiting for an answer. */
      warning: BracketWarning | BudgetWarning | null;
    }
  /** The list names no commander we can play, so it is asked for in place of the round. */
  | { name: 'commanderPick' }
  | { name: 'round' };

export function deckScreen({ reading, gate }: { reading: DeckReading; gate: RoundGate }): DeckScreen {
  const held = heldDeck(reading);
  const analysis = held?.analysis ?? null;
  const needsPick = analysis !== null && needsCommanderPick(analysis.issues);
  if (analysis && gate.status === 'round') return { name: needsPick ? 'commanderPick' : 'round' };
  const unmatched = held?.lines.some((line) => line.resolution.status !== 'resolved') === true;
  const roundBehind = analysis !== null && !needsPick && gate.status === 'form' && gate.round === 'behind';
  return {
    name: 'pasteForm',
    reading: reading.status === 'reading',
    below: unmatched ? 'unmatchedLines' : roundBehind ? 'round' : null,
    warning: gate.status === 'bracketWarning' || gate.status === 'budgetWarning' ? gate : null,
  };
}

/** The deck bar and the round's steps are on screen: alone, or under the form while the list is edited. */
export const showsRound = (screen: DeckScreen): boolean =>
  screen.name === 'round' || (screen.name === 'pasteForm' && screen.below === 'round');
