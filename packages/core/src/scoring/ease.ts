/// <reference lib="es2025.float16" />
/**
 * EASE (Steck, "Embarrassingly Shallow Autoencoders for Sparse Data", WWW 2019): an item-item linear model fitted in
 * closed form on one commander's decks. With G = XᵀX + λI over the decks' card sets and P = G⁻¹, the weight from card i
 * to card j is B_ij = −P_ij / P_jj (B_jj = 0), and a deck's score for card j is Σ_{i in deck} B_ij. Unlike pair lift,
 * which adds each pair's association on its own, the regression discounts cards that say the same thing as each other.
 *
 * A commander with too few decks of its own borrows a model fitted on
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
  encode?: (source: number, weights: Float64Array, strongest: number[]) => void,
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
    if (most === 0) {
      encode?.(i, weights, []);
      continue;
    }
    const floor = Float64Array.from(sizes).sort()[n - most]!;
    const strongest: number[] = [];
    for (let j = 0; j < n; j++) if (sizes[j]! >= floor && j !== i) strongest.push(j);
    strongest.sort((a, b) => sizes[b]! - sizes[a]! || a - b);
    encode?.(i, weights, strongest.slice(0, most));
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

/**
 * A deck's EASE inputs for a v4 learned ranker (T125): `input` reads a card's scores against the deck; null when there's
 * nothing to score from, where the ranker reads its fit's mean and the input carries no weight.
 */
export interface EaseContext {
  input(cardId: number): LearnedEaseInput | null;
}

// Format 1 uses little-endian binary16 values, preceded by a uint16 destination for sparse rows.
const HALF_BYTES = Uint16Array.BYTES_PER_ELEMENT;
const LINK_BYTES = HALF_BYTES * 2;
const EASE_FORMAT = 1;

export function packedEaseRows(
  model: EaseModel,
  visible: readonly number[],
  links: number | null,
  removed: readonly (readonly number[])[] = [],
): Map<number, Uint8Array> {
  const rows = new Map<number, Uint8Array>();
  prunedEaseScores(model, visible, links === null ? [] : [links], removed, (i, weights, strongest) => {
    const dense = links === null;
    const bytes = new Uint8Array(dense ? model.n * HALF_BYTES : strongest.length * LINK_BYTES);
    const view = new DataView(bytes.buffer);
    let offset = 0;
    for (let pos = 0; pos < (dense ? model.n : strongest.length); pos++) {
      const j = dense ? pos : strongest[pos]!;
      if (!dense) {
        view.setUint16(offset, j, true);
        offset += HALF_BYTES;
      }
      view.setFloat16(offset, weights[j]!, true);
      if (!Number.isFinite(view.getFloat16(offset, true))) throw new Error('Invalid EASE weight');
      offset += HALF_BYTES;
    }
    rows.set(model.items[i]!, bytes);
  });
  return rows;
}

function sumPackedRows(items: readonly number[], rows: Map<number, Uint8Array>, links: number | null) {
  const scores = new Map<number, number>();
  const sums = new Float64Array(items.length);
  const stride = links === null ? HALF_BYTES : LINK_BYTES;
  const count = links === null ? items.length : Math.min(links, items.length - 1);
  const seen = new Int32Array(items.length);
  let rowNumber = 0;
  for (const [source, bytes] of rows) {
    rowNumber++;
    if (bytes.length !== count * stride) throw new Error('Invalid EASE row length');
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    for (let k = 0; k < count; k++) {
      const j = links === null ? k : view.getUint16(k * stride, true);
      const weight = view.getFloat16((k + 1) * stride - HALF_BYTES, true);
      if (
        j >= items.length ||
        seen[j] === rowNumber ||
        !Number.isFinite(weight) ||
        (items[j] === source && (links !== null || weight !== 0))
      )
        throw new Error('Invalid EASE link');
      seen[j] = rowNumber;
      sums[j]! += weight;
    }
  }
  items.forEach((id, j) => {
    if (!rows.has(id)) scores.set(id, sums[j]!);
  });
  return scores;
}

/** Evaluation uses the same wire precision after removing near copies from the inverse. */
export function packedEaseScores(
  model: EaseModel,
  visible: readonly number[],
  links: number | null,
  removed: readonly (readonly number[])[] = [],
): Map<number, number> {
  return sumPackedRows(Array.from(model.items), packedEaseRows(model, visible, links, removed), links);
}

/**
 * JSON null is an authoritative miss. A missing field, a row outside the model or the deck, or a row with null weights
 * (the model holds the card but its stored row is gone) is a serving failure. The server sends one row per model card
 * in the deck as it clamped it (`serving_limits.deckCards`), so cards past the clamp are absent, not missing.
 */
export function decodeEaseScores(payload: unknown, visible: readonly number[], links: number) {
  if (payload === null) return null;
  const p = payload as { format: unknown; colour: unknown; card_ids: unknown; rows: unknown };
  if (
    p?.format !== EASE_FORMAT ||
    typeof p.colour !== 'boolean' ||
    !Array.isArray(p.card_ids) ||
    !p.card_ids.length ||
    p.card_ids.length > EASE_MAX_ITEMS ||
    !p.card_ids.every(Number.isSafeInteger) ||
    new Set(p.card_ids).size !== p.card_ids.length ||
    !Array.isArray(p.rows) ||
    !Number.isInteger(links) ||
    links <= 0
  )
    throw new Error('Invalid EASE payload');
  const deck = new Set(visible);
  const items = new Set<number>(p.card_ids);
  const rows = new Map<number, Uint8Array>();
  for (const row of p.rows) {
    if (
      !Array.isArray(row) ||
      row.length !== 2 ||
      !items.has(row[0]) ||
      !deck.has(row[0]) ||
      rows.has(row[0]) ||
      (row[1] !== null && typeof row[1] !== 'string')
    )
      throw new Error('Unexpected EASE source');
    if (row[1] === null) throw new Error('Missing EASE rows');
    rows.set(
      row[0],
      Uint8Array.from(atob(row[1]), (c) => c.charCodeAt(0)),
    );
  }
  return { colour: p.colour, scores: sumPackedRows(p.card_ids, rows, p.colour ? null : links) };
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
