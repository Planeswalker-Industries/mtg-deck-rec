import { describe, expect, it } from 'vitest';
import { LEARNED_ADD_FEATURES_V2, learnedRankerSchema } from '@mtg/core/scoring';
import { keptColumns, parsePinned, pinnedArmName, pinnedSlug, widenFit } from './ranker-pins';

const FEATURES = LEARNED_ADD_FEATURES_V2;
const NEW_CARD = 'new card';
const PARAMS = { tiltPriorDecks: 20, commanderBandPriorDecks: 20, newCardMonths: 6 };

describe('parsePinned', () => {
  it('names columns in feature order, once each', () => {
    const other = FEATURES.find((f) => f !== NEW_CARD)!;
    const columns = parsePinned(`${other}, ${NEW_CARD},${NEW_CARD}`, FEATURES);
    expect(columns).toEqual([FEATURES.indexOf(NEW_CARD), FEATURES.indexOf(other)].sort((a, b) => a - b));
  });

  it('rejects an unknown name, an empty one and every feature', () => {
    expect(() => parsePinned('no such feature', FEATURES)).toThrow(/unknown feature "no such feature"/);
    expect(() => parsePinned(`${NEW_CARD},`, FEATURES)).toThrow(/separated by commas/);
    expect(() => parsePinned(FEATURES.join(','), FEATURES)).toThrow(/every feature/);
  });
});

describe('names', () => {
  it('builds the arm name and file slug from the features', () => {
    const columns = parsePinned(NEW_CARD, FEATURES);
    expect(pinnedArmName(FEATURES, columns)).toBe('app v2 refit without new card');
    expect(pinnedSlug(FEATURES, columns)).toBe('new-card');
  });
});

describe('widenFit', () => {
  it('puts the kept fit back in place and pins the rest at weight 0, mean 0, scale 1, in a row that parses', () => {
    const dims = FEATURES.length;
    const pinned = parsePinned(NEW_CARD, FEATURES);
    const kept = keptColumns(dims, pinned);
    expect(kept).toHaveLength(dims - 1);
    const fit = {
      weights: kept.map((_, j) => 0.1 * (j + 1)),
      mean: kept.map((_, j) => j + 0.5),
      scale: kept.map((_, j) => j + 2),
    };
    const wide = widenFit(dims, kept, fit);
    const at = pinned[0]!;
    expect([wide.weights[at], wide.mean[at], wide.scale[at]]).toEqual([0, 0, 1]);
    expect(wide.weights[kept[3]!]).toBe(fit.weights[3]);
    expect(wide.scale[kept[3]!]).toBe(fit.scale[3]);
    const row = {
      version: 2,
      features: [...FEATURES],
      ...wide,
      calibration: { slope: 1, intercept: 0 },
      params: PARAMS,
      fittedOn: 'test',
    };
    expect(learnedRankerSchema.safeParse(row).success).toBe(true);
  });
});
