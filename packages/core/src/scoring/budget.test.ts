import { describe, expect, it } from 'vitest';
import type { CardSummary } from '../contract/cards';
import type { IsoDateTime } from '../contract/ids';
import { budgetForSetting, effectiveCapUsd, ownedModeFor, requestBudget, settingForBudget, usableBudget, withinBudget } from './budget';

const AS_OF = '2026-11-15T00:00:00Z' as IsoDateTime;
const priced = (usd: number): Pick<CardSummary, 'price'> => ({ price: { usd, finish: 'nonfoil', asOf: AS_OF, source: 'scryfall' } });
const unpriced: Pick<CardSummary, 'price'> = { price: null };

describe('effectiveCapUsd', () => {
  it('takes the lower of the two fields', () => {
    expect(effectiveCapUsd({ cardCapUsd: 5, spendLeftUsd: 3 })).toBe(3);
    expect(effectiveCapUsd({ cardCapUsd: 2, spendLeftUsd: 30 })).toBe(2);
  });

  it('takes the one field that is set', () => {
    expect(effectiveCapUsd({ cardCapUsd: 5 })).toBe(5);
    expect(effectiveCapUsd({ spendLeftUsd: 0 })).toBe(0);
  });

  it('is null without a budget', () => {
    expect(effectiveCapUsd({})).toBeNull();
    expect(effectiveCapUsd(undefined)).toBeNull();
  });
});

describe('requestBudget', () => {
  it('is none without a budget', () => {
    expect(requestBudget(undefined)).toBeUndefined();
    expect(requestBudget({})).toBeUndefined();
  });

  it('carries the cap as set and the spend left, never below 0', () => {
    expect(requestBudget({ cardCapUsd: 5 }, 12)).toEqual({ cardCapUsd: 5 });
    expect(requestBudget({ cardCapUsd: 5, spendUsd: 50 }, 12.3)).toEqual({ cardCapUsd: 5, spendLeftUsd: 37.7 });
    expect(requestBudget({ spendUsd: 10 }, 15)).toEqual({ spendLeftUsd: 0 });
  });
});

describe('withinBudget', () => {
  it('passes a supplied card over the cap', () => expect(withinBudget(priced(50), true, false, 5)).toBe(true));
  it('passes a basic land', () => expect(withinBudget(unpriced, false, true, 0)).toBe(true));
  it('leaves out an unpriced unowned card under a cap', () => expect(withinBudget(unpriced, false, false, 5)).toBe(false));
  it('passes a card at the cap', () => expect(withinBudget(priced(5), false, false, 5)).toBe(true));
  it('leaves out a card over the cap', () => expect(withinBudget(priced(5.01), false, false, 5)).toBe(false));
  it('passes everything without a cap', () => {
    expect(withinBudget(priced(500), false, false, null)).toBe(true);
    expect(withinBudget(unpriced, false, false, null)).toBe(true);
  });
});

describe('settingForBudget', () => {
  it('is owned only when either field is $0', () => {
    expect(settingForBudget({ cardCapUsd: 0, spendUsd: 0 }, 'off')).toBe('only');
    expect(settingForBudget({ cardCapUsd: 0, spendUsd: 293 }, 'first')).toBe('only');
    expect(settingForBudget({ spendUsd: 0 }, 'off')).toBe('only');
  });

  it('leaves the setting alone without a limit, apart from lifting owned only', () => {
    expect(settingForBudget(undefined, 'first')).toBe('first');
    expect(settingForBudget(undefined, 'off')).toBe('off');
    expect(settingForBudget({}, 'only')).toBe('first');
  });

  it('moves owned only up to owned first for any other amount and leaves the rest', () => {
    expect(settingForBudget({ cardCapUsd: 10, spendUsd: 100 }, 'only')).toBe('first');
    expect(settingForBudget({ cardCapUsd: 10, spendUsd: 100 }, 'first')).toBe('first');
    expect(settingForBudget({ spendUsd: 50 }, 'off')).toBe('off');
  });
});

describe('budgetForSetting', () => {
  const remembered = { cardCapUsd: 8, spendUsd: 150 };
  const fallback = { cardCapUsd: 10, spendUsd: 100 };

  it('sets $0 each for owned only', () => {
    expect(budgetForSetting('only', { cardCapUsd: 10, spendUsd: 100 }, remembered, fallback)).toEqual({ cardCapUsd: 0, spendUsd: 0 });
    expect(budgetForSetting('only', undefined, remembered, fallback)).toEqual({ cardCapUsd: 0, spendUsd: 0 });
  });

  it('clears a $0 budget for every card and keeps any other', () => {
    expect(budgetForSetting('off', { cardCapUsd: 0, spendUsd: 0 }, remembered, fallback)).toBeUndefined();
    expect(budgetForSetting('off', { cardCapUsd: 0, spendUsd: 293 }, remembered, fallback)).toBeUndefined();
    expect(budgetForSetting('off', { cardCapUsd: 10, spendUsd: 100 }, remembered, fallback)).toEqual({ cardCapUsd: 10, spendUsd: 100 });
    expect(budgetForSetting('off', undefined, remembered, fallback)).toBeUndefined();
  });

  it('brings back the remembered budget for owned first from $0, else keeps the budget', () => {
    expect(budgetForSetting('first', { cardCapUsd: 0, spendUsd: 0 }, remembered, fallback)).toEqual(remembered);
    expect(budgetForSetting('first', { cardCapUsd: 0, spendUsd: 0 }, undefined, fallback)).toBeUndefined();
    expect(budgetForSetting('first', { cardCapUsd: 5 }, remembered, fallback)).toEqual({ cardCapUsd: 5 });
  });

  it('falls back when the remembered budget is $0 too', () => {
    expect(budgetForSetting('first', { cardCapUsd: 0, spendUsd: 0 }, { cardCapUsd: 0 }, fallback)).toEqual(fallback);
  });

  it('round-trips: the budget a setting sets asks for that setting again', () => {
    expect(settingForBudget(budgetForSetting('only', remembered, remembered, fallback), 'off')).toBe('only');
    expect(settingForBudget(budgetForSetting('first', { cardCapUsd: 0, spendUsd: 0 }, remembered, fallback), 'first')).toBe('first');
  });
});

describe('ownedModeFor', () => {
  it('is owned only at $0 in either field, owned first otherwise', () => {
    expect(ownedModeFor({ cardCapUsd: 0 })).toBe('only');
    expect(ownedModeFor({ spendUsd: 0 })).toBe('only');
    expect(ownedModeFor({ cardCapUsd: 10 })).toBe('first');
    expect(ownedModeFor(undefined)).toBe('first');
  });
});

describe('usableBudget', () => {
  it('drops a $0 card cap without a collection', () => {
    expect(usableBudget({ cardCapUsd: 0, spendLeftUsd: 0 }, false)).toBeUndefined();
    expect(usableBudget({ cardCapUsd: 0 }, false)).toBeUndefined();
  });

  it('keeps it with a collection, and keeps a spent budget without one', () => {
    expect(usableBudget({ cardCapUsd: 0, spendLeftUsd: 0 }, true)).toEqual({ cardCapUsd: 0, spendLeftUsd: 0 });
    expect(usableBudget({ cardCapUsd: 10, spendLeftUsd: 0 }, false)).toEqual({ cardCapUsd: 10, spendLeftUsd: 0 });
    expect(usableBudget(undefined, false)).toBeUndefined();
  });
});
