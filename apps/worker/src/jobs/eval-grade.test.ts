import { describe, expect, it } from 'vitest';
import { keptAndCut, pairFavour, referenceDecks } from './eval-grade';
import type { EvalDeck } from './eval-holdout';

const deck = (id: string, cardIds: number[], contentHash = id, key = '1'): EvalDeck => ({
  id,
  source: 'archidekt',
  sourceDeckId: id,
  key,
  commanderIds: [Number(key)],
  identity: 1,
  month: '2025-01',
  cardIds,
  basicLands: 0,
  contentHash,
});

describe('pairFavour', () => {
  it('counts the pairs where the kept card reads higher, a tie as half', () => {
    expect(pairFavour([3, 1], [2, 1])).toEqual({ favoured: 1 + 1 + 0 + 0.5, pairs: 4 });
  });
  it('has no pairs when nothing was kept or nothing cut', () => {
    expect(pairFavour([], [1])).toEqual({ favoured: 0, pairs: 0 });
  });
});

describe('keptAndCut', () => {
  it('splits the stock spells by whether the upgraded deck holds them', () => {
    expect(keptAndCut([1, 2, 3], deck('u', [1, 3, 9]))).toEqual({ kept: [1, 3], cut: [2] });
  });
});

describe('referenceDecks', () => {
  it("reads the commander's other decks: no stock copy, no graded upgrade, no other commander", () => {
    const stock = deck('s', [1, 2], 'stock');
    const upgraded = [deck('u1', [1, 9])];
    const decks = [stock, deck('s2', [1, 2], 'stock'), ...upgraded, deck('o', [2, 7]), deck('x', [1], 'x', '2')];
    expect(referenceDecks({ key: '1', stock, upgraded }, decks).map((d) => d.id)).toEqual(['o']);
  });
});
