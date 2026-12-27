import {
  easeGram,
  neighbourIndex,
  neutralEaseScore,
  packedEaseScores,
  quantileEaseScore,
  type EaseContext,
  type EaseGram,
  type GateResult,
  type EaseModel,
  type EaseOptions,
  type NeighbourIndex,
} from '@mtg/core/scoring';
import { countedCardIds } from '../lib/corpus';
import type { EasePool } from '../lib/ease-pool';
import type { EvalDeck } from './eval-holdout';

export const NO_EVAL_EASE: EaseContext = { input: () => ({ own: 0, colour: 0 }) };

export interface EvalEaseModel {
  model: EaseModel;
  colour: boolean;
  copies: NeighbourIndex;
  /** The decks of `copies` the model was fitted without, by index. */
  left?: ReadonlySet<number>;
}

/** Every commander's decks by exact colour identity: what a fallback model is fitted on. */
function decksByIdentity(byCommander: ReadonlyMap<string, readonly EvalDeck[]>): Map<number, EvalDeck[]> {
  const byIdentity = new Map<number, EvalDeck[]>();
  for (const decks of byCommander.values()) {
    for (const deck of decks) {
      const group = byIdentity.get(deck.identity);
      if (group) group.push(deck);
      else byIdentity.set(deck.identity, [deck]);
    }
  }
  return byIdentity;
}

/**
 * Train own and exact-identity fallback models on the cards players chose (as the precompute fits them through
 * `corpus.counted_card_ids`); near copies are found on the whole lists.
 */
export function evalEaseModels(
  pool: Pick<EasePool, 'fit'>,
  byCommander: ReadonlyMap<string, readonly EvalDeck[]>,
  options: EaseOptions & { minDecks: number },
  keep?: (id: number) => boolean,
): (key: string, identity: number) => Promise<EvalEaseModel | null> {
  const byIdentity = decksByIdentity(byCommander);
  const colourModels = new Map<number, Promise<EvalEaseModel | null>>();
  const fit = async (decks: readonly EvalDeck[], colour: boolean): Promise<EvalEaseModel | null> => {
    const cards = decks.map((deck) => {
      const counted = countedCardIds(deck);
      return keep ? counted.filter(keep) : counted;
    });
    const model = await pool.fit(cards, options);
    return model ? { model, colour, copies: neighbourIndex(decks.map((deck) => deck.cardIds)) } : null;
  };
  return async (key, identity) => {
    const own = byCommander.get(key) ?? [];
    if (own.length >= options.minDecks) {
      const model = await fit(own, false);
      if (model) return model;
    }
    let colour = colourModels.get(identity);
    if (!colour) {
      colour = fit(byIdentity.get(identity) ?? [], true);
      colourModels.set(identity, colour);
    }
    return colour;
  };
}

/**
 * Cards counted past a model's size, for the ones that move up when a commander's decks are left out: more than a
 * commander has cards of its own. Where they don't reach, the matrix is counted again from the decks.
 */
const SPARE_CARDS = 250;

/**
 * `easeGram` of these decks without some of them (by index), for many choices of those few: the same matrix to the last
 * bit, taken from counts over all the decks less the left-out ones', in place of a pass over every deck each time.
 */
export function thinnableGram(decks: readonly (readonly number[])[], options: EaseOptions): (left: readonly number[]) => EaseGram | null {
  type Support = readonly [card: number, decks: number];
  // The order `easeGram` fills a model's vocabulary in.
  const byRank = (a: Support, b: Support) => b[1] - a[1] || a[0] - b[0];
  const support = new Map<number, number>();
  for (const deck of decks) for (const id of new Set(deck)) support.set(id, (support.get(id) ?? 0) + 1);
  const ranked = [...support].filter(([, n]) => n >= options.minSupport).sort(byRank);
  const wide = ranked.slice(0, options.maxItems + SPARE_CARDS);
  /** The best card not counted: leaving decks out never moves it up. */
  const beyond = ranked[wide.length];
  const w = wide.length;
  const wideIndex = new Map(wide.map(([id], i) => [id, i]));
  const rowsOf = (deck: readonly number[], index: ReadonlyMap<number, number>) =>
    [...new Set(deck)].flatMap((id) => {
      const i = index.get(id);
      return i === undefined ? [] : [i];
    });
  const together = new Int32Array(w * w);
  for (const deck of decks) {
    const rows = rowsOf(deck, wideIndex);
    for (const i of rows) for (const j of rows) together[i * w + j]! += 1;
  }
  return (left) => {
    const gone = new Map<number, number>();
    for (const deck of left) for (const id of new Set(decks[deck])) gone.set(id, (gone.get(id) ?? 0) + 1);
    const kept = wide
      .map(([id, n]): Support => [id, n - (gone.get(id) ?? 0)])
      .filter(([, n]) => n >= options.minSupport)
      .sort(byRank)
      .slice(0, options.maxItems);
    const last = kept.at(-1);
    if (beyond && (kept.length < options.maxItems || !last || byRank(last, beyond) > 0)) {
      const out = new Set(left);
      return easeGram(
        decks.filter((_, deck) => !out.has(deck)),
        options,
      );
    }
    const n = kept.length;
    if (n < 2) return null;
    const items = Int32Array.from(kept, ([id]) => id);
    const index = new Map(kept.map(([id], i) => [id, i]));
    const from = kept.map(([id]) => wideIndex.get(id)!);
    const g = new Float64Array(n * n);
    for (let i = 0; i < n; i++) {
      const row = from[i]! * w;
      for (let j = 0; j < n; j++) g[i * n + j] = together[row + from[j]!]!;
    }
    for (const deck of left) {
      const rows = rowsOf(decks[deck]!, index);
      for (const i of rows) for (const j of rows) g[i * n + j]! -= 1;
    }
    const lambda = Math.max(1, options.lambdaShare * (decks.length - left.length));
    for (let i = 0; i < n; i++) g[i * n + i]! += lambda;
    return { items, index, n, g };
  };
}

/**
 * `evalEaseModels` for a commander that keeps only some of its training decks: its own model from the kept ones, or
 * under the deck floor its colours' model without the ones it dropped. Neither knows a deck the commander dropped, as a
 * commander that small wouldn't, nor finds it as a near copy.
 */
export function thinnedEaseModels(
  pool: Pick<EasePool, 'fit' | 'fitGram'>,
  byCommander: ReadonlyMap<string, readonly EvalDeck[]>,
  options: EaseOptions & { minDecks: number },
): (key: string, identity: number, kept: readonly EvalDeck[]) => Promise<EvalEaseModel | null> {
  const byIdentity = decksByIdentity(byCommander);
  const colourOf = (identity: number) => {
    const decks = byIdentity.get(identity) ?? [];
    return {
      places: new Map(decks.map((deck, place) => [deck, place])),
      gram: thinnableGram(decks.map(countedCardIds), options),
      copies: neighbourIndex(decks.map((deck) => deck.cardIds)),
    };
  };
  const colours = new Map<number, ReturnType<typeof colourOf>>();
  return async (key, identity, kept) => {
    if (kept.length >= options.minDecks) {
      const model = await pool.fit(kept.map(countedCardIds), options);
      if (model) return { model, colour: false, copies: neighbourIndex(kept.map((deck) => deck.cardIds)) };
    }
    let colour = colours.get(identity);
    if (!colour) colours.set(identity, (colour = colourOf(identity)));
    const { places, gram, copies } = colour;
    const stays = new Set(kept);
    const left = (byCommander.get(key) ?? []).flatMap((deck) => {
      const place = places.get(deck);
      return stays.has(deck) || place === undefined ? [] : [place];
    });
    const model = await pool.fitGram(gram(left));
    return model ? { model, colour: true, copies, left: new Set(left) } : null;
  };
}

/**
 * Identify near copies on the original lists, then trim what was unseen by a stale model before downdating. `left` are
 * decks of the index the model was fitted without: there is nothing of theirs to take out.
 */
export function nearCopies(index: NeighbourIndex, cards: readonly number[], jaccard: number, left?: ReadonlySet<number>): number[][] {
  const set = new Set(cards);
  // A match shares at least ceil(J * |query|) cards. It must contain one card from a prefix
  // long enough that the rest of the query cannot reach that overlap alone.
  const required = Math.max(1, Math.ceil(jaccard * set.size));
  const prefix = [...set]
    .sort((a, b) => (index.postings.get(a)?.length ?? 0) - (index.postings.get(b)?.length ?? 0))
    .slice(0, Math.max(0, set.size - required + 1));
  const candidates = new Set<number>();
  for (const card of prefix) for (const deck of index.postings.get(card) ?? []) candidates.add(deck);
  const copies: number[][] = [];
  for (const deck of [...candidates].sort((a, b) => a - b)) {
    if (left?.has(deck)) continue;
    const list = index.decks[deck] ?? [];
    const both = list.reduce((count, card) => count + Number(set.has(card)), 0);
    if (both / (set.size + list.length - both) >= jaccard) copies.push([...list]);
  }
  return copies;
}

/** Count actual candidate feature reads, excluding the EASE-only journey control. Neutral is a subset of own/colour. */
export const newEaseCoverage = () => ({ own: 0, colour: 0, none: 0, neutral: 0 });
export type EaseCoverage = ReturnType<typeof newEaseCoverage>;

export function easeCoverageCheck(label: string, counts: EaseCoverage) {
  const { own, colour, none, neutral } = counts;
  const line = label + ' EASE candidate reads: own ' + own + ', colour ' + colour + ', none ' + none + ', neutral ' + neutral + '.';
  const failure = !own && !colour ? 'No model supplied a feature.' : own + colour === neutral ? 'Every model read was neutral.' : null;
  return { name: 'EASE coverage', pass: failure === null, detail: failure ? line + ' FAIL: ' + failure : line };
}

/** Journey reports have no holdout gate. Finish writing all arms before the CLI exits. */
export function reportEaseCoverage(label: string, counts: EaseCoverage): string {
  const check = easeCoverageCheck(label, counts);
  if (!check.pass) process.exitCode = 1;
  console.log(check.detail);
  return check.detail;
}

export function withEaseCoverage(gate: GateResult, ...checks: (ReturnType<typeof easeCoverageCheck> | undefined)[]): GateResult {
  const required = checks.filter((check) => check !== undefined);
  return { ...gate, pass: gate.pass && required.every((check) => check.pass), checks: [...gate.checks, ...required] };
}

/** Check raw counts again on resume. No fitted row can be released from an invalid run. */
export function rankerExportDecision(fit: EaseCoverage, grade: EaseCoverage, stale?: EaseCoverage) {
  const checks = [easeCoverageCheck('Fit', fit), easeCoverageCheck('Grade', grade)];
  if (stale) checks.push(easeCoverageCheck('Stale', stale));
  return { allowExport: checks.every((check) => check.pass), lines: checks.map((check) => check.detail) };
}

export function evalEaseContext(
  fitted: EvalEaseModel | null,
  visible: readonly number[],
  candidates: readonly number[],
  links: number | null,
  quantile: number | null,
  removed: readonly (readonly number[])[],
  coverage?: EaseCoverage,
): EaseContext {
  if (!fitted)
    return {
      input: (id) => {
        if (coverage) coverage.none++;
        return NO_EVAL_EASE.input(id);
      },
    };
  const scores = packedEaseScores(fitted.model, visible, fitted.colour ? null : links, removed);
  const neutral = quantile === null ? neutralEaseScore(scores) : quantileEaseScore(scores, candidates, quantile);
  return {
    input: (id) => {
      const score = scores.get(id);
      if (coverage) {
        coverage[fitted.colour ? 'colour' : 'own']++;
        if (score === undefined) coverage.neutral++;
      }
      const value = score ?? neutral;
      return fitted.colour ? { own: 0, colour: value } : { own: value, colour: 0 };
    },
  };
}
