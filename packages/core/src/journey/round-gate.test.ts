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
const fitting = run(AT_THE_FORM, { type: 'asked', asked: 'fit' }, { type: 'fitting' });
const every: RoundGate[] = [AT_THE_FORM, asked, fitting, bracket, checking, budget];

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
    for (const state of [asked, fitting, bracket]) expect(run(state, OVER_BUDGET)).toBe(state);
  });

  it("goes back to the form alone on a warning's Cancel, at the field it was about", () => {
    expect(run(bracket, { type: 'sentBack' })).toMatchObject({ status: 'form', focus: 'bracket' });
    expect(run(budget, { type: 'sentBack' })).toMatchObject({ status: 'form', focus: 'budget' });
  });

  it('goes back to the form alone, at no field, when the collection could not be read', () => {
    expect(run(fitting, { type: 'sentBack' })).toMatchObject({ status: 'form', focus: null });
  });

  it('is about no field any more once the list is asked for again', () => {
    expect(run(bracket, { type: 'sentBack' }, ANALYZE)).toMatchObject({ focus: null });
  });

  it('is back at the start on Clear and once the round opens, from anywhere', () => {
    for (const state of every) {
      expect(run(state, { type: 'cleared' })).toEqual(AT_THE_FORM);
      expect(run(state, { type: 'opened' })).toEqual(AT_THE_FORM);
    }
  });

  it("says why a link's saved deck could not be opened, until another list is asked for", () => {
    const refused = run(AT_THE_FORM, { type: 'refused', message: 'No.' });
    expect(refused).toMatchObject({ status: 'form', refused: 'No.' });
    expect(run(refused, { type: 'waved' })).toMatchObject({ refused: 'No.', waved: true });
    expect(run(refused, ANALYZE)).toMatchObject({ refused: null });
  });

  it("carries Home's Save deck through every wait and warning to the round's Save sheet, and no further", () => {
    const saving = run(AT_THE_FORM, { type: 'asked', asked: 'analyze', thenSave: true });
    const steps: RoundGateAction[] = [
      OVER_BRACKET,
      { type: 'sentBack' },
      ANALYZE,
      { type: 'checkingBudget' },
      OVER_BUDGET,
      { type: 'opened' },
    ];
    let state = saving;
    for (const step of steps) {
      state = run(state, step);
      expect(state).toMatchObject({ thenSave: true });
    }
    expect(run(state, { type: 'saving' })).toEqual(AT_THE_FORM);
    expect(run(state, { type: 'cleared' })).toMatchObject({ thenSave: false });
  });

  it("stops asking about the last visit's deck once waved away", () => {
    expect(AT_THE_FORM.waved).toBe(false);
    expect(run(AT_THE_FORM, { type: 'waved' })).toMatchObject({ status: 'form', waved: true });
  });
});
