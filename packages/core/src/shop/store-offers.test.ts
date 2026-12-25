import { describe, expect, it } from 'vitest';
import type { AffiliateStore, CardId, StorePrices } from '../contract';
import { knownTotal, pickStore, priceOrder, shownPrice, storeTotals, type BuyLine, type StoreTotal } from './store-offers';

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
      { cardId: 1 as CardId, usd: 1.04, url: null },
      { cardId: 2 as CardId, usd: 0.37, url: null },
    ],
  },
  {
    store: 'cardkingdom',
    asOf: AS_OF,
    prices: [
      { cardId: 1 as CardId, usd: 1.49, url: null },
      { cardId: 2 as CardId, usd: 0.35, url: null },
      { cardId: 3 as CardId, usd: 54.99, url: null },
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

describe('knownTotal', () => {
  it('is null while the prices are unknown and when the store has none of the cards', () => {
    const at = { store: 'manapool', asOf: AS_OF } as const;
    expect(knownTotal(undefined)).toBeNull();
    expect(knownTotal({ ...at, priced: false, totalUsd: 0, missing: 0 })).toBeNull();
    expect(knownTotal({ ...at, priced: true, totalUsd: 0, missing: 2 })).toBeNull();
    expect(knownTotal({ ...at, priced: true, totalUsd: 1.78, missing: 1 })).toBe(1.78);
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

describe('priceOrder', () => {
  it('starts with TCGplayer when no store is picked, then the others', () => {
    expect(priceOrder(['tcgplayer', 'manapool', 'cardkingdom'], null)).toEqual(['tcgplayer', 'manapool', 'cardkingdom']);
  });

  it('starts with the picked store, then TCGplayer, then the rest', () => {
    expect(priceOrder(['tcgplayer', 'manapool', 'cardkingdom'], 'cardkingdom')).toEqual(['cardkingdom', 'tcgplayer', 'manapool']);
  });

  it('ignores a pick that is off on this deploy, and lists only stores that are on', () => {
    expect(priceOrder(['tcgplayer', 'manapool'], 'cardkingdom')).toEqual(['tcgplayer', 'manapool']);
    expect(priceOrder(['tcgplayer'], null)).toEqual(['tcgplayer']);
  });
});

describe('shownPrice', () => {
  const AS_OF_TCG = '2026-12-19T00:00:00.000Z';
  const tcg = { usd: 1.23, asOf: AS_OF_TCG };
  const stores = new Map<AffiliateStore, { usd: number; asOf: string }>([['manapool', { usd: 1.04, asOf: AS_OF }]]);

  it("shows the first store in turn that prices the card, with that store's date", () => {
    expect(shownPrice(['manapool', 'tcgplayer'], tcg, stores)).toEqual({ store: 'manapool', usd: 1.04, asOf: AS_OF });
    expect(shownPrice(['tcgplayer', 'manapool'], tcg, stores)).toEqual({ store: 'tcgplayer', usd: 1.23, asOf: AS_OF_TCG });
  });

  it("falls back to the next store when the first doesn't list the card", () => {
    expect(shownPrice(['cardkingdom', 'tcgplayer', 'manapool'], tcg, stores)?.store).toBe('tcgplayer');
    expect(shownPrice(['tcgplayer', 'manapool'], null, stores)?.store).toBe('manapool');
  });

  it('is null when no store prices the card', () => {
    expect(shownPrice(['tcgplayer', 'manapool'], null, new Map())).toBeNull();
  });
});
