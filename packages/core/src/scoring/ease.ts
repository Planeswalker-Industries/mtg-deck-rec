/**
 * EASE (Steck, "Embarrassingly Shallow Autoencoders for Sparse Data", WWW 2019): an item-item linear model fitted in
 * closed form on one commander's decks. With G = XᵀX + λI over the decks' card sets and P = G⁻¹, the weight from card i
 * to card j is B_ij = −P_ij / P_jj (B_jj = 0), and a deck's score for card j is Σ_{i in deck} B_ij. Unlike pair lift,
 * which adds each pair's association on its own, the regression discounts cards that say the same thing as each other.
 *
 * Measured in eval:ranker (T125); nothing serves it.
 */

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

/** Fits the model on these decks' card sets, or null without at least two cards in the vocabulary. */
export function fitEase(decks: readonly (readonly number[])[], options: EaseOptions): EaseModel | null {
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
  invertSpdInPlace(g, n);
  return { items: Int32Array.from(kept), index, n, p: g };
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

/**
 * The deck's score for every card of the vocabulary, by card id. `removed` are training decks to take back out of the
 * model first (a near copy of the deck being graded), each by a Sherman-Morrison downdate applied only to the entries
 * the score reads: P' = P + v vᵀ / (1 − xᵀv) with v = P x, one after another.
 */
export function easeScores(
  model: EaseModel,
  visible: readonly number[],
  removed: readonly (readonly number[])[] = [],
): Map<number, number> {
  const { n, p, index, items } = model;
  const rowsOf = (cards: readonly number[]) =>
    [...new Set(cards)].flatMap((id) => {
      const i = index.get(id);
      return i === undefined ? [] : [i];
    });
  const query = rowsOf(visible);
  // Σ_{i in query} P_ij and P_jj, then the downdates on top.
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
  const inQuery = new Set(query);
  const scores = new Map<number, number>();
  for (let j = 0; j < n; j++) if (!inQuery.has(j)) scores.set(items[j]!, -colSum[j]! / diag[j]!);
  return scores;
}
