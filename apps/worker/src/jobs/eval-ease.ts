import {
  neighbourIndex,
  neutralEaseScore,
  packedEaseScores,
  quantileEaseScore,
  type EaseContext,
  type EaseModel,
  type EaseOptions,
  type NeighbourIndex,
} from '@mtg/core/scoring';
import type { EasePool } from '../lib/ease-pool';
import type { EvalDeck } from './eval-holdout';

export const NO_EVAL_EASE: EaseContext = { input: () => ({ own: 0, colour: 0 }) };

export interface EvalEaseModel {
  model: EaseModel;
  colour: boolean;
  copies: NeighbourIndex;
}

/** Train own and exact-identity fallback models on the same deck lists used to find near copies. */
export function evalEaseModels(
  pool: Pick<EasePool, 'fit'>,
  byCommander: ReadonlyMap<string, readonly EvalDeck[]>,
  options: EaseOptions & { minDecks: number },
  keep?: (id: number) => boolean,
): (key: string, identity: number) => Promise<EvalEaseModel | null> {
  const byIdentity = new Map<number, EvalDeck[]>();
  for (const decks of byCommander.values()) {
    for (const deck of decks) {
      const group = byIdentity.get(deck.identity);
      if (group) group.push(deck);
      else byIdentity.set(deck.identity, [deck]);
    }
  }
  const colourModels = new Map<number, Promise<EvalEaseModel | null>>();
  const fit = async (decks: readonly EvalDeck[], colour: boolean): Promise<EvalEaseModel | null> => {
    const cards = decks.map((deck) => (keep ? deck.cardIds.filter(keep) : deck.cardIds));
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

/** Identify near copies on the original lists, then trim what was unseen by a stale model before downdating. */
export function nearCopies(index: NeighbourIndex, cards: readonly number[], jaccard: number): number[][] {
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
    const list = index.decks[deck] ?? [];
    const both = list.reduce((count, card) => count + Number(set.has(card)), 0);
    if (both / (set.size + list.length - both) >= jaccard) copies.push([...list]);
  }
  return copies;
}

/** Count actual candidate feature reads, excluding the EASE-only journey control. Neutral is a subset of own/colour. */
export const newEaseCoverage = () => ({ own: 0, colour: 0, none: 0, neutral: 0 });
export type EaseCoverage = ReturnType<typeof newEaseCoverage>;

export function reportEaseCoverage(label: string, counts: EaseCoverage): string {
  const { own, colour, none, neutral } = counts;
  const line = label + ' EASE candidate reads: own ' + own + ', colour ' + colour + ', none ' + none + ', neutral ' + neutral + '.';
  const failure = !own && !colour ? 'No model supplied a feature.' : own + colour === neutral ? 'Every model read was neutral.' : null;
  if (failure) {
    // Let all arms finish and their reports flush before the CLI exits unsuccessfully.
    process.exitCode = 1;
    const failed = line + ' FAIL: ' + failure;
    console.log(failed);
    return failed;
  }
  console.log(line);
  return line;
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
