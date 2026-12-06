import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import {
  commanderMixes,
  colourRate,
  fitPlans,
  foldIn,
  parsePlans,
  planTagCounts,
  sample,
  seededRandom,
  serializePlans,
  type PlanCache,
  type PlanDeck,
  type PlanModel,
  type PlanSplit,
} from '@mtg/core/scoring';
import { DATA_DIR } from '../lib/config';
import { seedFor, type EvalDeck } from './eval-holdout';

/**
 * Plans on the eval split (T122, Task 3): fit the plan model on `eval:ranker`'s base decks for every K, seed and
 * background setting, cache each fit, and grade each by held-out perplexity on the development half's graded decks:
 * fold in half of each deck's cards, predict the other half. The grid writes its report after every fit, so a run cut
 * short still leaves its results, and a rerun loads the caches it finds instead of refitting.
 *
 * Caches and reports hold aggregates only (plan loadings, colours' rates, commander mixes, tag counts); everything stays
 * under MTG_DATA_DIR.
 */

/** The K the plan compares (Task 3). */
export const PLAN_KS = [100, 200, 300, 400];
/** Seeds per K and background: 7 of 8 seeds recovered Task 2's planted plans, so three leave about a 0.2% chance that
 * every seed of a setting lands in a bad optimum. */
export const PLAN_SEEDS = 3;
/** Iterations per fit: on the real base the objective still falls slowly at 40, and 200 is the usual budget for KL
 * multiplicative updates; the report keeps each fit's last objectives so the choice can be checked. */
export const PLAN_ITERATIONS = 200;

/** Salt for the held-out halves: which of a graded deck's cards are folded in and which are predicted. */
const HALF_SALT = 'plan-half';
/** A predicted card's probability is mixed with this share of the card's overall play-rate distribution, the same in
 * every arm, so a card no kept plan loads still has a finite log; small enough not to drown the plans. */
const PERPLEXITY_FLOOR_SHARE = 0.01;
/** The last objectives the report shows per fit, to judge convergence. */
const OBJECTIVE_TAIL = 3;
/** A progress line every this many iterations: about every two minutes at K = 300 once pruning starts. */
const LOG_EVERY_ITERATIONS = 20;
const MS_PER_SECOND = 1000;
const BYTES_PER_GB = 2 ** 30;

export interface PlanArm {
  k: number;
  background: boolean;
  seed: number;
}

/** The grid in run order: every K for seed 1 with the background, then without, then the next seed. */
export function planArms(ks: readonly number[], seeds: number): PlanArm[] {
  const arms: PlanArm[] = [];
  for (let seed = 1; seed <= seeds; seed++) for (const background of [true, false]) for (const k of ks) arms.push({ k, background, seed });
  return arms;
}

/** A fit's cache file: keyed by the split and the fit's settings, so a run with other split parameters refits. */
export function planCachePath(dir: string, split: PlanSplit, arm: PlanArm): string {
  return path.join(
    dir,
    `plans-${split.snapshot}-${split.heldAfter}-e${split.seed}-k${arm.k}-${arm.background ? 'bg' : 'flat'}-s${arm.seed}.bin`,
  );
}

/** A graded deck's cards split in two by seed: the first half is folded in, the second (half, rounded down) predicted. */
export function deckHalves(deck: { id: string; cards: readonly number[] }, seed: number): [number[], number[]] {
  const cards = [...new Set(deck.cards)].sort((a, b) => a - b);
  const hidden = new Set(sample(cards, Math.floor(cards.length / 2), seededRandom(seedFor(seed, HALF_SALT, deck.id))));
  return [cards.filter((c) => !hidden.has(c)), [...hidden]];
}

export interface Perplexity {
  perplexity: number;
  /** Predicted cards that counted (in the fitted vocabulary). */
  cards: number;
  decks: number;
  /** Decks whose shown half had no card any plan keeps. */
  emptyFoldIns: number;
}

/**
 * Held-out perplexity: for each graded deck, fold in one half and score the other half's cards under
 * p(c) = (1 − f) · B_gc · Σ_k θ_k H_kc / Σ_k θ_k · norm_gk + f · q(c), q the overall play-rate distribution.
 */
export function heldOutPerplexity(
  model: PlanModel,
  decks: readonly { id: string; identity: number; cards: readonly number[] }[],
  overall: ReadonlyMap<number, number>,
  seed: number,
): Perplexity {
  const { k } = model;
  let logSum = 0;
  let cards = 0;
  let counted = 0;
  let emptyFoldIns = 0;
  for (const deck of decks) {
    const known = deck.cards.filter((c) => model.column.has(c));
    const [shown, hidden] = deckHalves({ id: deck.id, cards: known }, seed);
    if (hidden.length === 0) continue;
    counted++;
    const theta = foldIn(model, shown, deck.identity);
    const g = model.identityRow.get(deck.identity);
    let norm = 0;
    if (g !== undefined) for (let p = 0; p < k; p++) norm += theta[p]! * model.planNorms[g * k + p]!;
    if (norm === 0) emptyFoldIns++;
    for (const c of hidden) {
      let lift = 0;
      const entry = model.byCard.get(c);
      if (entry && norm > 0) for (let i = 0; i < entry.plans.length; i++) lift += theta[entry.plans[i]!]! * entry.loadings[i]!;
      const planP = norm > 0 ? (colourRate(model, deck.identity, c) * lift) / norm : 0;
      logSum += Math.log((1 - PERPLEXITY_FLOOR_SHARE) * planP + PERPLEXITY_FLOOR_SHARE * (overall.get(c) ?? 0));
      cards++;
    }
  }
  return { perplexity: cards === 0 ? Number.NaN : Math.exp(-logSum / cards), cards, decks: counted, emptyFoldIns };
}

/** Each card's share of all plays in the decks: the floor distribution of `heldOutPerplexity`. */
export function playDistribution(decks: readonly PlanDeck[]): Map<number, number> {
  const counts = new Map<number, number>();
  let total = 0;
  for (const d of decks) {
    for (const c of new Set(d.cards)) {
      counts.set(c, (counts.get(c) ?? 0) + 1);
      total++;
    }
  }
  return new Map([...counts].map(([c, n]) => [c, n / total]));
}

const memoryLine = () => {
  const m = process.memoryUsage();
  return `heap ${(m.heapUsed / BYTES_PER_GB).toFixed(2)} GB, buffers ${(m.arrayBuffers / BYTES_PER_GB).toFixed(2)} GB, rss ${(m.rss / BYTES_PER_GB).toFixed(2)} GB`;
};

/** Frees what a finished fit left, when the process runs with --expose-gc, so the memory lines show what's retained. */
const collect = () => (globalThis as { gc?: () => void }).gc?.();

interface ArmResult extends PlanArm {
  seconds: number | null;
  objectives: number[];
  activePlans: number | null;
  keptMass: number;
  result: Perplexity;
  memory: string;
}

/** Fits or loads every arm, grades it, and rewrites the report after each one. Returns the report's path. */
export function runPlanGrid({
  base,
  graded,
  nonland,
  cardIdentity,
  cardTags,
  rateSmoothing,
  split,
  ks = PLAN_KS,
  seeds = PLAN_SEEDS,
  iterations = PLAN_ITERATIONS,
  describe,
}: {
  base: readonly EvalDeck[];
  graded: readonly EvalDeck[];
  nonland: ReadonlySet<number>;
  cardIdentity: (id: number) => number;
  cardTags: ReadonlyMap<number, readonly number[]>;
  rateSmoothing: number;
  split: PlanSplit;
  ks?: readonly number[];
  seeds?: number;
  iterations?: number;
  describe: string;
}): string {
  const cacheDir = path.join(DATA_DIR, 'eval-cache');
  const reportDir = path.join(DATA_DIR, 'reports');
  mkdirSync(cacheDir, { recursive: true });
  mkdirSync(reportDir, { recursive: true });
  const file = path.join(reportDir, `plans-grid-${new Date().toISOString().replace(/[:.]/g, '-')}.md`);

  const toPlanDeck = (d: EvalDeck): PlanDeck => ({ key: d.key, identity: d.identity, cards: d.cardIds.filter((c) => nonland.has(c)) });
  const baseDecks = base.map(toPlanDeck);
  const gradedDecks = graded.map((d) => ({ id: d.id, ...toPlanDeck(d) }));
  const overall = playDistribution(baseDecks);
  const results: ArmResult[] = [];
  const started = Date.now();
  collect();
  console.log(`eval:ranker --plans: ${baseDecks.length} base decks, ${gradedDecks.length} graded; ${memoryLine()}`);

  for (const arm of planArms(ks, seeds)) {
    const cachePath = planCachePath(cacheDir, split, arm);
    let cache: PlanCache;
    let seconds: number | null = null;
    let activePlans: number | null = null;
    if (existsSync(cachePath)) {
      cache = parsePlans(readFileSync(cachePath), split);
      if (cache.info.iterations !== iterations)
        throw new Error(`${cachePath} was fitted with ${cache.info.iterations} iterations; this run asks ${iterations}. Move it aside.`);
    } else {
      const fitStarted = Date.now();
      let last = fitStarted;
      const fit = fitPlans({
        decks: baseDecks,
        background: arm.background,
        k: arm.k,
        iterations,
        seed: arm.seed,
        rateSmoothing,
        cardIdentity,
        onIteration: (p) => {
          activePlans = p.meanActivePlans;
          const now = Date.now();
          if ((p.iteration + 1) % LOG_EVERY_ITERATIONS === 0 || p.iteration === 0) {
            console.log(
              `  k ${arm.k} ${arm.background ? 'bg' : 'flat'} s${arm.seed} iter ${p.iteration + 1}: ${((now - last) / MS_PER_SECOND).toFixed(1)} s, ` +
                `active ${p.meanActivePlans.toFixed(1)}, objective ${p.objective.toFixed(4)}; ${memoryLine()}`,
            );
          }
          last = now;
        },
      });
      seconds = (Date.now() - fitStarted) / MS_PER_SECOND;
      cache = {
        split,
        info: fit.info,
        model: fit.model,
        commanders: commanderMixes(baseDecks, fit.mixtures),
        tagCounts: planTagCounts(baseDecks, fit.mixtures, (id) => cardTags.get(id)),
      };
      writeFileSync(cachePath, serializePlans(cache));
      // The fit's per-deck mixtures go out of scope here; only the cache's aggregates stay.
    }
    const result = heldOutPerplexity(cache.model, gradedDecks, overall, split.seed);
    collect();
    const memory = memoryLine();
    results.push({
      ...arm,
      seconds,
      objectives: cache.info.objective.slice(-OBJECTIVE_TAIL),
      activePlans,
      keptMass: cache.info.keptMass,
      result,
      memory,
    });
    console.log(
      `eval:ranker --plans: k ${arm.k} ${arm.background ? 'background' : 'flat'} seed ${arm.seed}: perplexity ${result.perplexity.toFixed(1)}` +
        `${seconds === null ? ' (cached)' : ` in ${seconds.toFixed(0)} s`}; after: ${memory}`,
    );
    writeFileSync(file, gridReport(results, describe, (Date.now() - started) / MS_PER_SECOND, iterations));
  }
  return file;
}

function gridReport(results: readonly ArmResult[], describe: string, seconds: number, iterations: number): string {
  const lines = [
    '# Plans: K, background and seed by held-out perplexity (T122, Task 3)',
    '',
    describe,
    '',
    `Each fit: ${iterations} iterations on the base decks. Graded: the development half's held-out player decks; half of each ` +
      `deck's fitted cards (by seed) folded in, the other half predicted. Perplexity = exp(−mean log p) over predicted cards, ` +
      `p mixed with ${PERPLEXITY_FLOOR_SHARE * 100}% of the overall play-rate distribution so every card scores. Lower is better.`,
    '',
    `Elapsed ${(seconds / 60).toFixed(0)} min over ${results.length} arms.`,
    '',
    '| K | background | seed | perplexity | predicted cards | empty fold-ins | fit (s) | active plans (end) | last objectives | kept mass | memory after |',
    '|---|---|---|---|---|---|---|---|---|---|---|',
    ...results.map(
      (r) =>
        `| ${r.k} | ${r.background ? 'on' : 'off'} | ${r.seed} | ${r.result.perplexity.toFixed(1)} | ${r.result.cards} | ${r.result.emptyFoldIns} | ` +
        `${r.seconds === null ? 'cached' : r.seconds.toFixed(0)} | ${r.activePlans === null ? '' : r.activePlans.toFixed(1)} | ` +
        `${r.objectives.map((o) => o.toFixed(4)).join(', ')} | ${r.keptMass.toFixed(3)} | ${r.memory} |`,
    ),
    '',
    '## Best seed per setting',
    '',
    '| K | background | best seed | perplexity | seeds run |',
    '|---|---|---|---|---|',
  ];
  const settings = new Map<string, ArmResult[]>();
  for (const r of results) {
    const key = `${r.k}:${r.background}`;
    settings.set(key, [...(settings.get(key) ?? []), r]);
  }
  for (const group of settings.values()) {
    const best = group.reduce((a, b) => (b.result.perplexity < a.result.perplexity ? b : a));
    lines.push(`| ${best.k} | ${best.background ? 'on' : 'off'} | ${best.seed} | ${best.result.perplexity.toFixed(1)} | ${group.length} |`);
  }
  return lines.join('\n') + '\n';
}
