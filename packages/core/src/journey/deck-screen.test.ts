import { describe, expect, it } from 'vitest';
import type { DeckAnalysis, ResolvedLine } from '../contract';
import type { BuiltDeckView } from './built-deck';
import { deckScreen, showsRound, type DeckScreen } from './deck-screen';
import { NOTHING_READ, type DeckReading, type ReadDeck } from './reading';
import { AT_THE_FORM, roundGateReducer, type RoundGate, type RoundGateAction } from './round-gate';

type Reading = DeckReading<{ text: string }>;

const playable = { issues: [] } as unknown as DeckAnalysis;
const noCommander = { issues: [{ code: 'MISSING_COMMANDER' }] } as unknown as DeckAnalysis;
const badLine = { resolution: { status: 'unresolved' } } as unknown as ResolvedLine;
const heldAs = (analysis: DeckAnalysis | null, lines: ResolvedLine[] = []): ReadDeck => ({
  text: '1 Forest',
  lines,
  analysis,
  importedFrom: null,
  skipped: [],
});

const decks = { playable: heldAs(playable), noCommander: heldAs(noCommander), unmatched: heldAs(null, [badLine]) };
const readAs = (held: ReadDeck): Reading => ({ status: 'read', held, asked: 1, round: 1 });
const reReading = (held: ReadDeck | null): Reading => ({ status: 'reading', held, asked: 2, round: 1 });

const gated = (...actions: RoundGateAction[]) => actions.reduce<RoundGate>(roundGateReducer, AT_THE_FORM);
const deck = { analysis: playable, lines: [] };
const gates = {
  form: AT_THE_FORM as RoundGate,
  fitting: gated({ type: 'fitting' }),
  bracketWarning: gated({ type: 'overBracket', estimated: 4, chosen: 2, deck }),
  checkingBudget: gated({ type: 'checkingBudget' }),
  budgetWarning: gated({ type: 'checkingBudget' }, { type: 'overBudget', costUsd: 60, asOf: null, spendUsd: 50, deck }),
  sentBack: gated({ type: 'fitting' }, { type: 'sentBack' }),
  round: gated({ type: 'opened' }),
  opening: gated({ type: 'opened', opening: true }),
};

const screenOf = (
  reading: Reading,
  gate: RoundGate,
  { page = 'upgrade', built = 'away' }: { page?: 'build' | 'upgrade'; built?: BuiltDeckView } = {},
): DeckScreen => deckScreen({ page, built, reading, gate });

const form = (over: Partial<Extract<DeckScreen, { name: 'pasteForm' }>> = {}) => ({
  name: 'pasteForm',
  reading: false,
  below: null,
  warning: null,
  ...over,
});

const everyReading: Reading[] = [
  NOTHING_READ,
  { status: 'restored', remembered: { text: '1 Forest' }, asked: 0, round: 0 },
  reReading(null),
  { status: 'failed', message: 'No.', held: null, asked: 1, round: 0 },
  ...Object.values(decks).flatMap((held) => [
    readAs(held),
    reReading(held),
    { status: 'failed', message: 'No.', held, asked: 1, round: 1 } as const,
  ]),
];

describe('the screen the deck tool shows', () => {
  it('puts the built deck over everything, and its loading look while it is on its way', () => {
    for (const page of ['build', 'upgrade'] as const) {
      for (const reading of everyReading) {
        for (const gate of Object.values(gates)) {
          expect(screenOf(reading, gate, { page, built: 'shown' })).toEqual({ name: 'builtDeck' });
          expect(screenOf(reading, gate, { page, built: 'restoring' })).toEqual({ name: 'builtDeckComing' });
          expect(screenOf(reading, gate, { page, built: 'starting' })).toEqual({ name: 'builtDeckComing' });
        }
      }
    }
  });

  it("asks for a commander at Build's start, until there is a deck", () => {
    expect(screenOf(NOTHING_READ, gates.form, { page: 'build' })).toEqual({ name: 'buildForm' });
    expect(screenOf(readAs(decks.unmatched), gates.round, { page: 'build' })).toEqual({ name: 'buildForm' });
    expect(screenOf(readAs(decks.playable), gates.round, { page: 'build' })).toEqual({ name: 'round' });
  });

  it("opens Upgrade on the paste form, last visit's deck in the box or not", () => {
    for (const reading of everyReading.slice(0, 2)) expect(screenOf(reading, gates.form)).toEqual(form());
  });

  it('stays on the form while a list is read, and after one that could not be', () => {
    expect(screenOf(reReading(null), gates.form)).toEqual(form({ reading: true }));
    expect(screenOf({ status: 'failed', message: 'No.', held: null, asked: 1, round: 0 }, gates.form)).toEqual(form());
  });

  it('lists the lines that matched no card under the form, wherever the list was opened from', () => {
    for (const gate of [gates.form, gates.round])
      expect(screenOf(readAs(decks.unmatched), gate)).toEqual(form({ below: 'unmatchedLines' }));
    expect(screenOf(reReading(decks.unmatched), gates.form)).toEqual(form({ reading: true, below: 'unmatchedLines' }));
  });

  it('shows the round once it is let through', () => {
    for (const gate of [gates.round, gates.opening]) expect(screenOf(readAs(decks.playable), gate)).toEqual({ name: 'round' });
    // The result of Save changes is read with its round still up.
    expect(screenOf(reReading(decks.playable), gates.round)).toEqual({ name: 'round' });
  });

  it('asks for a commander in place of the round, and hides that while the list is edited', () => {
    expect(screenOf(readAs(decks.noCommander), gates.round)).toEqual({ name: 'commanderPick' });
    expect(screenOf(reReading(decks.noCommander), gates.round)).toEqual({ name: 'commanderPick' });
    expect(screenOf(readAs(decks.noCommander), gates.form)).toEqual(form());
  });

  it('keeps the round under the form while its list is edited and read again', () => {
    const editing = roundGateReducer(gates.round, { type: 'edited' });
    expect(screenOf(readAs(decks.playable), editing)).toEqual(form({ below: 'round' }));
    expect(screenOf(reReading(decks.playable), editing)).toEqual(form({ reading: true, below: 'round' }));
  });

  it('puts a warning over the form, with the round held off the screen', () => {
    expect(screenOf(readAs(decks.playable), gates.bracketWarning)).toEqual(form({ warning: gates.bracketWarning as never }));
    expect(screenOf(readAs(decks.playable), gates.budgetWarning)).toEqual(form({ warning: gates.budgetWarning as never }));
  });

  it('holds the round off the screen through every wait, and after a warning was cancelled', () => {
    for (const gate of [gates.fitting, gates.checkingBudget, gates.sentBack]) {
      expect(screenOf(readAs(decks.playable), gate)).toEqual(form());
    }
  });

  it('has the round on screen alone or under the form, and nowhere else', () => {
    for (const reading of everyReading) {
      for (const [name, gate] of Object.entries(gates)) {
        const held = reading.status === 'empty' || reading.status === 'restored' ? null : reading.held;
        const shows = held === decks.playable && ['form', 'round', 'opening'].includes(name);
        expect(showsRound(screenOf(reading, gate)), `${reading.status} ${name}`).toBe(shows);
        expect(showsRound(screenOf(reading, gate, { built: 'shown' }))).toBe(false);
      }
    }
  });
});
