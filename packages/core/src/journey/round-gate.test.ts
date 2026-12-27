import { describe, expect, it } from 'vitest';
import type { DeckAnalysis } from '../contract';
import { AT_THE_FORM, roundGateReducer, type GatedDeck, type RoundGate, type RoundGateAction } from './round-gate';

const run = (state: RoundGate, ...actions: RoundGateAction[]) => actions.reduce<RoundGate>(roundGateReducer, state);
const deck: GatedDeck = { analysis: { colorIdentity: 'G' } as unknown as DeckAnalysis, lines: [] };

const ANALYZE: RoundGateAction = { type: 'asked', asked: 'analyze' };
const OVER_BRACKET: RoundGateAction = { type: 'overBracket', estimated: 4, chosen: 2, deck };
const OVER_BUDGET: RoundGateAction = { type: 'overBudget', costUsd: 60.4, asOf: null, spendUsd: 50, deck };

const asked = run(AT_THE_FORM, ANALYZE);
const bracket = run(asked, OVER_BRACKET);
const checking = run(asked, { type: 'checkingBudget' });
const budget = run(checking, OVER_BUDGET);
const round = run(asked, { type: 'opened' });
const fitting = run(AT_THE_FORM, { type: 'asked', asked: 'fit' }, { type: 'fitting' });
const every: RoundGate[] = [AT_THE_FORM, asked, fitting, bracket, checking, budget, round];

describe('between the decklist box and its round', () => {
  it('remembers which of Analyze and Fit was asked, the last one asked', () => {
    expect(AT_THE_FORM.asked).toBe('analyze');
    const fit = run(asked, { type: 'asked', asked: 'fit' });
    expect(fit).toMatchObject({ status: 'form', asked: 'fit' });
    expect(run(fit, ANALYZE)).toMatchObject({ asked: 'analyze' });
  });

  it('holds the deck through a warning, which has the numbers it is about', () => {
    expect(bracket).toMatchObject({ status: 'bracketWarning', estimated: 4, chosen: 2, deck });
    expect(budget).toMatchObject({ status: 'budgetWarning', costUsd: 60.4, spendUsd: 50, deck });
  });

  it('goes from the bracket warning to the budget one, never both', () => {
    const next = run(bracket, { type: 'checkingBudget' }, OVER_BUDGET);
    expect(next.status).toBe('budgetWarning');
    expect(next).not.toHaveProperty('estimated');
  });

  it('warns about the budget only while it is being checked', () => {
    for (const state of [asked, fitting, bracket, round]) expect(run(state, OVER_BUDGET)).toBe(state);
  });

  it("goes back to the form alone on a warning's Cancel, at the field it was about", () => {
    expect(run(bracket, { type: 'sentBack' })).toMatchObject({ status: 'form', round: 'held', focus: 'bracket' });
    expect(run(budget, { type: 'sentBack' })).toMatchObject({ status: 'form', round: 'held', focus: 'budget' });
  });

  it('goes back to the form alone, at no field, when the collection could not be read', () => {
    expect(run(fitting, { type: 'sentBack' })).toMatchObject({ status: 'form', round: 'held', focus: null });
  });

  it('keeps a held round held through another read, and one that is on screen under the form', () => {
    const back = run(bracket, { type: 'sentBack' });
    expect(run(back, ANALYZE)).toMatchObject({ round: 'held', focus: null });
    expect(run(checking, ANALYZE)).toMatchObject({ status: 'form', round: 'held' });
    expect(run(round, { type: 'edited' }, ANALYZE)).toMatchObject({ round: 'behind' });
  });

  it('opens the deck that was read on Cancel, even one a warning held', () => {
    for (const state of every) expect(run(state, { type: 'cancelled' })).toEqual({ status: 'round', opening: false });
  });

  it('is back at the start on Clear, from anywhere', () => {
    for (const state of every) expect(run(state, { type: 'cleared' })).toEqual(AT_THE_FORM);
  });

  it('opens straight from the built deck under a shuffle, once', () => {
    const opening = run(AT_THE_FORM, { type: 'opened', opening: true });
    expect(opening).toEqual({ status: 'round', opening: true });
    const settled = run(opening, { type: 'settled' });
    expect(settled).toEqual(round);
    expect(run(settled, { type: 'settled' })).toBe(settled);
  });

  it("opens the round's list for editing with the round still under it", () => {
    expect(run(round, { type: 'edited' })).toEqual(AT_THE_FORM);
    expect(run(budget, { type: 'edited' })).toBe(budget);
  });

  it("carries Home's Save deck to the round through every wait and warning, and no further", () => {
    const saving = run(AT_THE_FORM, { type: 'asked', asked: 'analyze', thenSave: true });
    const steps: RoundGateAction[] = [OVER_BRACKET, { type: 'sentBack' }, ANALYZE, { type: 'checkingBudget' }, OVER_BUDGET];
    let state = saving;
    for (const step of steps) {
      state = run(state, step);
      expect(state).toMatchObject({ thenSave: true });
    }
    expect(run(state, { type: 'opened' }, { type: 'edited' })).toMatchObject({ thenSave: false });
    expect(run(state, { type: 'cleared' })).toMatchObject({ thenSave: false });
  });

  it("stops asking about the last visit's deck once waved away", () => {
    expect(AT_THE_FORM.waved).toBe(false);
    expect(run(AT_THE_FORM, { type: 'waved' })).toMatchObject({ status: 'form', waved: true });
  });
});
