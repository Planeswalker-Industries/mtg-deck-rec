import { describe, expect, it } from 'vitest';
import { neighbourIndex } from '@mtg/core/scoring';
import { nearCopies } from './eval-holdout';

const DECKS = [
  [1, 2, 3, 4],
  [1, 2, 3, 5],
  [6, 7, 8, 9],
];
/** Jaccard at which 3 shared cards of 5 in all (0.6) count as a near copy. */
const JACCARD = 0.6;

describe('nearCopies', () => {
  const index = neighbourIndex(DECKS);

  it('finds the training decks at least that like the graded deck, and only those', () => {
    expect(nearCopies(index, [1, 2, 3, 4], JACCARD)).toEqual([
      [1, 2, 3, 4],
      [1, 2, 3, 5],
    ]);
  });

  it('finds none for a deck sharing too little', () => {
    expect(nearCopies(index, [1, 6, 10, 11], JACCARD)).toEqual([]);
  });
});
