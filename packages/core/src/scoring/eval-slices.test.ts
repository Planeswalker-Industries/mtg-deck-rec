import { describe, expect, it } from 'vitest';
import { pairedSliceLift, sliceMean } from './eval-slices';

const RESAMPLES = 500;
const SEED = 7;

const scores = (entries: Record<string, number | null>) => new Map(Object.entries(entries));

describe('pairedSliceLift', () => {
  it('finds no lift when nothing changes', () => {
    const recall = scores({ a: 0.2, b: 0.4, c: 0.6 });
    const lift = pairedSliceLift(recall, recall, ['a', 'b', 'c'], RESAMPLES, SEED);
    expect(lift.decks).toBe(3);
    expect(lift.baseline).toBeCloseTo(0.4);
    expect(lift.candidate).toBeCloseTo(0.4);
    expect(lift.lift).toMatchObject({ mean: 0, low: 0, high: 0 });
  });

  it('measures a uniform rise exactly, interval included', () => {
    const lift = pairedSliceLift(scores({ a: 0.2, b: 0.4, c: 0.6 }), scores({ a: 0.3, b: 0.5, c: 0.7 }), ['a', 'b', 'c'], RESAMPLES, SEED);
    expect(lift.lift.mean).toBeCloseTo(0.1);
    expect(lift.lift.low).toBeCloseTo(0.1);
    expect(lift.lift.high).toBeCloseTo(0.1);
  });

  it('pairs only the decks both arms graded, and skips null scores', () => {
    const baseline = scores({ a: 0.2, b: 0.4, c: 0.6, d: null });
    const candidate = scores({ a: 0.4, c: 0.6, d: 0.9, e: 1 });
    const lift = pairedSliceLift(baseline, candidate, ['a', 'b', 'c', 'd', 'e', 'f'], RESAMPLES, SEED);
    expect(lift.decks).toBe(2);
    expect(lift.baseline).toBeCloseTo(0.4);
    expect(lift.candidate).toBeCloseTo(0.5);
    expect(lift.lift.mean).toBeCloseTo(0.1);
  });

  it('reads only the slice it is given', () => {
    const lift = pairedSliceLift(scores({ a: 0.2, b: 0.4 }), scores({ a: 0.6, b: 0 }), ['a'], RESAMPLES, SEED);
    expect(lift.decks).toBe(1);
    expect(lift.lift.mean).toBeCloseTo(0.4);
  });

  it('gives the same interval for the same seed', () => {
    const baseline = scores({ a: 0.1, b: 0.5, c: 0.3, d: 0.8 });
    const candidate = scores({ a: 0.3, b: 0.4, c: 0.6, d: 0.8 });
    const ids = ['a', 'b', 'c', 'd'];
    expect(pairedSliceLift(baseline, candidate, ids, RESAMPLES, SEED)).toEqual(pairedSliceLift(baseline, candidate, ids, RESAMPLES, SEED));
    const lift = pairedSliceLift(baseline, candidate, ids, RESAMPLES, SEED).lift;
    expect(lift.low).toBeLessThan(lift.high);
  });

  it('is empty, not an error, when no deck is graded in both', () => {
    const lift = pairedSliceLift(scores({ a: 0.2 }), scores({ b: 0.4 }), ['a', 'b'], RESAMPLES, SEED);
    expect(lift.decks).toBe(0);
    expect(lift.lift).toMatchObject({ mean: 0, low: 0, high: 0 });
  });
});

describe('sliceMean', () => {
  it('averages the slice decks with a score and counts them', () => {
    const summary = sliceMean(scores({ a: 0.2, b: 0.4, c: null, d: 1 }), ['a', 'b', 'c', 'e'], RESAMPLES, SEED);
    expect(summary.decks).toBe(2);
    expect(summary.mean.mean).toBeCloseTo(0.3);
    expect(summary.mean.low).toBeLessThanOrEqual(summary.mean.mean);
    expect(summary.mean.high).toBeGreaterThanOrEqual(summary.mean.mean);
  });
});
