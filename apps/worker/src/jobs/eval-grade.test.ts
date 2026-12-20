import { describe, expect, it } from 'vitest';
import { fitConditionalLogit, LEARNED_ADD_FEATURES_V5, type RankGroup } from '@mtg/core/scoring';
import {
  assertDisjoint,
  balancedPreconDecks,
  keptAndCut,
  pairFavour,
  PRECON_ZEROED_COLUMNS,
  PRECON_ZEROED_FEATURES,
  preconFitDecks,
  referenceDecks,
  signsAndRanks,
  zeroPreconColumns,
} from './eval-grade';
import type { EvalDeck } from './eval-holdout';
import type { Precon } from './eval-precons';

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

describe('the precon groups (HU)', () => {
  const dims = LEARNED_ADD_FEATURES_V5.length;

  it('zero every play-reading column and nothing else', () => {
    expect(PRECON_ZEROED_FEATURES).toEqual(
      expect.arrayContaining([
        'commander rate (logit)',
        'colour baseline (logit)',
        'commander rate × decks',
        'baseline × decks',
        'staple score',
        'card age (log months)',
        'new card',
        'pair affinity',
        'game changer × bracket',
      ]),
    );
    const rows = 3;
    const features = Float32Array.from({ length: rows * dims }, (_, i) => i + 1);
    zeroPreconColumns(features, rows, dims);
    const zeroed = new Set(PRECON_ZEROED_COLUMNS);
    for (let row = 0; row < rows; row++)
      for (let j = 0; j < dims; j++) expect(features[row * dims + j]).toBe(zeroed.has(j) ? 0 : row * dims + j + 1);
    expect(zeroed.has(LEARNED_ADD_FEATURES_V5.indexOf('price (log)'))).toBe(false);
    expect(zeroed.has(LEARNED_ADD_FEATURES_V5.indexOf('efficiency, best job'))).toBe(false);
  });

  it('give no gradient to a column that holds one value through each group', () => {
    // Column 0 decides which rows are positive; column 1 differs between groups but not within one, as a zeroed column
    // in a precon group beside the hidden-card groups' varied ones.
    const group = (level: number, informative: number[]): RankGroup => ({
      features: Float32Array.from(informative.flatMap((x) => [x, level])),
      rows: informative.length,
      positives: informative.flatMap((x, row) => (x > 0 ? [row] : [])),
    });
    const groups = [group(0, [1, 0, -1, 0.5]), group(5, [0.2, 1, -0.4, 0]), group(-3, [1, -1, 0, 0.3])];
    const fit = fitConditionalLogit(groups, 2, { ridge: 1, maxIterations: 30, tolerance: 1e-12 });
    expect(fit.weights[0]).toBeGreaterThan(0);
    expect(fit.weights[1]).toBeCloseTo(0, 12);
  });

  const deck = (id: string, key = '1'): EvalDeck => ({
    id,
    source: 'archidekt',
    sourceDeckId: id,
    key,
    commanderIds: [Number(key)],
    identity: 1,
    month: '2025-01',
    cardIds: [],
    basicLands: 0,
    contentHash: id,
  });
  const precon = (key: string, half: Precon['half'], upgraded: string[]): Precon => ({
    key,
    commanderIds: [Number(key)],
    half,
    set: 'C21',
    holders: 3,
    stock: deck(`stock-${key}`, key),
    upgraded: upgraded.map((id) => deck(id, key)),
    changed: 10,
  });

  it("read the development half's commanders and base decks only", () => {
    const precons = [precon('1', 'development', ['a', 'b', 'held-out']), precon('2', 'final', ['c']), precon('3', 'development', ['fit'])];
    const picked = preconFitDecks(precons, new Set(['a', 'b', 'c']));
    expect([...picked.keys()]).toEqual(['1']);
    expect(picked.get('1')?.decks.map((d) => d.id)).toEqual(['a', 'b']);
  });

  it('draw one deck per commander in turn until they hold as many positives as the hidden cards', () => {
    const byCommander = new Map([
      [
        'b',
        [
          { id: 'b1', kept: 10 },
          { id: 'b2', kept: 10 },
          { id: 'b3', kept: 10 },
        ],
      ],
      ['a', [{ id: 'a1', kept: 10 }]],
    ]);
    const drawn = balancedPreconDecks(byCommander, 25, 1);
    expect(drawn.positives).toBe(30);
    expect(drawn.ids.filter((id) => id.startsWith('a'))).toEqual(['a1']);
    expect(drawn.ids.filter((id) => id.startsWith('b'))).toHaveLength(2);
    expect(balancedPreconDecks(byCommander, 25, 1)).toEqual(drawn);
    expect(balancedPreconDecks(byCommander, 1000, 1).ids).toHaveLength(4);
  });

  it('refuse decks shared between the fit, the graded and the precon sets', () => {
    expect(() => assertDisjoint({ fit: new Set(['x']), graded: new Set(['y']), precon: new Set(['z']) })).not.toThrow();
    expect(() => assertDisjoint({ fit: new Set(['x']), graded: new Set(['y']), precon: new Set(['x']) })).toThrow(/fit and precon/);
  });
});

describe('signsAndRanks', () => {
  it('gives each weight its sign and its rank by size, and a pinned one none', () => {
    expect(signsAndRanks([0.5, -2, 0, 1])).toEqual([
      { sign: '+', rank: 3 },
      { sign: '−', rank: 1 },
      { sign: '0', rank: null },
      { sign: '+', rank: 2 },
    ]);
  });
});
