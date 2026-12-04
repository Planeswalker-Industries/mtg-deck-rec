import { bandOf, BRACKET_BANDS } from '@mtg/core/commander';
import {
  fitTagNeeds,
  GramAccumulator,
  needsState,
  sample,
  seededRandom,
  stableUnit,
  TRIGGER_COLUMNS,
  triggerColumns,
  type NeedsState,
  type SparseRow,
  type TagNeedsModel,
} from '@mtg/core/scoring';
import { estimateDeck, seedFor, type Data, type EvalDeck } from '../jobs/eval-holdout';
import type { BracketData } from './bracket-data';
import type { SnapshotContent, TagKind } from './eval-snapshot';

/**
 * The needs model's data side (ranker v3, step 1; spec `docs/plan_files/2026-12-04-plan-value-design.md`): its columns,
 * each base deck's rows of X and Y under one hiding draw, the fit, σ and N. The maths is `@mtg/core/scoring`
 * `tag-needs.ts`; this builds its inputs from a snapshot. Only base decks reach it, never fit or graded ones.
 */

/** A tag becomes a column on at least this many legal nonland cards: below it, too few cards for a stable weight. */
export const MIN_TAG_CARDS = 20;
/** The share of base decks held out of B's fit to estimate σ out of sample: tens of thousands of decks. */
export const SIGMA_SHARE = 0.1;
/**
 * The ridge, per row of X: λ = this × rows, so its strength doesn't move with the corpus size. Task 4 picks one on the
 * development half; the constrained closed form loses precision below about 1e-6 in absolute terms.
 */
export const NEEDS_LAMBDA_PER_ROW_GRID = [1e-5, 1e-4, 1e-3, 1e-2] as const;
/** The dry run's ridge until Task 4 settles one: the grid's second value, mild on share columns. */
export const DEFAULT_NEEDS_LAMBDA_PER_ROW = 1e-4;
/** Input weights kept per output when B is sparsified for serving; Task 4 picks the smallest that holds recall. */
export const NEEDS_TOP_K_GRID = [16, 32, 64, 128, 256] as const;
/** The hiding draw for B's training rows: its own salt, so it isn't the hold-out's draw on any deck. */
const NEEDS_HIDE_SALT = 'needs-hide';
/** Which base decks estimate σ: a stable draw by deck id. */
const SIGMA_SALT = 'needs-sigma';

export interface NeedsOptions {
  /** Tag kinds that become columns: both (the model) or "does" only (an ablation arm). */
  kinds: readonly TagKind[];
  /** Whether the commander's trigger families are inputs (an ablation arm leaves them out). */
  triggers: boolean;
  /**
   * Whether each output is kept from its own tag, its ancestors and its descendants (the design's hierarchy block). The
   * ablation that lifts it lets a tag's need read the deck's own count of it; scoring still removes self-feedback.
   */
  constrained: boolean;
}

export const FULL_NEEDS: NeedsOptions = { kinds: ['does', 'cares'], triggers: true, constrained: true };

/** The fits a graded run makes from the base: the model, and the two ablations that each need their own B. */
export const NEEDS_FITS = {
  full: FULL_NEEDS,
  noTriggers: { kinds: ['does', 'cares'], triggers: false, constrained: true },
  does: { kinds: ['does'], triggers: true, constrained: true },
  unconstrained: { kinds: ['does', 'cares'], triggers: true, constrained: false },
} as const satisfies Record<string, NeedsOptions>;
export type NeedsFitName = keyof typeof NEEDS_FITS;

/**
 * The model's columns. Deck-tag columns come first among the inputs and are the outputs, in the same order; then the
 * commander's tags (the same tags), the estimated bracket band (one-hot, so it is also each output's intercept), and
 * the commander's trigger families.
 */
export interface NeedsColumns {
  options: NeedsOptions;
  /** Snapshot tag index of each deck column. */
  tags: number[];
  /** Snapshot tag index → deck column, -1 for a tag that isn't one. */
  columnOf: Int32Array;
  /** Deck columns per kind. */
  perKind: Record<TagKind, number>;
  /** Every input: deck tags, commander tags, bands, trigger families. */
  inputs: number;
  offsets: { commander: number; band: number; trigger: number };
  /** Per card, its deck columns, ascending (parents included, as the snapshot holds them). */
  cardColumns: Map<number, number[]>;
  /** C_j for the fit: j, its ancestors and its descendants among the deck columns. */
  family: (output: number) => number[];
}

export function needsColumns(content: SnapshotContent, data: Data, options: NeedsOptions): NeedsColumns {
  const counts = new Int32Array(content.tagIds.length);
  for (const [id, tags] of content.cardTags) {
    if (!data.nonland.has(id) || !data.cards.get(id)?.legal) continue;
    for (const t of tags) counts[t] = (counts[t] ?? 0) + 1;
  }
  const tags: number[] = [];
  const columnOf = new Int32Array(content.tagIds.length).fill(-1);
  const perKind: Record<TagKind, number> = { does: 0, cares: 0 };
  content.tagIds.forEach((_, t) => {
    const kind = content.tagKind[t] ?? 'does';
    if ((counts[t] ?? 0) < MIN_TAG_CARDS || !options.kinds.includes(kind)) return;
    columnOf[t] = tags.length;
    tags.push(t);
    perKind[kind]++;
  });
  const columnsOf = (list: readonly number[]) => {
    const out: number[] = [];
    for (const t of list) {
      const c = columnOf[t] ?? -1;
      if (c >= 0) out.push(c);
    }
    return out.sort((a, b) => a - b);
  };
  const cardColumns = new Map<number, number[]>();
  for (const [id, list] of content.cardTags) {
    const c = columnsOf(list);
    if (c.length > 0) cardColumns.set(id, c);
  }
  const families = tags.map((t, j) => [j, ...columnsOf(content.tagFamily[t] ?? [])]);
  const t = tags.length;
  const offsets = { commander: t, band: 2 * t, trigger: 2 * t + BRACKET_BANDS.length };
  return {
    options,
    tags,
    columnOf,
    perKind,
    inputs: offsets.trigger + (options.triggers ? TRIGGER_COLUMNS.length : 0),
    offsets,
    cardColumns,
    family: (j) => (options.constrained ? (families[j] ?? [j]) : []),
  };
}

/** What the rows read: the snapshot's cards, tags and brackets, and the hold-out's settings. */
export interface NeedsWorld {
  data: Data;
  content: SnapshotContent;
  brackets: BracketData;
  columns: NeedsColumns;
  /** Nonland cards hidden per deck: the hold-out's count. */
  hiddenCards: number;
  seed: number;
}

/** Per commander key, its fixed inputs: the commander-tag and trigger columns (the band is per deck). */
const commanderCache = new WeakMap<NeedsColumns, Map<string, number[]>>();

function commanderInputs(world: NeedsWorld, deck: EvalDeck): number[] {
  const { columns, content, data } = world;
  let cache = commanderCache.get(columns);
  if (!cache) commanderCache.set(columns, (cache = new Map()));
  let out = cache.get(deck.key);
  if (out) return out;
  const set = new Set<number>();
  for (const id of deck.commanderIds) for (const c of columns.cardColumns.get(id) ?? []) set.add(columns.offsets.commander + c);
  if (columns.options.triggers) {
    const cards = deck.commanderIds.map((id) => ({ name: data.cards.get(id)?.summary.name ?? '', text: content.text.get(id) ?? '' }));
    for (const c of triggerColumns(cards)) set.add(columns.offsets.trigger + c);
  }
  out = [...set].sort((a, b) => a - b);
  cache.set(deck.key, out);
  return out;
}

/** A deck as the needs model reads it: its nonland cards (commanders are never in `cardIds`), tag counts and n. */
export interface NeedsDeckView {
  /** n: nonland cards. */
  cards: number;
  /** Per deck column, the cards carrying it. */
  counts: Float64Array;
}

/** Tag counts of a list of cards, nonland only. */
export function deckView(world: NeedsWorld, cardIds: readonly number[]): NeedsDeckView {
  const counts = new Float64Array(world.columns.tags.length);
  let cards = 0;
  for (const id of cardIds) {
    if (!world.data.nonland.has(id)) continue;
    cards++;
    for (const c of world.columns.cardColumns.get(id) ?? []) counts[c] = (counts[c] ?? 0) + 1;
  }
  return { cards, counts };
}

/** Sparse shares of a view: counts ÷ n over the nonzero columns. */
function shares(view: NeedsDeckView, offset = 0): { indices: number[]; values: number[] } {
  const indices: number[] = [];
  const values: number[] = [];
  if (view.cards === 0) return { indices, values };
  view.counts.forEach((v, c) => {
    if (v === 0) return;
    indices.push(offset + c);
    values.push(v / view.cards);
  });
  return { indices, values };
}

/** z: the fixed inputs of a deck whose visible cards are `visible` (lands included, for the bracket estimate). */
export function fixedInputs(world: NeedsWorld, deck: EvalDeck, visible: readonly number[]): number[] {
  const band = BRACKET_BANDS.indexOf(bandOf(estimateDeck({ ...deck, cardIds: [...visible] }, world.data, world.brackets)));
  return [...commanderInputs(world, deck), world.columns.offsets.band + band].sort((a, b) => a - b);
}

/** z dense over the non-deck inputs, as `needsState` takes it. */
export function denseFixed(world: NeedsWorld, fixed: readonly number[]): Float64Array {
  const t = world.columns.tags.length;
  const z = new Float64Array(world.columns.inputs - t);
  for (const i of fixed) z[i - t] = 1;
  return z;
}

/** The training row of a deck: X from the deck less one hiding draw, Y from the whole deck. Null below the hiding count. */
export function trainingRow(world: NeedsWorld, deck: EvalDeck): { x: SparseRow; y: SparseRow; full: NeedsDeckView } | null {
  const nonland = deck.cardIds.filter((id) => world.data.nonland.has(id));
  if (nonland.length < world.hiddenCards) return null;
  const hidden = new Set(sample(nonland, world.hiddenCards, seededRandom(seedFor(world.seed, NEEDS_HIDE_SALT, deck.id))));
  const visible = deck.cardIds.filter((id) => !hidden.has(id));
  const x = shares(deckView(world, visible));
  for (const i of fixedInputs(world, deck, visible)) {
    x.indices.push(i);
    x.values.push(1);
  }
  const full = deckView(world, deck.cardIds);
  return { x, y: shares(full), full };
}

/** N per commander key: the mean nonland count of its decks, and the overall mean for a key with none. */
export function needsSlots(world: NeedsWorld, decks: readonly EvalDeck[]): { byKey: Map<string, number>; overall: number } {
  const sums = new Map<string, { cards: number; decks: number }>();
  let cards = 0;
  for (const deck of decks) {
    const n = deck.cardIds.filter((id) => world.data.nonland.has(id)).length;
    cards += n;
    const s = sums.get(deck.key);
    if (s) {
      s.cards += n;
      s.decks++;
    } else sums.set(deck.key, { cards: n, decks: 1 });
  }
  return {
    byKey: new Map([...sums].map(([k, s]) => [k, s.cards / s.decks])),
    overall: decks.length > 0 ? cards / decks.length : 0,
  };
}

/** A deck's needs state under one fit: its visible cards' tag counts against ŷ, N from its commander's base decks. */
export function deckNeedsState(world: NeedsWorld, fit: NeedsFit, deck: EvalDeck, visible: readonly number[]): NeedsState {
  return needsState(
    deckView(world, visible),
    fit.model,
    denseFixed(world, fixedInputs(world, deck, visible)),
    fit.slots.byKey.get(deck.key) ?? fit.slots.overall,
    fit.sigma,
  );
}

/** The pooled tag shares of some decks (per deck column, cards carrying it over nonland slots): a commander's mean profile. */
export function meanProfile(world: NeedsWorld, decks: readonly EvalDeck[]): Float64Array {
  const counts = new Float64Array(world.columns.tags.length);
  let slots = 0;
  for (const deck of decks) {
    const view = deckView(world, deck.cardIds);
    slots += view.cards;
    for (let c = 0; c < counts.length; c++) counts[c] = (counts[c] ?? 0) + (view.counts[c] ?? 0);
  }
  if (slots > 0) for (let c = 0; c < counts.length; c++) counts[c] = (counts[c] ?? 0) / slots;
  return counts;
}

/** How far a deck's tag shares sit from a profile: 1 − cosine similarity (0 the same shape, 1 nothing shared). */
export function profileDistance(view: NeedsDeckView, profile: ArrayLike<number>): number {
  if (view.cards === 0) return 1;
  let dot = 0;
  let a = 0;
  let b = 0;
  for (let c = 0; c < view.counts.length; c++) {
    const x = (view.counts[c] ?? 0) / view.cards;
    const y = profile[c] ?? 0;
    dot += x * y;
    a += x * x;
    b += y * y;
  }
  return a > 0 && b > 0 ? 1 - dot / Math.sqrt(a * b) : 1;
}

export interface NeedsFit {
  model: TagNeedsModel;
  /** σ̂_t, the RMS residual in cards on the held-out share, before the floor (`needsState` floors it). */
  sigma: Float64Array;
  slots: { byKey: Map<string, number>; overall: number };
  lambda: number;
  rows: { fit: number; sigma: number };
  ms: { gram: number; fit: number; sigma: number };
}

/**
 * B from `decks` (base decks only), less a stable `SIGMA_SHARE` of them on which σ is then measured: per tag, the RMS
 * of N·(x̃B + zB)_t − x_t over those decks under the same hiding, N being their commander's slots, as scoring reads it.
 */
export function fitNeeds(
  world: NeedsWorld,
  decks: readonly EvalDeck[],
  lambdaPerRow: number,
  onGram?: (acc: GramAccumulator) => void,
): NeedsFit {
  const { columns } = world;
  const t = columns.tags.length;
  const d = columns.inputs;
  const inSigma = (deck: EvalDeck) => stableUnit(`${world.seed}:${SIGMA_SALT}:${deck.id}`) < SIGMA_SHARE;
  const slots = needsSlots(world, decks);

  let started = performance.now();
  const acc = new GramAccumulator(d, t);
  for (const deck of decks) {
    if (inSigma(deck)) continue;
    const row = trainingRow(world, deck);
    if (row) acc.add(row.x, row.y);
  }
  onGram?.(acc);
  const gramMs = performance.now() - started;

  started = performance.now();
  const lambda = lambdaPerRow * acc.rows;
  const weights = fitTagNeeds({ xtx: acc.gram(), xty: acc.xty, inputs: d, outputs: t, lambda, family: columns.family });
  const model: TagNeedsModel = { tags: t, inputs: d, weights };
  const fitMs = performance.now() - started;

  started = performance.now();
  const squares = new Float64Array(t);
  let sigmaRows = 0;
  const predicted = new Float64Array(t);
  for (const deck of decks) {
    if (!inSigma(deck)) continue;
    const row = trainingRow(world, deck);
    if (!row) continue;
    predicted.fill(0);
    const xi = row.x.indices;
    const xv = row.x.values;
    for (let p = 0; p < xi.length; p++) {
      const base = (xi[p] ?? 0) * t;
      const v = xv[p] ?? 0;
      for (let o = 0; o < t; o++) predicted[o] = (predicted[o] ?? 0) + v * (weights[base + o] ?? 0);
    }
    const n = slots.byKey.get(deck.key) ?? slots.overall;
    for (let o = 0; o < t; o++) {
      const r = n * (predicted[o] ?? 0) - (row.full.counts[o] ?? 0);
      squares[o] = (squares[o] ?? 0) + r * r;
    }
    sigmaRows++;
  }
  const sigma = Float64Array.from(squares, (s) => Math.sqrt(s / Math.max(1, sigmaRows)));
  const sigmaMs = performance.now() - started;

  return { model, sigma, slots, lambda, rows: { fit: acc.rows, sigma: sigmaRows }, ms: { gram: gramMs, fit: fitMs, sigma: sigmaMs } };
}
