import { describe, expect, it } from 'vitest';
import { easeScores, fitEase, invertSpdInPlace } from './ease';

const OPTIONS = { lambdaShare: 0.5, minSupport: 1, maxItems: 100 };

describe('invertSpdInPlace', () => {
  it('inverts a symmetric positive definite matrix', () => {
    const m = [4, 1, 2, 1, 3, 0.5, 2, 0.5, 5];
    const a = Float64Array.from(m);
    invertSpdInPlace(a, 3);
    for (let i = 0; i < 3; i++)
      for (let j = 0; j < 3; j++) {
        let s = 0;
        for (let k = 0; k < 3; k++) s += m[i * 3 + k]! * a[k * 3 + j]!;
        expect(s).toBeCloseTo(i === j ? 1 : 0, 10);
      }
  });
});

describe('easeScores', () => {
  const decks = [
    [1, 2, 3, 4],
    [1, 2, 3, 5],
    [1, 2, 6],
    [2, 3, 4, 6],
    [1, 4, 5, 6],
    [3, 4, 5],
  ];

  it('scores cards that co-occur with the deck above cards that do not', () => {
    const model = fitEase(decks, OPTIONS)!;
    const s = easeScores(model, [1, 2]);
    expect(s.has(1)).toBe(false);
    expect(s.get(3)!).toBeGreaterThan(s.get(5)!);
  });

  it('downdating a deck matches refitting without it', () => {
    // The ridge is a share of the deck count, so refit with the same λ the full model used.
    const lambdaShare = (OPTIONS.lambdaShare * decks.length) / (decks.length - 1);
    const without = fitEase(decks.slice(1), { ...OPTIONS, lambdaShare })!;
    const full = fitEase(decks, OPTIONS)!;
    const visible = [2, 3];
    const refit = easeScores(without, visible);
    const downdated = easeScores(full, visible, [decks[0]!]);
    for (const [id, v] of refit) expect(downdated.get(id)!).toBeCloseTo(v, 10);
  });

  it('downdates two decks in turn', () => {
    const lambdaShare = (OPTIONS.lambdaShare * decks.length) / (decks.length - 2);
    const without = fitEase(decks.slice(2), { ...OPTIONS, lambdaShare })!;
    const full = fitEase(decks, OPTIONS)!;
    const refit = easeScores(without, [4]);
    const downdated = easeScores(full, [4], [decks[0]!, decks[1]!]);
    for (const [id, v] of refit) expect(downdated.get(id)!).toBeCloseTo(v, 10);
  });
});

describe('easeScores downdate of a near copy', () => {
  const decks = [
    [1, 2, 3, 4],
    [1, 2, 3, 5],
    [1, 2, 6],
    [2, 3, 4, 6],
    [1, 4, 5, 6],
    [3, 4, 5],
    [1, 3, 6],
  ];
  // A ridge of 1.5 per deck keeps XᵀX + λI well conditioned on seven decks.
  const options = { lambdaShare: 1.5, minSupport: 1, maxItems: 100 };

  it('scores a deck with its near copy removed as a fit without that copy does', () => {
    const copy = decks[2]!;
    const lambdaShare = (options.lambdaShare * decks.length) / (decks.length - 1);
    const without = fitEase(
      decks.filter((d) => d !== copy),
      { ...options, lambdaShare },
    )!;
    const full = fitEase(decks, options)!;
    const refit = easeScores(without, [1, 6]);
    const downdated = easeScores(full, [1, 6], [copy]);
    expect(downdated.size).toBe(refit.size);
    for (const [id, v] of refit) expect(Math.abs(downdated.get(id)! - v)).toBeLessThan(1e-9);
  });
});

describe('the zero diagonal', () => {
  it('never lets a card weigh on its own score', () => {
    const decks = [
      [1, 2],
      [1, 2, 3],
      [1, 3],
      [2, 3],
    ];
    const model = fitEase(decks, { lambdaShare: 1, minSupport: 1, maxItems: 100 })!;
    const { n, p, index } = model;
    const at = (id: number) => index.get(id)!;
    // B_ij = -P_ij / P_jj for i != j and B_jj = 0: a score is the sum of B_ij over the deck's other cards only.
    const j = at(3);
    const fromOne = easeScores(model, [1]).get(3)!;
    expect(fromOne).toBeCloseTo(-p[at(1) * n + j]! / p[j * n + j]!, 12);
    const fromTwo = easeScores(model, [1, 2]).get(3)!;
    // A held card j is never scored, so no B_jj enters.
    expect(fromTwo).toBeCloseTo((-p[at(1) * n + j]! - p[at(2) * n + j]!) / p[j * n + j]!, 12);
    expect(easeScores(model, [1, 3]).has(3)).toBe(false);
  });
});

describe('fitEase vocabulary', () => {
  const decks = [
    [1, 2, 3],
    [1, 2, 4],
    [1, 2, 5],
    [1, 3],
    [1, 9],
  ];

  it('keeps the most-supported cards under maxItems', () => {
    const model = fitEase(decks, { lambdaShare: 0.5, minSupport: 1, maxItems: 3 })!;
    expect([...model.items]).toEqual([1, 2, 3]);
    expect(model.n).toBe(3);
  });

  it('drops cards under minSupport', () => {
    const model = fitEase(decks, { lambdaShare: 0.5, minSupport: 2, maxItems: 100 })!;
    expect([...model.items].sort()).toEqual([1, 2, 3]);
    expect(model.index.has(9)).toBe(false);
  });
});
