import { readFileSync } from 'node:fs';
import { bootstrapMean, fitConditionalLogit, seededRandom, type RankGroup } from '@mtg/core/scoring';
import {
  HEALTH_CHECKS,
  type CheckKey,
  type CheckValues,
  type CommanderPairs,
  type HealthPair,
  type PairShare,
  type TestsPassed,
} from './deck-health';
import { seedFor } from './eval-holdout';
import { DAMAGE_KINDS, type DamageKind } from './eval-precons';

/**
 * The deck-health score (T132): one number from the checks that stayed (`HEALTH_CHECKS`), with fitted weights and none
 * set by hand. The fit is a conditional logit over pairs of decks, the first of which should read better: a player's
 * upgraded precon over its stock list, and an intact deck over its damaged copy, for each kind of damage, the two tests
 * weighing the same. Only the difference between a pair's two decks matters, so a commander's own strength cancels.
 *
 * The direction rule: a check whose fitted weight runs against the direction it named before any test is left out and
 * the score fitted again, the worst first, so a better reading on a check never lowers the score.
 *
 * The score only judges: Build never reads it. The fitted row lives in `MTG_DATA_DIR/eval-cache`, never in the repo or
 * a report.
 */

/** The row's shape: a reader refuses any other, so a row fitted on other checks or another rule is never read as this one. */
export const HEALTH_SCORE_VERSION = 1;
/** Pairs per commander and kind that go into a fit, drawn by seed: a much-played precon doesn't outweigh the rest (plan). */
export const FIT_PAIRS_PER_KIND = 20;
/**
 * How many times an upgrade pair counts in a fit: once for each kind of damage, so the two tests (favours upgrades,
 * catches damage) weigh the same. Counted once, the damaged copies, five kinds and easy to tell apart, decide the weights
 * and upgrades are read worse (by folds of the development half: 61% of upgrade pairs against 68%, damaged copies 99%
 * against 97%).
 */
export const UPGRADE_PAIR_COUNT = DAMAGE_KINDS.length;
/** Folds by commander for the development figures: five leaves four fifths of the commanders in every fit. */
export const SCORE_FOLDS = 5;
/** The score's bar: it picks the upgraded deck over stock at least this often (plan, owner 2026-12-17)… */
export const SCORE_UPGRADES_MIN_SHARE = 0.6;
/** …and the intact deck over a damaged copy at least this often, the kinds of damage counted equally. */
export const SCORE_DAMAGE_MIN_SHARE = 0.9;
/** A pair the score can't tell apart counts half, as in the checks' tests. */
const TIE_SHARE = 0.5;

const LOGIT_OPTIONS = {
  /** A light ridge on standardised weights: damaged copies separate almost cleanly, and without it those weights run off. */
  ridge: 1,
  /** Newton converges in a few steps on ten features; 30 only guards against a stalled fit. */
  maxIterations: 30,
  /** Stop once a step gains less than a billionth of the log-likelihood. */
  tolerance: 1e-9,
};

const STRIDE = HEALTH_CHECKS.length;
const FIT_SALT = 'health-fit';
const FOLD_SALT = 'health-fold';

/** The kinds of pair: upgraded over stock, and intact over damaged for each kind of damage. */
export const PAIR_KINDS = ['upgrades', ...DAMAGE_KINDS] as const;
export type PairKind = (typeof PAIR_KINDS)[number];

export const pairsOf = (commander: CommanderPairs, kind: PairKind): readonly HealthPair[] =>
  kind === 'upgrades' ? commander.upgrades : commander.damage[kind];

/** At most `cap` of `items`, drawn without replacement from `seed`. */
function drawn<T>(items: readonly T[], cap: number, seed: number): T[] {
  if (items.length <= cap) return [...items];
  const pool = [...items];
  const random = seededRandom(seed);
  for (let i = 0; i < cap; i++) {
    const j = i + Math.floor(random() * (pool.length - i));
    const held = pool[i] as T;
    pool[i] = pool[j] as T;
    pool[j] = held;
  }
  return pool.slice(0, cap);
}

/**
 * The fit's groups of two: each pair's favoured deck (row 0, the positive) and the other, every check a column in
 * `HEALTH_CHECKS` order. At most `cap` pairs per commander and kind, drawn by seed; an upgrade pair's group is counted
 * `UPGRADE_PAIR_COUNT` times.
 */
export function fitGroups(commanders: readonly CommanderPairs[], seed: number, cap = FIT_PAIRS_PER_KIND): RankGroup[] {
  const groups: RankGroup[] = [];
  for (const commander of commanders)
    for (const kind of PAIR_KINDS)
      for (const pair of drawn(pairsOf(commander, kind), cap, seedFor(seed, `${FIT_SALT}:${kind}`, commander.key))) {
        const features = new Float32Array(2 * STRIDE);
        HEALTH_CHECKS.forEach((check, j) => {
          features[j] = pair.favoured[check.key];
          features[STRIDE + j] = pair.other[check.key];
        });
        const group = { features, rows: 2, positives: [0] };
        for (let times = kind === 'upgrades' ? UPGRADE_PAIR_COUNT : 1; times > 0; times--) groups.push(group);
      }
  return groups;
}

/** A fitted score: the checks it reads, each with its weight on the standardised value. */
export interface HealthScoreFit {
  checks: CheckKey[];
  weights: number[];
  mean: number[];
  scale: number[];
  /** The checks the direction rule left out, in the order they went. */
  leftOut: CheckKey[];
}

/**
 * Fits the score on the groups, under the direction rule: while a weight runs against its check's stated direction, the
 * check with the largest such weight is left out and the rest fitted again.
 */
export function fitHealthScore(groups: readonly RankGroup[]): HealthScoreFit {
  let columns = HEALTH_CHECKS.map((_, j) => j);
  const leftOut: CheckKey[] = [];
  for (;;) {
    if (columns.length === 0) throw new Error("health score: no check's fitted weight runs its stated way.");
    const fit = fitConditionalLogit(groups, STRIDE, LOGIT_OPTIONS, columns);
    let worst = -1;
    let worstAgainst = 0;
    columns.forEach((column, j) => {
      const weight = fit.weights[j] ?? 0;
      const against = HEALTH_CHECKS[column]?.better === 'higher' ? -weight : weight;
      if (against > worstAgainst) {
        worst = column;
        worstAgainst = against;
      }
    });
    if (worst < 0)
      return {
        checks: columns.map((column) => (HEALTH_CHECKS[column] as (typeof HEALTH_CHECKS)[number]).key),
        weights: [...fit.weights],
        mean: [...fit.scaler.mean],
        scale: [...fit.scaler.scale],
        leftOut,
      };
    leftOut.push((HEALTH_CHECKS[worst] as (typeof HEALTH_CHECKS)[number]).key);
    columns = columns.filter((column) => column !== worst);
  }
}

/** A deck's score from its check values: higher is the better-working deck. Only differences between decks mean anything. */
export function scoreReader(fit: Pick<HealthScoreFit, 'checks' | 'weights' | 'mean' | 'scale'>): (values: CheckValues) => number {
  return (values) =>
    fit.checks.reduce((sum, key, j) => sum + ((fit.weights[j] ?? 0) * (values[key] - (fit.mean[j] ?? 0))) / (fit.scale[j] ?? 1), 0);
}

/** The row as it is kept in `eval-cache/health-score-<stamp>.json`. */
export interface HealthScoreRow extends HealthScoreFit {
  version: typeof HEALTH_SCORE_VERSION;
  /** What it was fitted on, in words. */
  fittedOn: string;
  /** The snapshot and seed of the fit: the final run has to use the same. */
  takenAt: string;
  seed: number;
  /** Set on a timing run (`--per-commander`): such a row never judges the final half. */
  perCommander: number | null;
  /** The tests each check passed on the development half, which it has to pass again on the final half. */
  developmentTests: TestsPassed[];
}

/**
 * Reads a row, refusing another version, a check this code doesn't know, a row of the wrong shape and one fitted before
 * the list of kept checks changed (it has no development tests for one of them).
 */
export function parseHealthScore(value: unknown): HealthScoreRow {
  const row = value as Partial<HealthScoreRow> | null;
  if (!row || row.version !== HEALTH_SCORE_VERSION)
    throw new Error(`health score: the row is version ${String(row?.version)}, this code reads version ${HEALTH_SCORE_VERSION}.`);
  const known = new Set<string>(HEALTH_CHECKS.map((check) => check.key));
  const { checks, weights, mean, scale } = row;
  if (!Array.isArray(checks) || !Array.isArray(weights) || !Array.isArray(mean) || !Array.isArray(scale))
    throw new Error('health score: the row has no checks, weights, mean or scale.');
  const unknown = checks.filter((key) => !known.has(key));
  if (unknown.length > 0) throw new Error(`health score: the row reads checks this code doesn't have: ${unknown.join(', ')}.`);
  if (checks.length === 0 || [weights, mean, scale].some((list) => list.length !== checks.length || !list.every(Number.isFinite)))
    throw new Error('health score: the row needs one finite weight, mean and scale per check.');
  const tests = row.developmentTests;
  if (typeof row.takenAt !== 'string' || typeof row.seed !== 'number' || !Array.isArray(tests))
    throw new Error('health score: the row lacks its snapshot, seed or development tests.');
  const untested = HEALTH_CHECKS.filter((check) => !tests.some((passed) => passed.key === check.key));
  if (untested.length > 0)
    throw new Error(`health score: the row has no development tests for ${untested.map((check) => check.key).join(', ')}.`);
  return row as HealthScoreRow;
}

export const loadHealthScore = (file: string): HealthScoreRow => parseHealthScore(JSON.parse(readFileSync(file, 'utf8')));

/** One commander's shares of pairs where the score picks the favoured deck, per kind; null for a kind with no pair. */
export interface CommanderShares {
  key: string;
  shares: Record<PairKind, number | null>;
}

export function commanderShares(commander: CommanderPairs, scoreOf: (values: CheckValues) => number): CommanderShares {
  const share = (pairs: readonly HealthPair[]) => {
    if (pairs.length === 0) return null;
    let picked = 0;
    for (const pair of pairs) {
      const favoured = scoreOf(pair.favoured);
      const other = scoreOf(pair.other);
      picked += favoured === other ? TIE_SHARE : favoured > other ? 1 : 0;
    }
    return picked / pairs.length;
  };
  return {
    key: commander.key,
    shares: Object.fromEntries(PAIR_KINDS.map((kind) => [kind, share(pairsOf(commander, kind))])) as CommanderShares['shares'],
  };
}

/** Each commander's fold, dealt in turn down a seeded order, so the folds' sizes differ by one at most. */
export function foldsOf(keys: readonly string[], seed: number, folds = SCORE_FOLDS): Map<string, number> {
  const order = [...keys].sort((a, b) => seedFor(seed, FOLD_SALT, a) - seedFor(seed, FOLD_SALT, b) || a.localeCompare(b));
  return new Map(order.map((key, i) => [key, i % folds]));
}

/**
 * Every commander's shares from a score that never saw it: per fold, the score is fitted (direction rule included) on
 * the other folds' commanders and judges this fold's pairs, all of them and not only those a fit would draw.
 */
export function foldedShares(
  commanders: readonly CommanderPairs[],
  seed: number,
  folds = SCORE_FOLDS,
): { shares: CommanderShares[]; fits: HealthScoreFit[] } {
  const foldOf = foldsOf(
    commanders.map((commander) => commander.key),
    seed,
    folds,
  );
  const shares = new Map<string, CommanderShares>();
  const fits: HealthScoreFit[] = [];
  for (let fold = 0; fold < folds; fold++) {
    const held = commanders.filter((commander) => foldOf.get(commander.key) === fold);
    if (held.length === 0) continue;
    const fit = fitHealthScore(
      fitGroups(
        commanders.filter((commander) => foldOf.get(commander.key) !== fold),
        seed,
      ),
    );
    fits.push(fit);
    const scoreOf = scoreReader(fit);
    for (const commander of held) shares.set(commander.key, commanderShares(commander, scoreOf));
  }
  return { shares: commanders.map((commander) => shares.get(commander.key) as CommanderShares), fits };
}

/** The score against its bar: shares as means over commanders with intervals. */
export interface ScoreResult {
  upgrades: PairShare;
  damage: Record<DamageKind, PairShare>;
  /** Intact over damaged with the kinds counted equally: per commander, the mean of its kinds' shares. */
  anyDamage: PairShare;
  passesUpgrades: boolean;
  passesDamage: boolean;
}

export function scoreResult(shares: readonly CommanderShares[], resamples: number, seed: number): ScoreResult {
  const over = (values: readonly (number | null)[]): PairShare => {
    const present = values.filter((value): value is number => value !== null);
    return { ...bootstrapMean(present, resamples, seed), commanders: present.length };
  };
  const upgrades = over(shares.map((commander) => commander.shares.upgrades));
  const anyDamage = over(
    shares.map((commander) => {
      const kinds = DAMAGE_KINDS.map((kind) => commander.shares[kind]).filter((value): value is number => value !== null);
      return kinds.length === 0 ? null : kinds.reduce((a, b) => a + b, 0) / kinds.length;
    }),
  );
  return {
    upgrades,
    damage: Object.fromEntries(DAMAGE_KINDS.map((kind) => [kind, over(shares.map((commander) => commander.shares[kind]))])) as Record<
      DamageKind,
      PairShare
    >,
    anyDamage,
    passesUpgrades: upgrades.commanders > 0 && upgrades.mean >= SCORE_UPGRADES_MIN_SHARE,
    passesDamage: anyDamage.commanders > 0 && anyDamage.mean >= SCORE_DAMAGE_MIN_SHARE,
  };
}
