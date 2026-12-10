/**
 * EASE (Steck, "Embarrassingly Shallow Autoencoders for Sparse Data", WWW 2019): an item-item linear model fitted in
 * closed form on one commander's decks. With G = XᵀX + λI over the decks' card sets and P = G⁻¹, the weight from card i
 * to card j is B_ij = −P_ij / P_jj (B_jj = 0), and a deck's score for card j is Σ_{i in deck} B_ij. Unlike pair lift,
 * which adds each pair's association on its own, the regression discounts cards that say the same thing as each other.
 *
 * Measured in eval:ranker and eval:holdout's cuts (T125); nothing serves it. A commander with too few decks of its own borrows a model fitted on
 * every deck of its colour identity.
 */

import type { LearnedEaseInput } from './learned-adds';

/**
 * EASE's ridge as a share of the commander's training decks (`--ease-ridge` overrides in eval:ranker): frozen by T125's
 * development-half sweep of 0.1, 0.25 and 0.5 (2026-12-08), best with the colour fallback; the three sat within 0.2 points.
 */
export const EASE_RIDGE_SHARE = 0.25;
/** Cards in fewer training decks than this stay out of EASE: two decks is the least that makes a pair. */
export const EASE_MIN_SUPPORT = 2;
/**
 * At most this many cards per EASE model, the most played first (`--ease-cards` overrides in eval:ranker): the inverse
 * costs the cube and storage the square. T125's sweep found 1,000 within 0.1 points of 1,500 at every ridge (2026-12-08).
 */
export const EASE_MAX_ITEMS = 1000;
/**
 * Commanders with fewer training decks than this get no EASE model of their own (too little to fit item-item weights
 * on) and borrow their colour identity's.
 */
export const EASE_MIN_DECKS = 20;

export interface EaseOptions {
  /** Ridge as a share of the commander's deck count: the more decks, the more evidence it takes to move a weight. */
  lambdaShare: number;
  /** Cards fewer decks than this ran stay out of the model. */
  minSupport: number;
  /** At most this many cards, the most played first: the inverse costs the cube of it. */
  maxItems: number;
}

export interface EaseModel {
  /** Model index → card id. */
  items: Int32Array;
  index: Map<number, number>;
  n: number;
  /** (XᵀX + λI)⁻¹, row-major n × n. */
  p: Float64Array;
}

/** XᵀX + λI over the decks' card sets, before the inverse: what a worker inverts off the main thread. */
export interface EaseGram {
  /** Model index → card id. */
  items: Int32Array;
  index: Map<number, number>;
  n: number;
  /** XᵀX + λI, row-major n × n. */
  g: Float64Array;
}

/** The Gram matrix of these decks' card sets with the ridge on its diagonal, or null under two cards of vocabulary. */
export function easeGram(decks: readonly (readonly number[])[], options: EaseOptions): EaseGram | null {
  const support = new Map<number, number>();
  for (const deck of decks) for (const id of new Set(deck)) support.set(id, (support.get(id) ?? 0) + 1);
  const kept = [...support]
    .filter(([, n]) => n >= options.minSupport)
    .sort((a, b) => b[1] - a[1] || a[0] - b[0])
    .slice(0, options.maxItems)
    .map(([id]) => id);
  const n = kept.length;
  if (n < 2) return null;
  const index = new Map(kept.map((id, i) => [id, i]));
  const g = new Float64Array(n * n);
  for (const deck of decks) {
    const rows = [...new Set(deck)].flatMap((id) => {
      const i = index.get(id);
      return i === undefined ? [] : [i];
    });
    for (const i of rows) for (const j of rows) g[i * n + j]! += 1;
  }
  const lambda = Math.max(1, options.lambdaShare * decks.length);
  for (let i = 0; i < n; i++) g[i * n + i]! += lambda;
  return { items: Int32Array.from(kept), index, n, g };
}

/** The model from a Gram matrix whose `g` now holds its inverse. */
export const easeModelOf = (gram: EaseGram, inverse: Float64Array): EaseModel => ({
  items: gram.items,
  index: gram.index,
  n: gram.n,
  p: inverse,
});

/** Fits the model on these decks' card sets, or null without at least two cards in the vocabulary. */
export function fitEase(decks: readonly (readonly number[])[], options: EaseOptions): EaseModel | null {
  const gram = easeGram(decks, options);
  if (!gram) return null;
  invertSpdInPlace(gram.g, gram.n);
  return easeModelOf(gram, gram.g);
}

/**
 * In-place Gauss-Jordan inverse of a symmetric positive definite matrix: no pivoting needed, since every pivot of an
 * SPD matrix stays positive.
 */
export function invertSpdInPlace(a: Float64Array, n: number): void {
  for (let k = 0; k < n; k++) {
    const kRow = k * n;
    const pivot = a[kRow + k]!;
    a[kRow + k] = 1;
    const inv = 1 / pivot;
    for (let j = 0; j < n; j++) a[kRow + j]! *= inv;
    for (let i = 0; i < n; i++) {
      if (i === k) continue;
      const iRow = i * n;
      const f = a[iRow + k]!;
      if (f === 0) continue;
      a[iRow + k] = 0;
      for (let j = 0; j < n; j++) a[iRow + j]! -= f * a[kRow + j]!;
    }
  }
}

/** The query's column sums of P and P's diagonal under the downdates, and the downdates themselves. */
interface Downdated {
  query: number[];
  colSum: Float64Array;
  diag: Float64Array;
  /** P' = P + Σ v vᵀ / c, one rank-1 term per removed deck. */
  updates: { v: Float64Array; c: number }[];
}

/**
 * Takes `removed` training decks back out of the model (each by a Sherman-Morrison downdate applied only to the entries a
 * score reads: P' = P + v vᵀ / (1 − xᵀv) with v = P x, one after another) and sums P' over the query's rows.
 */
function downdate(model: EaseModel, visible: readonly number[], removed: readonly (readonly number[])[]): Downdated {
  const { n, p, index } = model;
  const rowsOf = (cards: readonly number[]) =>
    [...new Set(cards)].flatMap((id) => {
      const i = index.get(id);
      return i === undefined ? [] : [i];
    });
  const query = rowsOf(visible);
  const colSum = new Float64Array(n);
  for (const i of query) {
    const row = i * n;
    for (let j = 0; j < n; j++) colSum[j]! += p[row + j]!;
  }
  const diag = new Float64Array(n);
  for (let j = 0; j < n; j++) diag[j] = p[j * n + j]!;
  const updates: { v: Float64Array; c: number }[] = [];
  for (const deck of removed) {
    const x = rowsOf(deck);
    if (x.length === 0) continue;
    // v = P' x under the downdates so far.
    const v = new Float64Array(n);
    for (const i of x) {
      const row = i * n;
      for (let j = 0; j < n; j++) v[j]! += p[row + j]!;
    }
    for (const u of updates) {
      let dot = 0;
      for (const i of x) dot += u.v[i]!;
      const s = dot / u.c;
      for (let j = 0; j < n; j++) v[j]! += s * u.v[j]!;
    }
    let xv = 0;
    for (const i of x) xv += v[i]!;
    const c = 1 - xv;
    if (c <= 0) continue;
    updates.push({ v, c });
    let qv = 0;
    for (const i of query) qv += v[i]!;
    for (let j = 0; j < n; j++) {
      colSum[j]! += (qv * v[j]!) / c;
      diag[j]! += (v[j]! * v[j]!) / c;
    }
  }
  return { query, colSum, diag, updates };
}

/**
 * The deck's score for every card of the vocabulary but its own, by card id: Σ_{i in deck} B_ij with B_ij = −P_ij / P_jj.
 * `removed` are training decks to take back out of the model first (a near copy of the deck being graded).
 */
export function easeScores(
  model: EaseModel,
  visible: readonly number[],
  removed: readonly (readonly number[])[] = [],
): Map<number, number> {
  const { query, colSum, diag } = downdate(model, visible, removed);
  const inQuery = new Set(query);
  const scores = new Map<number, number>();
  for (let j = 0; j < model.n; j++) if (!inQuery.has(j)) scores.set(model.items[j]!, -colSum[j]! / diag[j]!);
  return scores;
}

/**
 * Each card of the deck scored from the rest of the deck (leave-one-out, for cuts): Σ_{i in deck, i ≠ j} B_ij, the score
 * card j would get were it not in the deck. Since B_jj = 0 that is (P_jj − Σ_{i in deck} P_ij) / P_jj. A low score is a
 * card the rest of the deck doesn't call for. Cards outside the model aren't in the map. `removed` as in `easeScores`.
 */
export function easeDeckScores(
  model: EaseModel,
  deck: readonly number[],
  removed: readonly (readonly number[])[] = [],
): Map<number, number> {
  const { query, colSum, diag } = downdate(model, deck, removed);
  const scores = new Map<number, number>();
  for (const j of query) scores.set(model.items[j]!, (diag[j]! - colSum[j]!) / diag[j]!);
  return scores;
}

/**
 * The scores a stored, pruned model gives: each card of the deck keeps only its `k` strongest links (by |B_ij|, over every
 * other card of the vocabulary, the deck's own included, as a table of each card's top links would hold them), and a
 * card's score is the sum of the deck's kept links to it. One map per `k`; every vocabulary card outside the deck is in
 * it, at 0 when no kept link reaches it. `removed` as in `easeScores`.
 */
export function prunedEaseScores(
  model: EaseModel,
  visible: readonly number[],
  keep: readonly number[],
  removed: readonly (readonly number[])[] = [],
): Map<number, Map<number, number>> {
  const { n, p, items } = model;
  const { query, diag, updates } = downdate(model, visible, removed);
  const inQuery = new Set(query);
  const most = Math.min(n - 1, Math.max(0, ...keep));
  const out = new Map(keep.map((k) => [k, new Float64Array(n)]));
  const weights = new Float64Array(n);
  const sizes = new Float64Array(n);
  for (const i of query) {
    // Row i of P' and so of B'.
    const row = i * n;
    for (let j = 0; j < n; j++) weights[j] = p[row + j]!;
    for (const u of updates) {
      const s = u.v[i]! / u.c;
      for (let j = 0; j < n; j++) weights[j]! += s * u.v[j]!;
    }
    for (let j = 0; j < n; j++) {
      weights[j] = j === i ? 0 : -weights[j]! / diag[j]!;
      sizes[j] = j === i ? -1 : Math.abs(weights[j]!);
    }
    if (most === 0) continue;
    const floor = Float64Array.from(sizes).sort()[n - most]!;
    const strongest: number[] = [];
    for (let j = 0; j < n; j++) if (sizes[j]! >= floor && j !== i) strongest.push(j);
    strongest.sort((a, b) => sizes[b]! - sizes[a]! || a - b);
    for (const [k, sums] of out) for (const j of strongest.slice(0, k)) sums[j]! += weights[j]!;
  }
  return new Map(
    [...out].map(([k, sums]) => {
      const scores = new Map<number, number>();
      for (let j = 0; j < n; j++) if (!inQuery.has(j)) scores.set(items[j]!, sums[j]!);
      return [k, scores];
    }),
  );
}

/** EASE scores that follow a deck as it grows (a build's picks), one card at a time. */
export interface EaseTracker {
  /** Puts a card in the deck; a card outside the model changes no score. */
  add(cardId: number): void;
  /**
   * The deck's score for a card outside it (`easeScores`), or the neutral score (`neutralEaseScore`) for a card outside
   * the model; null while the deck holds no card of the model (nothing to score from), and for a card already in it.
   */
  score(cardId: number): number | null;
}

/**
 * A tracker for a deck that starts empty: each added card adds its row of P (under the downdates of `removed`, as in
 * `easeScores`) to the column sums, O(n) per card, so every score after a pick reads in O(1). The neutral score is
 * recomputed once per deck change.
 */
export function easeTracker(model: EaseModel, removed: readonly (readonly number[])[] = []): EaseTracker {
  const { n, p, index } = model;
  const { colSum, diag, updates } = downdate(model, [], removed);
  const inDeck = new Set<number>();
  let neutral: number | null = null;
  return {
    add(cardId) {
      const i = index.get(cardId);
      if (i === undefined || inDeck.has(i)) return;
      inDeck.add(i);
      neutral = null;
      const row = i * n;
      for (let j = 0; j < n; j++) colSum[j]! += p[row + j]!;
      for (const u of updates) {
        const s = u.v[i]! / u.c;
        for (let j = 0; j < n; j++) colSum[j]! += s * u.v[j]!;
      }
    },
    score(cardId) {
      if (inDeck.size === 0) return null;
      const j = index.get(cardId);
      if (j !== undefined) return inDeck.has(j) ? null : -colSum[j]! / diag[j]!;
      if (neutral === null) {
        let sum = 0;
        for (let k = 0; k < n; k++) if (!inDeck.has(k)) sum += -colSum[k]! / diag[k]!;
        neutral = n > inDeck.size ? sum / (n - inDeck.size) : 0;
      }
      return neutral;
    },
  };
}

/**
 * A deck's EASE inputs for a v4 learned ranker (T125, evaluation only), following the deck as a build grows: `add` puts
 * a card in, `input` reads a card's scores against the deck so far; null while there's nothing to score from (the first
 * pick), where the ranker reads its fit's mean and the input carries no weight.
 */
export interface EaseContext {
  add(cardId: number): void;
  input(cardId: number): LearnedEaseInput | null;
}

/**
 * The context for one deck: the commander's own model in the own column, else its colour identity's in the fallback
 * column (as the fit fills them); neither, no input. `removed` as in `easeScores`.
 */
export function easeContext(own: EaseModel | null, colour: EaseModel | null, removed: readonly (readonly number[])[] = []): EaseContext {
  const model = own ?? colour;
  if (!model) return { add: () => undefined, input: () => null };
  const tracker = easeTracker(model, removed);
  return {
    add: (cardId) => tracker.add(cardId),
    input(cardId) {
      const s = tracker.score(cardId);
      if (s === null) return null;
      return own ? { own: s, colour: 0 } : { own: 0, colour: s };
    },
  };
}

/**
 * The input a card outside the model gets: the mean of the deck's scores over the model's cards, neither buried nor
 * promoted. A new release missing from a commander's model would otherwise read as the strongest "no" (owner, 2026-12-08).
 */
export function neutralEaseScore(scores: ReadonlyMap<number, number>): number {
  if (scores.size === 0) return 0;
  let sum = 0;
  for (const v of scores.values()) sum += v;
  return sum / scores.size;
}

/**
 * The decks a commander under the deck floor borrows its model from: every training deck whose commanders have exactly
 * its colour identity (a bitmask), so the model only knows cards the commander can run, played the way those colours are.
 */
export function colourIdentityDecks<D extends { identity: number }>(decks: readonly D[], identity: number): D[] {
  return decks.filter((d) => d.identity === identity);
}

/**
 * A higher neutral input for a card outside the model (T125 Task 7): the `q` quantile (interpolated) of the deck's
 * scores over the candidates being ranked that the model knows. At the mean of every model card, a new release sits
 * below the high-EASE cards that fill the top of a list, a month-long new-card penalty after each set. With no known
 * candidate, the mean (`neutralEaseScore`).
 */
export function quantileEaseScore(scores: ReadonlyMap<number, number>, candidates: readonly number[], q: number): number {
  const known = candidates.flatMap((id) => {
    const v = scores.get(id);
    return v === undefined ? [] : [v];
  });
  if (known.length === 0) return neutralEaseScore(scores);
  known.sort((a, b) => a - b);
  const at = (known.length - 1) * q;
  const below = Math.floor(at);
  const above = Math.min(known.length - 1, below + 1);
  return known[below]! + (at - below) * (known[above]! - known[below]!);
}
