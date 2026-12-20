import { describe, expect, it } from 'vitest';
import type { AffiliateStore, CardId, StorePrices } from '../contract';
import { pickStore, storeTotals, type BuyLine, type StoreTotal } from './store-offers';

const ALL: AffiliateStore[] = ['tcgplayer', 'manapool', 'cardkingdom'];
const lines: BuyLine[] = [
  { cardId: 1 as CardId, name: 'Sol Ring', quantity: 1, usd: 1.23 },
  { cardId: 2 as CardId, name: 'Arcane Signet', quantity: 2, usd: 0.31 },
  { cardId: 3 as CardId, name: 'Rhystic Study', quantity: 1, usd: null },
];
const AS_OF = '2026-12-20T17:00:00.000Z';
const prices: StorePrices[] = [
  {
    store: 'manapool',
    asOf: AS_OF,
    prices: [
      { cardId: 1 as CardId, usd: 1.04 },
      { cardId: 2 as CardId, usd: 0.37 },
    ],
  },
  {
    store: 'cardkingdom',
    asOf: AS_OF,
    prices: [
      { cardId: 1 as CardId, usd: 1.49 },
      { cardId: 2 as CardId, usd: 0.35 },
      { cardId: 3 as CardId, usd: 54.99 },
    ],
  },
];

describe('storeTotals', () => {
  it("totals each store's own prices per copy and counts the copies it lacks", () => {
    expect(storeTotals(lines, ALL, prices)).toEqual([
      { store: 'tcgplayer', priced: true, totalUsd: 1.85, missing: 1, asOf: null },
      { store: 'manapool', priced: true, totalUsd: 1.78, missing: 1, asOf: AS_OF },
      { store: 'cardkingdom', priced: true, totalUsd: 57.18, missing: 0, asOf: AS_OF },
    ]);
  });

  it('leaves a store unpriced while its prices are unknown or it has never synced', () => {
    expect(storeTotals(lines, ['tcgplayer', 'manapool'], null)[1]).toEqual({
      store: 'manapool',
      priced: false,
      totalUsd: 0,
      missing: 0,
      asOf: null,
    });
    const unsynced: StorePrices[] = [{ store: 'manapool', asOf: null, prices: [] }];
    expect(storeTotals(lines, ['manapool'], unsynced)[0]?.priced).toBe(false);
  });

  it('lists only the stores that are on, in the order given', () => {
    expect(storeTotals(lines, ['cardkingdom', 'tcgplayer'], prices).map((t) => t.store)).toEqual(['cardkingdom', 'tcgplayer']);
  });
});

describe('pickStore', () => {
  const total = (store: AffiliateStore, totalUsd: number, missing = 0, priced = true): StoreTotal => ({
    store,
    priced,
    totalUsd,
    missing,
    asOf: null,
  });

  it("keeps the visitor's pick while that store is on", () => {
    expect(pickStore([total('tcgplayer', 10), total('manapool', 5, 3)], 'manapool')).toBe('manapool');
    expect(pickStore([total('tcgplayer', 10), total('manapool', 5)], 'cardkingdom')).toBe('manapool');
  });

  it('opens on the lowest total among stores with every copy', () => {
    expect(pickStore([total('tcgplayer', 10), total('manapool', 8), total('cardkingdom', 9)], null)).toBe('manapool');
  });

  it('passes over a lower total that lacks a card', () => {
    expect(pickStore([total('tcgplayer', 10), total('manapool', 4, 1), total('cardkingdom', 9)], null)).toBe('cardkingdom');
  });

  it('never picks a store whose prices are unknown', () => {
    expect(pickStore([total('tcgplayer', 10), total('manapool', 0, 0, false)], null)).toBe('tcgplayer');
  });

  it('falls back to TCGplayer when no store has every copy', () => {
    expect(pickStore([total('tcgplayer', 10, 1), total('manapool', 8, 2)], null)).toBe('tcgplayer');
  });

  it('gives a tie to the earlier store', () => {
    expect(pickStore([total('tcgplayer', 9), total('cardkingdom', 9)], null)).toBe('tcgplayer');
  });
});
