import { bandOf, BRACKET_BANDS } from '@mtg/core/commander';
import { CURVE_TOP_MANA_VALUE } from '@mtg/core/journey';
import {
  curveBucket,
  fitTagNeeds,
  floorSigma,
  GramAccumulator,
  needsState,
  sample,
  seededRandom,
  SIGMA_FLOOR_CARDS,
  sparsifyTopK,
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
 * The ridge, per row of X (λ = this × rows, so its strength doesn't move with the corpus size). Task 4's dev grids,
 * "+ needs" recall lift: 1e-5 +0.0, 1e-4 +0.1, 1e-3 +0.2, 1e-2 +0.3, 1e-1 +0.2, 1 +0.1 points: the peak.
 */
export const NEEDS_LAMBDA_PER_ROW = 1e-2;
/**
 * Input weights kept per output (`topKFit`): the smallest of Task 4's grid (16, 32, 64, 128, 256) within the best's dev
 * interval. All five lifted recall +0.2 to +0.3 at the settled λ, and 16 was among the best.
 */
export const NEEDS_TOP_K = 16;
/**
 * The hiding mix's deeper levels: completeness shares a training row (and a fit-set deck) may be cut to after the
 * hold-out's 10, each drawn as often as the hold-out's hiding alone. Real Adds run on decks 30–90% complete. In B and
 * the fit set it lifts 50%-complete decks +0.3 points against +0.1 without it, at no cost on whole decks (Task 4).
 */
export const NEEDS_HIDING_MIX = [0.75, 0.5, 0.3] as const;
/** Mana-value buckets as deck columns: 0 to `CURVE_TOP_MANA_VALUE`, the last for that and above (`curveBucket`). */
export const CURVE_COLUMNS = CURVE_TOP_MANA_VALUE + 1;
/** The hiding draw for B's training rows: its own salt, so it isn't the hold-out's draw on any deck. */
const NEEDS_HIDE_SALT = 'needs-hide';
/** Which level of a hiding mix a deck draws, and the draw of its extra hidden cards: their own salts. */
const NEEDS_DEPTH_SALT = 'needs-depth';
const NEEDS_EXTRA_SALT = 'needs-extra';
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
  /** Whether mana-value buckets join the deck columns (inputs and outputs). The hierarchy block never constrains them. */
  curve: boolean;
  /** Completeness shares mixed into the training rows besides the hold-out's hiding alone (`depthOf`); empty for none. */
  hiding: readonly number[];
  /**
   * Whether TopDeck's tournament decks up to the cutoff join B's training rows beside the base (each in its estimated
   * band, as every row is): does tournament play sharpen the relationships, or skew them for casual decks?
   */
  withTopdeck: boolean;
  /** Input weights kept per output (`topKFit`), or null for the dense B. */
  topK: number | null;
}

/**
 * The settled model (Task 4, dev half, recall lift over the baseline): "does" and "cares" tags (+0.3; does alone +0.2),
 * the hierarchy block (+0.3; without it +0.2), the hiding mix (50%-complete decks +0.3; without it +0.2), top k (+0.3;
 * dense +0.2). Out, by the owner's rule that an extra stays only if it adds dev recall: the commander trigger families
 * and the curve buckets (+0.3 with each, as without).
 */
export const FULL_NEEDS: NeedsOptions = {
  kinds: ['does', 'cares'],
  triggers: false,
  constrained: true,
  curve: false,
  hiding: NEEDS_HIDING_MIX,
  withTopdeck: false,
  topK: NEEDS_TOP_K,
};

/** The fits a graded run makes from the base: the settled model, and one ablation per choice, each its own B. */
export const NEEDS_FITS = {
  full: FULL_NEEDS,
  withTriggers: { ...FULL_NEEDS, triggers: true },
  does: { ...FULL_NEEDS, kinds: ['does'] },
  unconstrained: { ...FULL_NEEDS, constrained: false },
  withCurve: { ...FULL_NEEDS, curve: true },
  noMix: { ...FULL_NEEDS, hiding: [] },
  dense: { ...FULL_NEEDS, topK: null },
  topdeck: { ...FULL_NEEDS, withTopdeck: true },
} as const satisfies Record<string, NeedsOptions>;
export type NeedsFitName = keyof typeof NEEDS_FITS;

/**
 * A deck's hiding level under a mix: undefined for the hold-out's hiding alone, else the completeness share it is cut to.
 * Each level, the hold-out's included, is drawn equally often, by a stable draw on the deck's id.
 */
export function depthOf(seed: number, salt: string, deckId: string, mix: readonly number[]): number | undefined {
  if (mix.length === 0) return undefined;
  const pick = Math.min(mix.length, Math.floor(stableUnit(`${seed}:${salt}:${deckId}`) * (mix.length + 1)));
  return pick === 0 ? undefined : mix[pick - 1];
}

/**
 * The model's columns. Deck columns come first among the inputs and are the outputs, in the same order: the tags, then
 * the mana-value buckets when the fit has them. Then the commander's deck columns (the same columns), the estimated
 * bracket band (one-hot, so it is also each output's intercept), and the commander's trigger families.
 */
export interface NeedsColumns {
  options: NeedsOptions;
  /** Snapshot tag index of each tag column, the first deck columns. */
  tags: number[];
  /** T: every deck column, the tags' and then the curve's. */
  deckColumns: number;
  /** Curve bucket columns, after the tags' (0 without the curve). */
  curveColumns: number;
  /** Snapshot tag index → deck column, -1 for a tag that isn't one. */
  columnOf: Int32Array;
  /** Deck columns per kind. */
  perKind: Record<TagKind, number>;
  /** Every input: deck tags, commander tags, bands, trigger families. */
  inputs: number;
  offsets: { commander: number; band: number; trigger: number };
  /** Per card, its deck columns, ascending (parents included, as the snapshot holds them; then its curve bucket). */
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
  const curveColumns = options.curve ? CURVE_COLUMNS : 0;
  if (options.curve)
    for (const id of data.nonland) {
      const manaValue = data.cards.get(id)?.summary.manaValue;
      if (manaValue === undefined) continue;
      const c = cardColumns.get(id) ?? [];
      c.push(tags.length + Number(curveBucket(manaValue)));
      cardColumns.set(id, c);
    }
  const families = tags.map((t, j) => [j, ...columnsOf(content.tagFamily[t] ?? [])]);
  const t = tags.length + curveColumns;
  const offsets = { commander: t, band: 2 * t, trigger: 2 * t + BRACKET_BANDS.length };
  return {
    options,
    tags,
    deckColumns: t,
    curveColumns,
    columnOf,
    perKind,
    inputs: offsets.trigger + (options.triggers ? TRIGGER_COLUMNS.length : 0),
    offsets,
    cardColumns,
    // A curve column has no family: its output may read every input, its own bucket included.
    family: (j) => (options.constrained && j < tags.length ? (families[j] ?? [j]) : []),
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

function commanderInputs(world: NeedsWorld, deck: Pick<EvalDeck, 'key' | 'commanderIds'>): number[] {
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
  const counts = new Float64Array(world.columns.deckColumns);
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
  const t = world.columns.deckColumns;
  const z = new Float64Array(world.columns.inputs - t);
  for (const i of fixed) z[i - t] = 1;
  return z;
}

/**
 * The training row of a deck: X from the deck less one hiding draw (cut deeper by the fit's hiding mix, if any), Y from
 * the whole deck. Null below the hiding count.
 */
export function trainingRow(world: NeedsWorld, deck: EvalDeck): { x: SparseRow; y: SparseRow; full: NeedsDeckView } | null {
  const nonland = deck.cardIds.filter((id) => world.data.nonland.has(id));
  if (nonland.length < world.hiddenCards) return null;
  const hidden = new Set(sample(nonland, world.hiddenCards, seededRandom(seedFor(world.seed, NEEDS_HIDE_SALT, deck.id))));
  const completeness = depthOf(world.seed, NEEDS_DEPTH_SALT, deck.id, world.columns.options.hiding);
  if (completeness !== undefined) {
    const rest = nonland.filter((id) => !hidden.has(id));
    const count = Math.max(0, rest.length - Math.round(completeness * nonland.length));
    for (const id of sample(rest, count, seededRandom(seedFor(world.seed, NEEDS_EXTRA_SALT, deck.id)))) hidden.add(id);
  }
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
export function deckNeedsState(
  world: NeedsWorld,
  fit: NeedsFit,
  deck: EvalDeck,
  visible: readonly number[],
  sigmaFloor?: number,
): NeedsState {
  return needsState(
    deckView(world, visible),
    fit.model,
    denseFixed(world, fixedInputs(world, deck, visible)),
    fit.slots.byKey.get(deck.key) ?? fit.slots.overall,
    fit.sigma,
    sigmaFloor,
  );
}

/**
 * A commander's mean base deck as the needs model reads it (T119 step 1b, Δshortfall_cmdr's deck): its decks' mean tag
 * counts and mean nonland count, its commander columns, and its decks' band shares in place of one band. A commander
 * with no base decks takes `fallback` (the base's mean deck), so its own columns still steer ŷ.
 */
export function commanderMeanState(
  world: NeedsWorld,
  fit: NeedsFit,
  commander: Pick<EvalDeck, 'key' | 'commanderIds'>,
  decks: readonly EvalDeck[],
  bandShares: readonly number[],
  fallback: NeedsDeckView,
): NeedsState {
  const view = decks.length > 0 ? meanDeckView(world, decks) : fallback;
  const z = denseFixed(world, commanderInputs(world, commander));
  const { band } = world.columns.offsets;
  const t = world.columns.deckColumns;
  bandShares.forEach((share, b) => {
    z[band + b - t] = share;
  });
  return needsState(view, fit.model, z, fit.slots.byKey.get(commander.key) ?? fit.slots.overall, fit.sigma);
}

/** The mean deck of some decks: per deck column, its mean count, and the mean nonland count. */
export function meanDeckView(world: NeedsWorld, decks: readonly EvalDeck[]): NeedsDeckView {
  const counts = new Float64Array(world.columns.deckColumns);
  let cards = 0;
  for (const deck of decks) {
    const v = deckView(world, deck.cardIds);
    cards += v.cards;
    for (let c = 0; c < counts.length; c++) counts[c] = (counts[c] ?? 0) + (v.counts[c] ?? 0);
  }
  const n = Math.max(1, decks.length);
  for (let c = 0; c < counts.length; c++) counts[c] = (counts[c] ?? 0) / n;
  return { cards: cards / n, counts };
}

/** The pooled tag shares of some decks (per deck column, cards carrying it over nonland slots): a commander's mean profile. */
export function meanProfile(world: NeedsWorld, decks: readonly EvalDeck[]): Float64Array {
  const counts = new Float64Array(world.columns.deckColumns);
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
  /** Per input, its RMS over B's training rows: what the top-k cut scales each weight by. */
  inputRms: Float64Array;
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
  const t = columns.deckColumns;
  const d = columns.inputs;
  const slots = needsSlots(world, decks);

  let started = performance.now();
  const acc = new GramAccumulator(d, t);
  for (const deck of decks) {
    if (inSigma(world, deck)) continue;
    const row = trainingRow(world, deck);
    if (row) acc.add(row.x, row.y);
  }
  onGram?.(acc);
  const gramMs = performance.now() - started;

  started = performance.now();
  const lambda = lambdaPerRow * acc.rows;
  const xtx = acc.gram();
  const inputRms = Float64Array.from({ length: d }, (_, i) => Math.sqrt((xtx[i * d + i] ?? 0) / Math.max(1, acc.rows)));
  const weights = fitTagNeeds({ xtx, xty: acc.xty, inputs: d, outputs: t, lambda, family: columns.family });
  const model: TagNeedsModel = { tags: t, inputs: d, weights };
  const fitMs = performance.now() - started;

  started = performance.now();
  const measured = measureSigma(world, decks, model, slots);
  const sigmaMs = performance.now() - started;

  const dense: NeedsFit = {
    model,
    sigma: measured.sigma,
    inputRms,
    slots,
    lambda,
    rows: { fit: acc.rows, sigma: measured.rows },
    ms: { gram: gramMs, fit: fitMs, sigma: sigmaMs },
  };
  const k = columns.options.topK;
  return k === null ? dense : topKFit(world, decks, dense, k);
}

/** Whether a base deck is among those that estimate σ (held out of B's fit). */
const inSigma = (world: NeedsWorld, deck: EvalDeck) => stableUnit(`${world.seed}:${SIGMA_SALT}:${deck.id}`) < SIGMA_SHARE;

/** x·B for one sparse row of X: the predicted shares of every deck column, written into `out`. */
function predictShares(x: SparseRow, model: TagNeedsModel, out: Float64Array): void {
  const t = model.tags;
  const weights = model.weights;
  out.fill(0);
  for (let p = 0; p < x.indices.length; p++) {
    const base = (x.indices[p] ?? 0) * t;
    const v = x.values[p] ?? 0;
    for (let o = 0; o < t; o++) out[o] = (out[o] ?? 0) + v * (weights[base + o] ?? 0);
  }
}

/**
 * How well B predicts one deck's own tag counts from the deck less B's hiding draw: the RMS residual in cards over the
 * deck columns, and the mean squared standardised residual (σ floored at one card). N is the deck's own nonland count,
 * so a deck that runs fewer lands than its commander's crowd isn't read as incoherent.
 */
export function deckResidual(world: NeedsWorld, fit: NeedsFit, deck: EvalDeck): { cards: number; z: number } | null {
  const row = trainingRow(world, deck);
  if (!row) return null;
  const t = fit.model.tags;
  const predicted = new Float64Array(t);
  predictShares(row.x, fit.model, predicted);
  const sigma = floorSigma(fit.sigma);
  let squares = 0;
  let z = 0;
  for (let o = 0; o < t; o++) {
    const r = row.full.cards * (predicted[o] ?? 0) - (row.full.counts[o] ?? 0);
    squares += r * r;
    z += (r / (sigma[o] ?? SIGMA_FLOOR_CARDS)) ** 2;
  }
  return { cards: Math.sqrt(squares / Math.max(1, t)), z: z / Math.max(1, t) };
}

/** σ̂: per tag, the RMS of N·(x̃B + zB)_t − x_t over the σ decks under B's own hiding, N their commander's slots. */
function measureSigma(
  world: NeedsWorld,
  decks: readonly EvalDeck[],
  model: TagNeedsModel,
  slots: NeedsFit['slots'],
): { sigma: Float64Array; rows: number } {
  const t = model.tags;
  const squares = new Float64Array(t);
  let rows = 0;
  const predicted = new Float64Array(t);
  for (const deck of decks) {
    if (!inSigma(world, deck)) continue;
    const row = trainingRow(world, deck);
    if (!row) continue;
    predictShares(row.x, model, predicted);
    const n = slots.byKey.get(deck.key) ?? slots.overall;
    for (let o = 0; o < t; o++) {
      const r = n * (predicted[o] ?? 0) - (row.full.counts[o] ?? 0);
      squares[o] = (squares[o] ?? 0) + r * r;
    }
    rows++;
  }
  return { sigma: Float64Array.from(squares, (x) => Math.sqrt(x / Math.max(1, rows))), rows };
}

/**
 * A fit's B cut to its top k inputs per output, ranked by |B[s,t]| × RMS(x_s) (each weight's typical contribution to ŷ),
 * the band rows always kept (each output's intercept), and σ measured again for the cut B, as serving would store it.
 */
export function topKFit(world: NeedsWorld, decks: readonly EvalDeck[], fit: NeedsFit, k: number): NeedsFit {
  const { band } = world.columns.offsets;
  const weights = sparsifyTopK(fit.model.weights, fit.model.inputs, fit.model.tags, k, {
    scale: fit.inputRms,
    keep: (s) => s >= band && s < band + BRACKET_BANDS.length,
  });
  const model: TagNeedsModel = { ...fit.model, weights };
  const started = performance.now();
  const measured = measureSigma(world, decks, model, fit.slots);
  return {
    ...fit,
    model,
    sigma: measured.sigma,
    rows: { fit: fit.rows.fit, sigma: measured.rows },
    ms: { ...fit.ms, sigma: fit.ms.sigma + performance.now() - started },
  };
}
