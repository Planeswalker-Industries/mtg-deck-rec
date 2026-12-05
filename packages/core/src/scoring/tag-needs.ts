/**
 * A deck's needs in tag space (ranker v3, step 1): a ridge regression from what a deck holds to what a finished deck
 * like it holds, both as Tagger tag shares, trained on decks with cards hidden. A candidate card is then scored by how
 * a move changes the gap between the predicted needs and the deck's real tag counts.
 *
 * Spec: `docs/plan_files/2026-12-04-plan-value-design.md`, "Predicted needs" and "Exact definitions".
 *
 * Shapes. T deck-tag columns come first among the d inputs and are also the T outputs, in the same order; the other
 * d − T inputs (commander tags, bracket band, trigger families) are fixed per deck. B is d × T, row-major: B[s, t] at
 * `s * T + t`, the weight of input s on output tag t.
 */
import { choleskyFactor, choleskySolve, solveSymmetric } from './learned';

/** σ's floor: one card, the spread of a one-card change, so a rare tag can't produce a huge residual. */
export const SIGMA_FLOOR_CARDS = 1;

/** A sparse row: parallel column indices and values. Indices must be distinct. */
export interface SparseRow {
  indices: ArrayLike<number>;
  values: ArrayLike<number>;
}

/**
 * Accumulates XᵀX and XᵀY over sparse rows. XᵀX is kept as its upper triangle (`gram()` mirrors it on read); both in
 * double precision, since hundreds of thousands of rows are summed.
 */
export class GramAccumulator {
  readonly inputs: number;
  readonly outputs: number;
  /** XᵀY, inputs × outputs, row-major. */
  readonly xty: Float64Array;
  rows = 0;
  private readonly upper: Float64Array;
  /** Last call each input column was seen in, to refuse repeated indices without allocating per row. */
  private readonly seen: Int32Array;
  /** Counts every call, refused ones included, so a refused row's marks can't refuse the next row. */
  private calls = 0;

  constructor(inputs: number, outputs: number) {
    this.inputs = inputs;
    this.outputs = outputs;
    this.upper = new Float64Array(inputs * inputs);
    this.xty = new Float64Array(inputs * outputs);
    this.seen = new Int32Array(inputs).fill(-1);
  }

  /** Adds one row of X and its row of Y, both sparse, with an optional weight. */
  add(x: SparseRow, y: SparseRow, weight = 1): void {
    const d = this.inputs;
    const m = this.outputs;
    const xi = x.indices;
    const xv = x.values;
    const stamp = this.calls++;
    for (let p = 0; p < xi.length; p++) {
      const i = xi[p] ?? -1;
      if (!(i >= 0 && i < d)) throw new Error(`GramAccumulator: input column ${i} is outside 0..${d - 1}`);
      if (this.seen[i] === stamp) throw new Error(`GramAccumulator: input column ${i} repeats in one row`);
      this.seen[i] = stamp;
    }
    for (let q = 0; q < y.indices.length; q++) {
      const o = y.indices[q] ?? -1;
      if (!(o >= 0 && o < m)) throw new Error(`GramAccumulator: output column ${o} is outside 0..${m - 1}`);
    }
    for (let p = 0; p < xi.length; p++) {
      const i = xi[p] ?? 0;
      const vi = weight * (xv[p] ?? 0);
      for (let q = p; q < xi.length; q++) {
        const j = xi[q] ?? 0;
        const at = i <= j ? i * d + j : j * d + i;
        this.upper[at] = (this.upper[at] ?? 0) + vi * (xv[q] ?? 0);
      }
      const row = i * m;
      for (let q = 0; q < y.indices.length; q++) {
        const at = row + (y.indices[q] ?? 0);
        this.xty[at] = (this.xty[at] ?? 0) + vi * (y.values[q] ?? 0);
      }
    }
    this.rows++;
  }

  /** The full symmetric XᵀX, d × d, row-major. */
  gram(): Float64Array {
    const d = this.inputs;
    const out = new Float64Array(d * d);
    for (let i = 0; i < d; i++)
      for (let j = i; j < d; j++) {
        const v = this.upper[i * d + j] ?? 0;
        out[i * d + j] = v;
        out[j * d + i] = v;
      }
    return out;
  }
}

/** The inverse of a symmetric positive definite A (d × d, row-major), from one Cholesky factor. */
export function symmetricInverse(a: ArrayLike<number>, d: number): Float64Array {
  const l = choleskyFactor(a, d);
  const out = new Float64Array(d * d);
  const unit = new Float64Array(d);
  for (let j = 0; j < d; j++) {
    unit.fill(0);
    unit[j] = 1;
    const col = choleskySolve(l, unit, d);
    for (let i = 0; i < d; i++) out[i * d + j] = col[i] ?? 0;
  }
  return out;
}

export interface TagNeedsFitInput {
  /** XᵀX, inputs × inputs, full and symmetric (`GramAccumulator.gram()`). */
  xtx: ArrayLike<number>;
  /** XᵀY, inputs × outputs, row-major. */
  xty: ArrayLike<number>;
  inputs: number;
  /** T: the output tags, which are also the first T inputs (the deck-tag columns). */
  outputs: number;
  /** The ridge Λ: one strength for every input, or one per input (a diagonal Λ). */
  lambda: number | ArrayLike<number>;
  /**
   * C_j: the deck-tag input columns output j may not use (j itself, its ancestors and its descendants). Only deck-tag
   * columns (below `outputs`) may appear: commander, band and trigger columns are never constrained.
   */
  family: (output: number) => readonly number[];
}

/**
 * B by the constrained closed form: with P = (XᵀX + Λ)⁻¹ and E the unit vectors of C_j,
 * b_j = P·Xᵀy_j − P·E·(EᵀPE)⁻¹·EᵀP·Xᵀy_j. That equals a ridge fitted without C_j's columns, at the cost of one inverse
 * plus one family-sized solve per output. Returns B, inputs × outputs, row-major, with C_j's entries exactly 0.
 */
export function fitTagNeeds({ xtx, xty, inputs: d, outputs: m, lambda, family }: TagNeedsFitInput): Float64Array {
  const a = Float64Array.from(xtx);
  for (let i = 0; i < d; i++) a[i * d + i] = (a[i * d + i] ?? 0) + (typeof lambda === 'number' ? lambda : (lambda[i] ?? 0));
  const p = symmetricInverse(a, d);
  // U = P·XᵀY: the unconstrained ridge solution for every output at once.
  const u = new Float64Array(d * m);
  for (let i = 0; i < d; i++)
    for (let k = 0; k < d; k++) {
      const pik = p[i * d + k] ?? 0;
      if (pik === 0) continue;
      const src = k * m;
      const dst = i * m;
      for (let j = 0; j < m; j++) u[dst + j] = (u[dst + j] ?? 0) + pik * (xty[src + j] ?? 0);
    }
  for (let j = 0; j < m; j++) {
    // Deduplicated: a closure lists each tag with itself and may hold cycles, and a repeat makes EᵀPE singular.
    const c = [...new Set(family(j))];
    if (c.length === 0) continue;
    for (const s of c) if (s < 0 || s >= m) throw new Error(`fitTagNeeds: output ${j}'s family holds ${s}, not a deck-tag column`);
    // v = (EᵀPE)⁻¹·Eᵀu_j, then b_j = u_j − P·E·v.
    const k = c.length;
    const sub = new Float64Array(k * k);
    const rhs = new Float64Array(k);
    for (let r = 0; r < k; r++) {
      const cr = c[r] ?? 0;
      for (let q = 0; q < k; q++) sub[r * k + q] = p[cr * d + (c[q] ?? 0)] ?? 0;
      rhs[r] = u[cr * m + j] ?? 0;
    }
    const v = solveSymmetric(sub, rhs, k);
    for (let i = 0; i < d; i++) {
      let s = 0;
      for (let r = 0; r < k; r++) s += (p[i * d + (c[r] ?? 0)] ?? 0) * (v[r] ?? 0);
      u[i * m + j] = (u[i * m + j] ?? 0) - s;
    }
    for (const s of c) u[s * m + j] = 0;
  }
  return u;
}

/** How `sparsifyTopK` ranks and keeps input weights. */
export interface SparsifyOptions {
  /**
   * Per input, its typical size (such as its RMS over training rows): an input weight's rank is |B[s,t]| × scale[s],
   * its typical contribution to ŷ, so a large weight on a rare input doesn't crowd out a common one.
   */
  scale?: ArrayLike<number>;
  /** Inputs every output keeps beyond its k (such as the band rows, each output's intercept). */
  keep?: (input: number) => boolean;
}

/**
 * A copy of B keeping, for each output, only its k largest input weights by magnitude (times `scale` when given), ties
 * to the lower input, plus every input `keep` names.
 */
export function sparsifyTopK(
  weights: ArrayLike<number>,
  inputs: number,
  outputs: number,
  k: number,
  options: SparsifyOptions = {},
): Float64Array {
  const { scale, keep } = options;
  const out = new Float64Array(inputs * outputs);
  const order = Array.from({ length: inputs }, (_, s) => s).filter((s) => !keep?.(s));
  const kept = keep ? Array.from({ length: inputs }, (_, s) => s).filter(keep) : [];
  for (let j = 0; j < outputs; j++) {
    const mag = (s: number) => Math.abs(weights[s * outputs + j] ?? 0) * (scale ? (scale[s] ?? 0) : 1);
    order.sort((x, y) => mag(y) - mag(x) || x - y);
    for (const s of [...order.slice(0, Math.min(k, order.length)), ...kept]) out[s * outputs + j] = weights[s * outputs + j] ?? 0;
  }
  return out;
}

/** A fitted needs model. */
export interface TagNeedsModel {
  /** T: deck-tag columns, the first T inputs and the T outputs. */
  tags: number;
  /** d: every input column. */
  inputs: number;
  /** B, inputs × tags, row-major. */
  weights: Float64Array;
}

/** A deck as the model sees it: per deck tag, how many of its nonland cards carry it (parents included), and n. */
export interface NeedsDeck {
  counts: ArrayLike<number>;
  /** n(D): nonland cards, commanders excluded. */
  cards: number;
}

/** A deck's needs, kept so each candidate move costs a rescale plus a few rows of B. */
export interface NeedsState {
  model: TagNeedsModel;
  /** N: the nonland slots of a finished deck for this commander, from base decks. */
  slots: number;
  /** σ_t, floored (at `SIGMA_FLOOR_CARDS` unless asked otherwise). */
  sigma: Float64Array;
  cards: number;
  counts: Float64Array;
  /** N · z · B_z: the part of ŷ that doesn't depend on the deck's cards. */
  fixed: Float64Array;
  /** ŷ(D). */
  needs: Float64Array;
  /** S(D) = Σ_t max(0, r_t)². */
  shortfall: number;
  /** P(D) = Σ_t max(0, −r_t)². */
  surplus: number;
}

/** σ_t = max(σ̂_t, the floor): one card unless an experiment asks another. */
export function floorSigma(sigma: ArrayLike<number>, floor = SIGMA_FLOOR_CARDS): Float64Array {
  return Float64Array.from(sigma, (s) => Math.max(s, floor));
}

/** S and P for needs ŷ against counts x: r_t = (ŷ_t − x_t) / σ_t. */
function gaps(needs: ArrayLike<number>, counts: ArrayLike<number>, sigma: ArrayLike<number>) {
  let shortfall = 0;
  let surplus = 0;
  for (let t = 0; t < needs.length; t++) {
    const r = ((needs[t] ?? 0) - (counts[t] ?? 0)) / (sigma[t] ?? SIGMA_FLOOR_CARDS);
    if (r > 0) shortfall += r * r;
    else surplus += r * r;
  }
  return { shortfall, surplus };
}

/**
 * ŷ(D) = N · (x̃(D)·B_x + z·B_z), with x̃ = x / n (zero for a commander-only deck), and its shortfall and surplus.
 * `z` holds the d − T non-deck inputs. σ is floored at `floor` (`SIGMA_FLOOR_CARDS` unless an experiment asks another).
 */
export function needsState(
  deck: NeedsDeck,
  model: TagNeedsModel,
  z: ArrayLike<number>,
  slots: number,
  sigma: ArrayLike<number>,
  floor = SIGMA_FLOOR_CARDS,
): NeedsState {
  const t = model.tags;
  const w = model.weights;
  if (z.length !== model.inputs - t) throw new Error(`needsState: z has ${z.length} columns, expected ${model.inputs - t}`);
  const fixed = new Float64Array(t);
  for (let e = 0; e < z.length; e++) {
    const ze = slots * (z[e] ?? 0);
    if (ze === 0) continue;
    const row = (t + e) * t;
    for (let o = 0; o < t; o++) fixed[o] = (fixed[o] ?? 0) + ze * (w[row + o] ?? 0);
  }
  const counts = Float64Array.from(deck.counts);
  const needs = Float64Array.from(fixed);
  if (deck.cards > 0) {
    for (let s = 0; s < t; s++) {
      const share = (slots * (counts[s] ?? 0)) / deck.cards;
      if (share === 0) continue;
      const row = s * t;
      for (let o = 0; o < t; o++) needs[o] = (needs[o] ?? 0) + share * (w[row + o] ?? 0);
    }
  }
  const floored = floorSigma(sigma, floor);
  return { model, slots, sigma: floored, cards: deck.cards, counts, fixed, needs, ...gaps(needs, counts, floored) };
}

/** A card is its deck-tag columns: distinct indices below T, parents included. */
export type CardTags = readonly number[];

export type NeedsMove =
  { kind: 'add'; card: CardTags } | { kind: 'cut'; card: CardTags } | { kind: 'swap'; cardOut: CardTags; cardIn: CardTags };

export interface MoveOptions {
  /**
   * Ablation: hold ŷ at ŷ(D) instead of recomputing it for D′ (no complementarity). Need created is then 0. Self-feedback
   * removal still applies to a leaving card.
   */
  fixedNeeds?: boolean;
  /**
   * Ablation: let a moving card's own row feed its own tags' needs. Off by default: in whichever deck holds the card
   * (D′ for the card arriving, D for the card leaving), ŷ*_t = ŷ_t − (N/n)·(a_c·B_x)_t for t in the card's tags.
   */
  selfFeedback?: boolean;
}

export interface MoveFeatures {
  /** Δshortfall = S(D) − S(D′): positive when the move closes gaps. */
  shortfallDelta: number;
  /** Δsurplus = P(D′) − P(D): positive when the move overfills. */
  surplusDelta: number;
  /** Σ over tags outside the moving cards' own of max(0, ŷ(D′)_t − ŷ(D)_t) / σ_t. */
  needCreated: number;
}

/** Subtracts a card's own row from its own tags' needs, in a deck of `cards` cards that holds it. */
function removeSelf(needs: Float64Array, card: CardTags, state: NeedsState, cards: number): void {
  if (cards <= 0) return;
  const t = state.model.tags;
  const w = state.model.weights;
  const coef = state.slots / cards;
  for (const o of card) {
    let s = 0;
    for (const c of card) s += w[c * t + o] ?? 0;
    needs[o] = (needs[o] ?? 0) - coef * s;
  }
}

/**
 * The move's features against the deck's needs. ŷ(D′) is recomputed incrementally:
 * ŷ(D′) = (n/n′)·(ŷ(D) − N·z·B_z) + (N/n′)·(x′ − x)·B_x + N·z·B_z.
 */
export function moveFeatures(state: NeedsState, move: NeedsMove, options: MoveOptions = {}): MoveFeatures {
  const t = state.model.tags;
  const w = state.model.weights;
  const arriving = move.kind === 'add' ? move.card : move.kind === 'swap' ? move.cardIn : null;
  const leaving = move.kind === 'cut' ? move.card : move.kind === 'swap' ? move.cardOut : null;
  const delta = new Map<number, number>();
  for (const s of arriving ?? []) delta.set(s, (delta.get(s) ?? 0) + 1);
  for (const s of leaving ?? []) delta.set(s, (delta.get(s) ?? 0) - 1);
  const cardsAfter = state.cards + (arriving ? 1 : 0) - (leaving ? 1 : 0);
  const countsAfter = Float64Array.from(state.counts);
  for (const [s, v] of delta) countsAfter[s] = (countsAfter[s] ?? 0) + v;

  if (options.fixedNeeds) {
    // Held at ŷ(D), less the leaving card's own row unless self-feedback is on, so this arm differs from the
    // recomputed one only in complementarity. The arriving card's row isn't in ŷ(D), so an add needs nothing removed.
    let held: Float64Array = state.needs;
    let before: { shortfall: number; surplus: number } = state;
    if (leaving && !options.selfFeedback) {
      held = Float64Array.from(state.needs);
      removeSelf(held, leaving, state, state.cards);
      before = gaps(held, state.counts, state.sigma);
    }
    const after = gaps(held, countsAfter, state.sigma);
    return {
      shortfallDelta: before.shortfall - after.shortfall,
      surplusDelta: after.surplus - before.surplus,
      needCreated: 0,
    };
  }

  const needsAfter = Float64Array.from(state.fixed);
  if (cardsAfter > 0) {
    const scale = state.cards / cardsAfter;
    for (let o = 0; o < t; o++) needsAfter[o] = (needsAfter[o] ?? 0) + scale * ((state.needs[o] ?? 0) - (state.fixed[o] ?? 0));
    const coef = state.slots / cardsAfter;
    for (const [s, v] of delta) {
      if (v === 0) continue;
      const row = s * t;
      for (let o = 0; o < t; o++) needsAfter[o] = (needsAfter[o] ?? 0) + coef * v * (w[row + o] ?? 0);
    }
  }

  // Need created reads raw ŷ on tags outside the moving cards' own, where self-feedback removal changes nothing.
  const own = new Set<number>([...(arriving ?? []), ...(leaving ?? [])]);
  let needCreated = 0;
  for (let o = 0; o < t; o++) {
    if (own.has(o)) continue;
    const rise = (needsAfter[o] ?? 0) - (state.needs[o] ?? 0);
    if (rise > 0) needCreated += rise / (state.sigma[o] ?? SIGMA_FLOOR_CARDS);
  }

  let before: { shortfall: number; surplus: number } = state;
  if (!options.selfFeedback) {
    if (leaving) {
      const needsBefore = Float64Array.from(state.needs);
      removeSelf(needsBefore, leaving, state, state.cards);
      before = gaps(needsBefore, state.counts, state.sigma);
    }
    if (arriving) removeSelf(needsAfter, arriving, state, cardsAfter);
  }
  const after = gaps(needsAfter, countsAfter, state.sigma);
  return {
    shortfallDelta: before.shortfall - after.shortfall,
    surplusDelta: after.surplus - before.surplus,
    needCreated,
  };
}
