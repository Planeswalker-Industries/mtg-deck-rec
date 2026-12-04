import { bootstrapMean, type Interval } from './evaluate';

/**
 * Slices of an offline evaluation's graded decks (T116): the TopDeck decks, the player decks per bracket band. Each
 * deck's score is kept per arm by deck id; a null score (non-staple recall on a deck that hid only staples) is no
 * grade. Decks are resampled one by one, so where many decks share a commander the interval is somewhat narrower than
 * the gate's per-commander one: the slices are reported, never gated.
 */

/** Per graded deck id, one arm's score; null where the deck has no grade for it. */
export type DeckScores = ReadonlyMap<string, number | null>;

/** One arm's mean over a slice's graded decks, with its 95% bootstrap interval. */
export interface SliceMean {
  decks: number;
  mean: Interval;
}

/** The candidate against the baseline over a slice's decks graded in both arms. */
export interface SliceLift {
  /** Decks graded in both arms. */
  decks: number;
  baseline: number;
  candidate: number;
  /** Candidate minus baseline, per deck, and its 95% bootstrap interval: the same decks resampled together. */
  lift: Interval;
}

const graded = (scores: DeckScores, id: string): number | null => scores.get(id) ?? null;

const meanOf = (xs: readonly number[]) => (xs.length === 0 ? 0 : xs.reduce((a, b) => a + b, 0) / xs.length);

/** One arm's mean over the slice's decks it graded. */
export function sliceMean(scores: DeckScores, deckIds: Iterable<string>, resamples: number, seed: number): SliceMean {
  const values: number[] = [];
  for (const id of deckIds) {
    const score = graded(scores, id);
    if (score !== null) values.push(score);
  }
  return { decks: values.length, mean: bootstrapMean(values, resamples, seed) };
}

/** The mean paired difference (candidate − baseline) over the slice's decks graded in both arms, with its interval. */
export function pairedSliceLift(
  baseline: DeckScores,
  candidate: DeckScores,
  deckIds: Iterable<string>,
  resamples: number,
  seed: number,
): SliceLift {
  const b: number[] = [];
  const c: number[] = [];
  for (const id of deckIds) {
    const before = graded(baseline, id);
    const after = graded(candidate, id);
    if (before === null || after === null) continue;
    b.push(before);
    c.push(after);
  }
  return {
    decks: b.length,
    baseline: meanOf(b),
    candidate: meanOf(c),
    lift: bootstrapMean(
      c.map((after, i) => after - (b[i] ?? 0)),
      resamples,
      seed,
    ),
  };
}
