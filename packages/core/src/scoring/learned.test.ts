import { describe, expect, it } from 'vitest';
import { fitConditionalLogit, fitScaler, linearScores, solveSymmetric, type RankGroup } from './learned';

const OPTIONS = { ridge: 1e-3, maxIterations: 50, tolerance: 1e-10 };

/** A group from rows of features, with the given rows as positives. */
const group = (rows: number[][], positives: number[]): RankGroup => ({
  features: Float32Array.from(rows.flat()),
  rows: rows.length,
  positives,
});

describe('solveSymmetric', () => {
  it('solves a positive definite system', () => {
    const x = solveSymmetric(Float64Array.from([4, 1, 1, 3]), Float64Array.from([1, 2]), 2);
    expect(x[0]).toBeCloseTo(1 / 11);
    expect(x[1]).toBeCloseTo(7 / 11);
  });

  it('refuses a matrix that is not positive definite', () => {
    expect(() => solveSymmetric(Float64Array.from([0, 0, 0, 0]), Float64Array.from([1, 1]), 2)).toThrow();
  });
});

describe('fitScaler', () => {
  it('standardises each feature and leaves a constant one at scale 1', () => {
    const scaler = fitScaler(
      [
        group(
          [
            [1, 5],
            [3, 5],
          ],
          [0],
        ),
      ],
      2,
    );
    expect(Array.from(scaler.mean)).toEqual([2, 5]);
    expect(scaler.scale[0]).toBeCloseTo(1);
    expect(scaler.scale[1]).toBe(1);
  });
});

describe('fitConditionalLogit', () => {
  it('puts positive weight on the feature that picks the deck’s cards and none on noise', () => {
    // Feature 0 marks the positive; feature 1 is the same for every row of a group (it cancels in a softmax).
    const groups: RankGroup[] = [];
    for (let g = 0; g < 40; g++) {
      const rows = [
        [1 + (g % 3) * 0.1, g],
        [0, g],
        [0.2, g],
        [0.1, g],
      ];
      // Some groups' positive is a weak row, so the fit stays finite.
      groups.push(group(rows, [g % 5 === 0 ? 2 : 0]));
    }
    const fit = fitConditionalLogit(groups, 2, OPTIONS);
    expect(fit.weights[0]).toBeGreaterThan(0);
    expect(Math.abs(fit.weights[1] ?? 0)).toBeLessThan(1e-3);
    // Every Newton step improves the fit.
    for (let i = 1; i < fit.logLikelihood.length; i++)
      expect(fit.logLikelihood[i]).toBeGreaterThanOrEqual((fit.logLikelihood[i - 1] ?? 0) - 1e-9);
    const scores = linearScores(Float32Array.from([1, 0, 0, 0]), 2, 2, fit);
    expect(scores[0]).toBeGreaterThan(scores[1] ?? 0);
  });

  it('fits on chosen columns of a wider matrix as on the narrow one', () => {
    const narrow = [group([[1], [0], [0.3]], [0]), group([[0.2], [0.9], [0]], [1]), group([[0], [0.1], [0.5]], [0])];
    const wide = narrow.map((g) =>
      group(
        Array.from({ length: g.rows }, (_, r) => [9, g.features[r] ?? 0, -9]),
        [...g.positives],
      ),
    );
    const a = fitConditionalLogit(narrow, 1, OPTIONS);
    const b = fitConditionalLogit(wide, 3, OPTIONS, [1]);
    expect(b.weights[0]).toBeCloseTo(a.weights[0] ?? 0);
    const sa = Array.from(linearScores(narrow[0]!.features, 3, 1, a));
    const sb = Array.from(linearScores(wide[0]!.features, 3, 3, b));
    sa.forEach((v, i) => expect(sb[i]).toBeCloseTo(v));
  });

  it('recovers the ratio of two true weights from simulated choices', () => {
    // Choices drawn from softmax(2·x0 − 1·x1) over 6 candidates; the fit should land near 2 : −1.
    let seed = 7;
    const random = () => {
      seed = (seed * 1103515245 + 12345) % 2 ** 31;
      return seed / 2 ** 31;
    };
    const groups: RankGroup[] = [];
    for (let g = 0; g < 3000; g++) {
      const rows = Array.from({ length: 6 }, () => [random() * 2 - 1, random() * 2 - 1]);
      const e = rows.map(([a, b]) => Math.exp(2 * (a ?? 0) - (b ?? 0)));
      const total = e.reduce((x, y) => x + y, 0);
      let u = random() * total;
      let pick = 0;
      while (pick < rows.length - 1 && u > (e[pick] ?? 0)) u -= e[pick++] ?? 0;
      groups.push(group(rows, [pick]));
    }
    const fit = fitConditionalLogit(groups, 2, OPTIONS);
    const raw0 = (fit.weights[0] ?? 0) / (fit.scaler.scale[0] ?? 1);
    const raw1 = (fit.weights[1] ?? 0) / (fit.scaler.scale[1] ?? 1);
    expect(raw0).toBeGreaterThan(1.6);
    expect(raw0).toBeLessThan(2.4);
    expect(raw1).toBeLessThan(-0.7);
    expect(raw1).toBeGreaterThan(-1.3);
  });
});
