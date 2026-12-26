import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { askedBandOf, POWER_GROUPS } from '@mtg/core/commander';
import type { Bracket, ScoreBreakdown, ScoreComponent } from '@mtg/core/contract';
import {
  ADD_POOL_SIZE,
  bootstrapMean,
  curveBucket,
  landTargets,
  pairGateRate,
  roleTargetsFor,
  sample,
  seededRandom,
  type CardPlayRates,
  type EvalConfig,
  type GradeInputsOf,
  type Interval,
  type LearnedRanker,
  type ScoringConfig,
} from '@mtg/core/scoring';
import type { BracketData } from '../lib/bracket-data';
import { DATA_DIR } from '../lib/config';
import { NO_PROGRESS, type Progress } from '../lib/eval-progress';
import { powerCalibration, siteBuilds, type TargetSets } from './eval-bracket-builds';
import { completeComboList } from './build-checklist';
import { checklistGrader } from './eval-build-checklist';
import { chooseCommanders, type CollectionsFile } from './eval-collections';
import { testDeckOf } from './eval-precons';
import {
  aggregate,
  anchoredBrackets,
  buildFor,
  buildTraining,
  collectionPool,
  estimateDeck,
  gradeBuild,
  groupBy,
  isPlayerDeck,
  landEntryOf,
  mean,
  pct,
  roleCounts,
  seedFor,
  setModel,
  startClock,
  timings,
  trainingPairs,
  type BuildOptions,
  type Built,
  type Data,
  type EvalDeck,
  type SetModel,
  type Settings,
  type Training,
} from './eval-holdout';
import { instantAnswersReader, shareCell, type PairShare } from './deck-health';
import type { HealthScoreRow, ScoreResult } from './health-score';
import {
  answerOf,
  brokenRules,
  buildReader,
  builtDeck,
  healthReport,
  inFixedOrder,
  REREAD_EVERY_ROWS,
  type Answer,
  type BuildHealth,
  type HealthArm,
  type HealthMode,
  type HealthRow,
  type ModeResult,
  type Reading,
} from './rebuild-health';

/**
 * The rebuild test (`cli eval:ranker --rebuild`, T122, T127): which scorer builds the better deck, in each of Build's two
 * modes?
 *
 * Held-out player decks (eval:ranker's split, development or final half) are rebuilt for their commander twice:
 *
 * - **From a collection** (the binder pass): the collection is the deck's own cards plus a binder, the nonland cards of a
 *   few base decks of the same colours under other commanders and the colours' most-played nonland cards. A binder of
 *   staples alone would make the test trivial (the deck's own cards would be the least popular ones owned), so it
 *   carries other decks' distinctive cards too, and a contrarian control (the same pool, lowest commander rate first)
 *   must score below v2, or the test is invalid.
 * - **From all cards** (the all-card pass): every card available, the app's every-card pool.
 *
 * Each pass builds under the three arms frozen for the final half (`LEVER_ARMS`): v2 (the learned row), v2 with the pair
 * gate, and the hand-weighted blend with the pair gate. The arms run through `buildDeck`'s own scorer choice and gate
 * (`app_config.scoring.build`), as the app will once the switch is set. The grade is how much of the deck comes back, above
 * all its distinctive cards (those its commander's decks rarely play), and how far the deck's shape strays. With
 * `--collections`, the same arms also build from real collections for commanders each one supports, where there is no
 * answer key, only counts: the pairing-only cards the gate exists to stop.
 *
 * The verdict rule (T127, frozen before the final half) picks per mode from these numbers: `verdictFor`.
 *
 * With `--pair-gate` (T145) the arms are the pair gate's instead (`PAIR_GATE_ARMS`): the gate over every bracket (its
 * "live" arm) against the band gate at each of `PAIR_GATE_CANDIDATES`, all with the fallback scorer per mode, and
 * `pickGate` chooses the threshold. The site builds with the band gate and the card grade, so no arm there is today's Build.
 *
 * With `--live` (T132) the arms are Build's two scorers, each for both modes (`LIVE_ARMS`), and every build is made as
 * the site makes one (`siteBuilds`, shared with the bracket check): the live pair gate, Deck stats' targets for the
 * asked bracket's group and the power limit. No verdict: the tables are the guard beside the deck-health checks. With
 * `--health` too, every build and each graded deck are read by those checks and the fitted score (`rebuild-health.ts`),
 * and the report opens with which scorer's builds work better.
 *
 * With `--no-pairs` as well, the arms are live Build (the card grade's row in both modes) and the same build with no pair
 * signal in its scores (`noPairsArms`): the report opens with which works better, then the cards pairing puts in
 * (`pairSwap`).
 *
 * Every rate, pair and donor deck comes from the base alone; the graded deck never feeds its own statistics. Reads only;
 * the report holds aggregates, never a decklist or a collection.
 */

/** Fewest base decks for a graded deck's commander: a crowd large enough that a deck can deviate from it. */
export const REBUILD_MIN_COMMANDER_DECKS = 50;
/** Graded decks: about 500 in the minority quartile, enough for a few-point interval over commanders. */
export const REBUILD_DECKS = 2000;
/** A deck's card its commander's base decks play less often than this is distinctive: the deck's own choice. */
export const DISTINCTIVE_RATE_MAX = 0.2;
/** Base decks whose nonland cards join the binder: a few other plans' worth, about 350 cards. */
export const BINDER_DONOR_DECKS = 6;
/** The colours' most-played nonland cards in the binder: more staples than any deck has room for. */
export const BINDER_STAPLES = 150;
/** Minority decks: the least typical quarter of graded decks. */
const MINORITY_SHARE = 0.25;
/** Graded-deck sample and donor draws come from the seed, so every run sees the same. */
const SAMPLE_SALT = 'rebuild-sample';
/**
 * A sample that leaves out the decks earlier runs of the half read (`--leave-out`, T131 Task 8) draws with its own salt,
 * so it is a fresh draw and not the remainder of the old one.
 */
const FRESH_SAMPLE_SALT = 'rebuild-sample-fresh';
const DONOR_SALT = 'rebuild-donor';
/** Decks between progress lines. */
const PROGRESS_EVERY_DECKS = 100;

/** A card the commander's decks play at this smoothed rate or more is played (owner, 2026-12-06: 0.5%). */
export const PAIR_PLAYED_MIN = 0.005;
/** A card the commander's decks play at this smoothed rate or more is well played: losing it from the base arm's build costs the deck. */
export const WELL_PLAYED_MIN = 0.08;
/**
 * Recovery and distinctive recovery don't fall when their interval's lower bound against the base arm (v2, or live under `--pair-gate`) is at most
 * this far under 0:
 * half a point (the verdict rule, owner 2026-12-07).
 */
export const RECOVERY_FLOOR = 0.005;
/** A land, basic, role or curve error no worse than the base arm's by more than this (cards) keeps the deck's shape (the verdict and pick rules). */
export const SHAPE_TOLERANCE = 0.2;
/** Commanders a real collection is built for: a few plans' worth without one collection outweighing the rest. */
export const COLLECTION_COMMANDERS = 5;
/** A collection supports a commander when its add pool holds this many owned nonland cards: most of a deck's 63 spells. */
export const COLLECTION_MIN_OWNED = 60;
/** The bracket a collection build asks for: no deck says one, and 3 is the bracket most decks sit at. */
const COLLECTION_BRACKET: Bracket = 3;
/**
 * The band gate's thresholds (T145): from one deck in 200 of the commander's decks at the bracket (today's all-bracket
 * gate) up to a few decks in a 100-deck commander's.
 */
export const PAIR_GATE_CANDIDATES: readonly number[] = [0.005, 0.01, 0.02];
/** Hosted's pair gate threshold (`scoring.build.pairGatePlayedMin`, read 2026-12-17): T145's pick among the candidates. */
export const LIVE_PAIR_GATE_MIN = 0.01;
/** The day hosted's Build settings were read for the live arms: the report says how old its picture of the site is. */
const LIVE_SETTINGS_READ = '2026-12-17';
/** Rarely played at the bracket: by under one in a hundred of the commander's decks at or above the bracket asked (T145). */
export const CARRIED_PLAYED_MAX = 0.01;

/** The play-rate bands the pairing count shows: under one deck in a hundred hardly any run the card, over one in twenty it is an ordinary pick. */
export const SWAP_RARE_MAX = 0.01;
export const SWAP_ORDINARY_MIN = 0.05;

// ---------------------------------------------------------------------------------------------------------------------
// The pieces (pure, tested)

/** A card's base rate under the commander: its shrunk commander rate, or the colours' rate where there is none. */
export const commanderRateOf = (rates: CardPlayRates) => rates.commanderRate?.inclusion ?? rates.baseline;

/** How typical a deck is: the mean base commander rate of its nonland cards. */
export const typicality = (nonland: readonly number[], rate: (id: number) => number) =>
  nonland.length === 0 ? 0 : mean(nonland.map(rate));

/** A deck's distinctive cards: its nonland cards its commander's base decks rarely play. */
export const distinctiveCards = (nonland: readonly number[], rate: (id: number) => number) =>
  nonland.filter((id) => rate(id) < DISTINCTIVE_RATE_MAX);

/** The least typical quarter of decks, ties by id. */
export function minorityDecks(decks: readonly { id: string; typicality: number }[]): Set<string> {
  const count = Math.ceil(decks.length * MINORITY_SHARE);
  return new Set(
    [...decks]
      .sort((a, b) => a.typicality - b.typicality || a.id.localeCompare(b.id))
      .slice(0, count)
      .map((d) => d.id),
  );
}

/** Base player decks by colour identity: the decks binders draw from. */
export function donorIndex(base: readonly EvalDeck[]): Map<number, EvalDeck[]> {
  const index = new Map<number, EvalDeck[]>();
  for (const d of base) {
    if (!isPlayerDeck(d)) continue;
    const list = index.get(d.identity);
    if (list) list.push(d);
    else index.set(d.identity, [d]);
  }
  return index;
}

/** Up to `count` donor decks for a graded deck: same colours, no commander in common, never the deck itself. */
export function drawDonors(deck: EvalDeck, index: ReadonlyMap<number, readonly EvalDeck[]>, count: number, seed: number): EvalDeck[] {
  const commanders = new Set(deck.commanderIds);
  const eligible = (index.get(deck.identity) ?? []).filter((d) => d.id !== deck.id && !d.commanderIds.some((id) => commanders.has(id)));
  return sample(eligible, count, seededRandom(seedFor(seed, DONOR_SALT, deck.id)));
}

export interface Binder {
  /** The deck's own cards, the donors' nonland cards and the staples: what the player owns, one copy each. */
  collection: Set<number>;
  donorCards: Set<number>;
  stapleCards: Set<number>;
}

export function binderFor(
  deck: EvalDeck,
  donors: readonly EvalDeck[],
  staples: readonly number[],
  isNonland: (id: number) => boolean,
): Binder {
  const donorCards = new Set(donors.flatMap((d) => d.cardIds.filter(isNonland)));
  const stapleCards = new Set(staples);
  return { collection: new Set([...deck.cardIds, ...donorCards, ...stapleCards]), donorCards, stapleCards };
}

/** The contrarian control's picks: the pool's nonland cards, lowest commander rate first, ties by id. */
export function contrarianPick(
  poolIds: readonly number[],
  rate: (id: number) => number,
  isNonland: (id: number) => boolean,
  count: number,
): number[] {
  return poolIds
    .filter(isNonland)
    .map((id) => ({ id, r: rate(id) }))
    .sort((a, b) => a.r - b.r || a.id - b.id)
    .slice(0, count)
    .map((x) => x.id);
}

/**
 * Saturation by functional tag (roles left out): the build's largest count of nonland cards sharing one tag, the deck's
 * count of that tag, and the largest overshoot of any one tag over the deck's count (0 when none goes over).
 */
export function tagConcentration(
  built: readonly number[],
  deck: readonly number[],
  tagsOf: (id: number) => readonly number[],
): { largest: number; deckAtLargest: number; excess: number } {
  const count = (ids: readonly number[]) => {
    const counts = new Map<number, number>();
    for (const id of ids) for (const t of tagsOf(id)) counts.set(t, (counts.get(t) ?? 0) + 1);
    return counts;
  };
  const b = count(built);
  const d = count(deck);
  let top: number | null = null;
  let excess = 0;
  for (const [t, n] of b) {
    if (top === null || n > (b.get(top) ?? 0) || (n === b.get(top) && t < top)) top = t;
    excess = Math.max(excess, n - (d.get(t) ?? 0));
  }
  return { largest: top === null ? 0 : (b.get(top) ?? 0), deckAtLargest: top === null ? 0 : (d.get(top) ?? 0), excess };
}

/** Cards out of place on the curve: half the summed difference per mana value bucket between two nonland lists. */
export function curveError(built: readonly number[], deck: readonly number[], manaValue: (id: number) => number): number {
  const diff = new Map<string, number>();
  for (const id of built) diff.set(curveBucket(manaValue(id)), (diff.get(curveBucket(manaValue(id))) ?? 0) + 1);
  for (const id of deck) diff.set(curveBucket(manaValue(id)), (diff.get(curveBucket(manaValue(id))) ?? 0) - 1);
  return [...diff.values()].reduce((sum, n) => sum + Math.abs(n), 0) / 2;
}

/** A card's smoothed rate under the commander's decks, 0 without any: what the pair gate and diagnostics read. */
export const playedRateOf = (rates: CardPlayRates) => rates.commanderRate?.inclusion ?? 0;

/** One of Build's two scorers. */
export type Scorer = 'learned' | 'blend';
/** Build's scorer per mode (`build.scorer`). */
export interface BuildScorers {
  collection: Scorer;
  allCards: Scorer;
}
/**
 * What the site's Build falls back to per mode (`build.scorer`, T127) for a request without the card grade's inputs. With
 * them both modes score with the grade's row (`build.grade`, T131), so these are not live Build.
 */
export const FALLBACK_SCORERS: BuildScorers = { collection: 'blend', allCards: 'learned' };

/**
 * An arm's pair gate: none; Build's own over every bracket at `PAIR_PLAYED_MIN` with the commander's own pairs ungated
 * (`played`, T127); or the band gate at `bandMin` (T145): played rates from the asked bracket's band and
 * every band above it, own pairs gated the same way.
 */
export type PairGate = 'none' | 'played' | { bandMin: number };

type GateKeys = Pick<ScoringConfig['build'], 'pairGatePlayedMin' | 'pairGateBands' | 'pairGateOwnPairs'>;

/** The `scoring.build` keys a pair gate sets: all three, explicitly, so none can come from the snapshot. */
export function pairGateKeys(gate: PairGate): GateKeys {
  if (gate === 'none') return { pairGateBands: 'all', pairGateOwnPairs: false };
  if (gate === 'played') return { pairGatePlayedMin: PAIR_PLAYED_MIN, pairGateBands: 'all', pairGateOwnPairs: false };
  return { pairGatePlayedMin: gate.bandMin, pairGateBands: 'askedOrHigher', pairGateOwnPairs: true };
}

/**
 * An arm's scoring: the row it builds with, its scorer for each of Build's modes and its pair gate, so the arm runs
 * through `buildDeck`'s own choice as the app does once `app_config.scoring.build` says so.
 */
export function armScoring(scoring: ScoringConfig, scorer: Scorer | BuildScorers, gate: PairGate): ScoringConfig {
  // A snapshot taken after go-live carries the live gate: every arm replaces all three keys, or the live ones leak in.
  const { pairGatePlayedMin: _min, pairGateBands: _bands, pairGateOwnPairs: _own, ...build } = scoring.build;
  return {
    ...scoring,
    build: {
      ...build,
      scorer: typeof scorer === 'string' ? { collection: scorer, allCards: scorer } : scorer,
      ...pairGateKeys(gate),
    },
  };
}

/** The part of a score one component carries: its value at its effective weight. */
const partOf = (score: ScoreBreakdown, component: ScoreComponent) => (score.components[component] ?? 0) * score.effectiveWeights[component];

/**
 * A pairing-only card: rarely played under the commander (under `PAIR_PLAYED_MIN`) and in the build more for its pairs
 * than its play rate (the pair part of its score above the play-rate part).
 */
export const isPairingOnly = (score: ScoreBreakdown, played: number) =>
  played < PAIR_PLAYED_MIN && partOf(score, 'deck') > partOf(score, 'corpus');

/** Cards the base arm's build holds at `WELL_PLAYED_MIN` commander rate or more that another build drops. */
export function wellPlayedLost(base: Iterable<number>, built: ReadonlySet<number>, played: (id: number) => number): number {
  let lost = 0;
  for (const id of base) if (played(id) >= WELL_PLAYED_MIN && !built.has(id)) lost++;
  return lost;
}

/** A build's cards at `WELL_PLAYED_MIN` commander rate or more. */
export const wellPlayedCount = (built: Iterable<number>, played: (id: number) => number) => {
  let n = 0;
  for (const id of built) if (played(id) >= WELL_PLAYED_MIN) n++;
  return n;
};

/**
 * Pairing-carried cards (T145): a build's nonland cards that the same build without pairs doesn't hold, and that the
 * commander's decks at or above the bracket asked play under `CARRIED_PLAYED_MAX`. The pair term decided their pick,
 * whatever its share of their score: a counterfactual, where `isPairingOnly` compares parts of one score.
 */
export function pairingCarried(
  nonland: Iterable<number>,
  withoutPairs: ReadonlySet<number>,
  playedAtOrAbove: (id: number) => number,
): number {
  let n = 0;
  for (const id of nonland) if (!withoutPairs.has(id) && playedAtOrAbove(id) < CARRIED_PLAYED_MAX) n++;
  return n;
}

/**
 * A scoring whose Build scores read no pairs: with no finite half value every card's affinity is 0, which is what a card
 * without pairs reads, so no other score moves. Build still gets the pairs themselves, since its combos and win route
 * ask which cards the commander's decks run together; a build given none (`pairs: false`) places no such combo.
 */
export const withoutPairSignal = (scoring: ScoringConfig): ScoringConfig => ({
  ...scoring,
  affinity: { ...scoring.affinity, halfValue: Number.POSITIVE_INFINITY },
});

/** What the pairing count reads of a card. */
export interface SwapFacts {
  /** Its smoothed rate under the commander. */
  played: (id: number) => number;
  manaValue: (id: number) => number;
  /** Whether it does one of the jobs Build has a target for. */
  hasRole: (id: number) => boolean;
  /** How many of these cards answer something at instant speed. */
  instantAnswers: (ids: readonly number[]) => number;
}

/** One side of the difference between two builds, summed over its cards. */
export interface SwapSide {
  cards: number;
  played: number;
  /** Cards under `SWAP_RARE_MAX`, over `SWAP_ORDINARY_MIN`, and those between, both ends included. */
  rare: number;
  some: number;
  ordinary: number;
  manaValue: number;
  withRole: number;
  instantAnswers: number;
}

export interface PairSwap {
  /** In the live build only, and in the no-pairs build only. */
  live: SwapSide;
  noPairs: SwapSide;
}

/** The nonland cards one build holds and the other doesn't, at any play rate, each side summed. */
export function pairSwap(live: ReadonlySet<number>, noPairs: ReadonlySet<number>, facts: SwapFacts): PairSwap {
  const side = (ids: readonly number[]): SwapSide => {
    const rates = ids.map(facts.played);
    const rare = rates.filter((r) => r < SWAP_RARE_MAX).length;
    const ordinary = rates.filter((r) => r > SWAP_ORDINARY_MIN).length;
    return {
      cards: ids.length,
      played: rates.reduce((a, b) => a + b, 0),
      rare,
      some: ids.length - rare - ordinary,
      ordinary,
      manaValue: ids.reduce((sum, id) => sum + facts.manaValue(id), 0),
      withRole: ids.filter(facts.hasRole).length,
      instantAnswers: facts.instantAnswers(ids),
    };
  };
  return { live: side([...live].filter((id) => !noPairs.has(id))), noPairs: side([...noPairs].filter((id) => !live.has(id))) };
}

// ---------------------------------------------------------------------------------------------------------------------
// The verdict rule (pure, tested; frozen before the final half, T127)

/** An interval rises when its lower bound is above 0, and falls when its upper bound is below 0. */
const rises = (i: Interval) => i.low > 0;
const falls = (i: Interval) => i.high < 0;
/** Doesn't fall: the lower bound at most `RECOVERY_FLOOR` under 0. */
const holds = (i: Interval) => i.low >= -RECOVERY_FLOOR;

/** Each shape error's mean minus the base arm's, in cards. */
export interface ShapeDiff {
  land: number;
  basic: number;
  role: number;
  curve: number;
}

/** One arm's evidence against the base arm (v2) in one mode. */
export interface ArmEvidence {
  recoveryVsBase: Interval;
  distinctiveVsBase: Interval;
  shapeVsBase: ShapeDiff;
  /** Pairing-only cards per build against v2; null outside the collection mode. */
  pairingOnlyVsBase: Interval | null;
}

export type BuildPick = 'blend+gate' | 'v2+gate' | 'v2';

/** A verdict and the reasons each arm passed or failed, in plain words. */
export interface Verdict {
  pick: BuildPick;
  reasons: string[];
}

/**
 * The rule, per mode, against v2. Blend + gate switches in when recovery rises, distinctive recovery doesn't fall, the
 * land, basic, role and curve errors are each no worse than v2's by more than `SHAPE_TOLERANCE`, and on collections
 * pairing-only cards don't rise. Otherwise v2 + gate switches in when recovery doesn't fall and, on collections,
 * pairing-only cards fall. Otherwise the mode stays on v2.
 */
export function verdictFor(blend: ArmEvidence, gate: ArmEvidence, collections: boolean): Verdict {
  const blendFails: string[] = [];
  if (!rises(blend.recoveryVsBase)) blendFails.push('recovery does not rise');
  if (!holds(blend.distinctiveVsBase)) blendFails.push('distinctive recovery falls');
  blendFails.push(...shapeFails(blend.shapeVsBase));
  if (collections && (blend.pairingOnlyVsBase === null || rises(blend.pairingOnlyVsBase))) blendFails.push('pairing-only cards rise');
  if (blendFails.length === 0) return { pick: 'blend+gate', reasons: ['blend + gate passes every condition'] };
  const reasons = [`blend + gate: ${blendFails.join('; ')}`];
  const gateFails: string[] = [];
  if (!holds(gate.recoveryVsBase)) gateFails.push('recovery falls');
  if (collections && (gate.pairingOnlyVsBase === null || !falls(gate.pairingOnlyVsBase))) gateFails.push('pairing-only cards do not fall');
  if (gateFails.length === 0) return { pick: 'v2+gate', reasons: [...reasons, 'v2 + gate passes every condition'] };
  return { pick: 'v2', reasons: [...reasons, `v2 + gate: ${gateFails.join('; ')}`] };
}

/** Each shape error worse than the base arm's by more than `SHAPE_TOLERANCE`, in words. */
const shapeFails = (shape: ShapeDiff) =>
  Object.entries(shape).flatMap(([name, diff]) => (diff > SHAPE_TOLERANCE ? [`${name} error worse by ${diff.toFixed(2)}`] : []));

// ---------------------------------------------------------------------------------------------------------------------
// The pair gate's pick rule (pure, tested; written before the run that applies it, T145)

/** A band-gate arm's evidence against live in one of Build's modes, over the graded decks. */
export interface ModeEvidence {
  recoveryVsBase: Interval;
  distinctiveVsBase: Interval;
  shapeVsBase: ShapeDiff;
  /** Well-played cards per build against live. */
  wellPlayedVsBase: Interval;
}

/** One band-gate arm's evidence against live. */
export interface GateEvidence {
  /** The band gate's threshold. */
  min: number;
  modes: Record<Mode, ModeEvidence>;
  /** Pairing-carried cards per build from a collection: the arm's mean, and against live. */
  carried: number;
  carriedVsBase: Interval;
}

export interface GatePick {
  /** The threshold picked; null stays on live. */
  min: number | null;
  /** Why each arm passed or failed, in plain words. */
  reasons: string[];
}

/** Means the report shows at one decimal tie when they read the same there. */
const round1 = (n: number) => Math.round(n * 10) / 10;

/**
 * The pick (T145): a band-gate arm qualifies when, in both of Build's modes (the band gate's keys apply to both), its
 * recovery and distinctive recovery don't fall against live (`RECOVERY_FLOOR`), its land, basic, role and curve errors
 * are each no worse than live's by more than `SHAPE_TOLERANCE`, and its well-played cards don't fall (the interval's
 * upper bound not below 0); and its pairing-carried cards from a collection fall (the upper bound below 0). Among those,
 * the fewest pairing-carried cards from a collection wins, ties (at one decimal) to the lowest threshold. None
 * qualifies: Build stays on live.
 */
export function pickGate(arms: readonly GateEvidence[]): GatePick {
  const reasons: string[] = [];
  const qualified: GateEvidence[] = [];
  for (const arm of arms) {
    const fails: string[] = [];
    for (const mode of MODES) {
      const m = arm.modes[mode];
      const where = (what: string) => `${what} ${MODE_WORDS[mode]}`;
      if (!holds(m.recoveryVsBase)) fails.push(where('recovery falls'));
      if (!holds(m.distinctiveVsBase)) fails.push(where('distinctive recovery falls'));
      fails.push(...shapeFails(m.shapeVsBase).map(where));
      if (falls(m.wellPlayedVsBase)) fails.push(where('well-played cards fall'));
    }
    if (!falls(arm.carriedVsBase)) fails.push('pairing-carried cards from a collection do not fall');
    const name = `band gate at ${pct(arm.min)}`;
    if (fails.length === 0) {
      qualified.push(arm);
      reasons.push(`${name}: qualifies, ${arm.carried.toFixed(1)} pairing-carried cards per collection build`);
    } else reasons.push(`${name}: ${fails.join('; ')}`);
  }
  const best = [...qualified].sort((a, b) => round1(a.carried) - round1(b.carried) || a.min - b.min)[0];
  return { min: best?.min ?? null, reasons };
}

/**
 * How far a grade arm's recovery may fall under v2's before it is out (T131's guard, owner 2026-12-19): one point, as a
 * share. Recovery rewards copying the crowd, so it guards and never judges.
 */
export const GRADE_RECOVERY_GUARD = 0.01;

/** One pool's evidence for a grade arm against the mode's fallback scorer. */
export interface GradePoolEvidence {
  /** As a sentence names the pool: "from a binder". */
  words: string;
  /** The share of paired builds where the grade arm's build reads better than the fallback scorer's on the health score. */
  share: PairShare;
  /** Broken Build checklist rules per build: the grade arm's, and the fallback scorer's on the same pools. */
  brokenRules: number;
  fallbackBrokenRules: number;
}

/** A grade arm's evidence in one of Build's modes. */
export interface GradeArmEvidence {
  id: string;
  label: string;
  /** From a collection the binder and the real collections; from all cards one pool. */
  pools: readonly GradePoolEvidence[];
  /** Mean recovery, the arm's less v2's (a share): from a collection the binder pass's. */
  recoveryVsV2: number;
}

export interface GradePick {
  /** The arm picked, or null: the mode keeps its fallback scorer. */
  pick: string | null;
  reasons: string[];
}

/**
 * The grade arm for one of Build's modes (T131 Task 7, written before the run that applies it): an arm qualifies when its
 * builds read better than the fallback scorer's on the health score in at least one pool (the interval clear above an even
 * split) and worse in none (no interval clear below it), its recovery is no more than `GRADE_RECOVERY_GUARD` under v2's,
 * and in no pool its builds break more Build checklist rules per build than the fallback scorer's. The qualifying arm with
 * the highest mean share over its pools wins, ties to the first listed. None qualifies: the mode keeps its fallback scorer.
 */
export function pickGradeArm(arms: readonly GradeArmEvidence[]): GradePick {
  const reasons: string[] = [];
  const qualified: { id: string; share: number }[] = [];
  for (const arm of arms) {
    const pools = arm.pools.filter((pool) => pool.share.commanders > 0);
    const fails: string[] = [];
    if (pools.length === 0) fails.push('no paired builds');
    const better = pools.filter((pool) => answerOf(pool.share) === 'first');
    const worse = pools.filter((pool) => answerOf(pool.share) === 'second');
    if (pools.length > 0 && better.length === 0)
      fails.push('its builds read better clearly nowhere (every interval holds 50% or lies under it)');
    for (const pool of worse) fails.push(`${pool.words} its builds read worse (${shareText(pool.share)})`);
    if (arm.recoveryVsV2 < -GRADE_RECOVERY_GUARD)
      fails.push(`recovery ${(arm.recoveryVsV2 * 100).toFixed(1)} points against v2's, past the ${GRADE_RECOVERY_GUARD * 100}-point guard`);
    for (const pool of pools)
      if (pool.brokenRules > pool.fallbackBrokenRules)
        fails.push(`${pool.words} ${pool.brokenRules.toFixed(2)} broken rules per build against ${pool.fallbackBrokenRules.toFixed(2)}`);
    const shares = pools.map((pool) => `${pool.words} ${shareText(pool.share)}`).join(', ');
    if (fails.length === 0) {
      qualified.push({ id: arm.id, share: mean(pools.map((pool) => pool.share.mean)) });
      reasons.push(`${arm.label}: qualifies (${shares})`);
    } else reasons.push(`${arm.label}: ${fails.join('; ')}`);
  }
  // A stable sort keeps the listed order among equal shares.
  const best = [...qualified].sort((a, b) => b.share - a.share)[0];
  return { pick: best?.id ?? null, reasons };
}

const shareText = (share: PairShare) => `${pct(share.mean)}, ${pct(share.low)}–${pct(share.high)}`;

/** The grade arm each of Build's modes froze for the final half (`--grade-pick`), or null: the mode keeps its fallback scorer. */
export type GradePicks = Record<Mode, string | null>;

/** The word `--grade-pick` takes for a mode that froze no arm. */
const NO_PICK = 'none';

/**
 * Reads `--grade-pick collection=hu,allCards=hu` (`none` for a mode that froze no arm): both modes, each once, each a row
 * the run was given.
 */
export function parseGradePicks(text: string, rowIds: readonly string[]): GradePicks {
  const picks: Partial<GradePicks> = {};
  for (const part of text.split(',')) {
    const [mode, id] = part.split('=').map((s) => s.trim());
    if (!mode || !id || !(MODES as readonly string[]).includes(mode))
      throw new Error(`--grade-pick takes collection=<row>,allCards=<row> (or ${NO_PICK}); got "${part}".`);
    if ((mode as Mode) in picks) throw new Error(`--grade-pick names ${mode} twice.`);
    if (id !== NO_PICK && !rowIds.includes(id)) throw new Error(`--grade-pick: no grade row "${id}" (rows: ${rowIds.join(', ')}).`);
    picks[mode as Mode] = id === NO_PICK ? null : id;
  }
  for (const mode of MODES) if (!(mode in picks)) throw new Error(`--grade-pick names no arm for ${mode} (use ${mode}=${NO_PICK}).`);
  return picks as GradePicks;
}

/**
 * `--extra-combos N` (T130): the Combos step's cap (`scoring.build.extraCombos`) every arm builds with, so runs at each cap
 * can be paired through their rows files. A whole number, 0 or more; the flag without one (undefined) is an error too.
 */
export function parseExtraCombos(text: string | undefined): number {
  if (text === undefined || text.startsWith('--')) throw new Error('--extra-combos needs a value: a whole number, 0 or more.');
  const n = Number(text);
  if (text.trim() === '' || !Number.isInteger(n) || n < 0)
    throw new Error(`--extra-combos takes a whole number, 0 or more; got "${text}".`);
  return n;
}

/** The scoring with the Combos step's cap set (`--extra-combos`); the rest as it was. */
export const withExtraCombos = (scoring: ScoringConfig, extraCombos: number): ScoringConfig => ({
  ...scoring,
  build: { ...scoring.build, extraCombos },
});

/**
 * One build as the rows file carries it beside recovery (`--health`), so two runs over the same seeded decks can be
 * paired on more than recovery: the bracket asked, its health score, the bracket it reads at less the one asked (0:
 * reached), its broken Build checklist rules and its complete combos.
 */
export interface BuildOutcome {
  asked: Bracket;
  score: number;
  reach: number;
  brokenRules: number;
  combos: number;
}

/**
 * The graded sample: held-out decks whose commander has at least `REBUILD_MIN_COMMANDER_DECKS` base decks, `count` of
 * them drawn by seed. With `leaveOut` (the deck ids earlier runs of this half read) those decks are never drawn, and the
 * draw takes its own salt.
 */
export function rebuildSample(
  heldOut: readonly EvalDeck[],
  baseDecks: (key: string) => number,
  seed: number,
  count: number,
  leaveOut: ReadonlySet<string> | null = null,
): { eligible: EvalDeck[]; graded: EvalDeck[]; leftOut: number } {
  const enough = heldOut.filter((d) => baseDecks(d.key) >= REBUILD_MIN_COMMANDER_DECKS);
  const eligible = leaveOut ? enough.filter((d) => !leaveOut.has(d.id)) : enough;
  const salt = leaveOut ? FRESH_SAMPLE_SALT : SAMPLE_SALT;
  return {
    eligible,
    graded: sample(eligible, count, seededRandom(seedFor(seed, salt, 'graded'))),
    leftOut: enough.length - eligible.length,
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// The run

export interface LeverArm {
  id: string;
  label: string;
  scorer: Scorer | BuildScorers;
  gate: PairGate;
  /**
   * The arm's own learned row, in place of the run's (T131's grade rows): a v5 row builds with the commander's grade
   * inputs (`CommanderWorld.grade`).
   */
  learned?: LearnedRanker;
  /** false: the arm's scores read no pairs (`withoutPairSignal`), its combos as before. */
  pairSignal?: false;
}

/** The three arms frozen for the final half (T127, Task 2), in report order; the contrarian control follows them in the binder pass. */
export const LEVER_ARMS: readonly (LeverArm & { id: BuildPick })[] = [
  { id: 'v2', label: 'v2 (learned row)', scorer: 'learned', gate: 'none' },
  { id: 'v2+gate', label: 'v2 + gate', scorer: 'learned', gate: 'played' },
  { id: 'blend+gate', label: 'blend + gate', scorer: 'blend', gate: 'played' },
];

/** The pair-gate arms (`--pair-gate`, T145): the gate over every bracket first, as the base called "live", then the band gate per threshold. */
export const PAIR_GATE_ARMS: readonly LeverArm[] = [
  { id: 'live', label: `live (every bracket, ${pct(PAIR_PLAYED_MIN)})`, scorer: FALLBACK_SCORERS, gate: 'played' },
  ...PAIR_GATE_CANDIDATES.map((min): LeverArm => ({
    id: `band-${min}`,
    label: `band gate at ${pct(min)}`,
    scorer: FALLBACK_SCORERS,
    gate: { bandMin: min },
  })),
];

/** Hosted's pair gate (read 2026-12-17): the band gate at `LIVE_PAIR_GATE_MIN`, own pairs gated. */
export const LIVE_GATE: PairGate = { bandMin: LIVE_PAIR_GATE_MIN };

/**
 * The live arms (`--live`, T132): Build's two scorers, each for both modes, under hosted's gate. The blend comes first
 * as the base the learned row is read against.
 */
export const LIVE_ARMS: readonly LeverArm[] = [
  { id: 'blend', label: 'blend', scorer: 'blend', gate: LIVE_GATE },
  { id: 'learned', label: 'learned row (v2)', scorer: 'learned', gate: LIVE_GATE },
];

/** A fitted card grade row (`eval:ranker --grade`, T131): its arm's id and label, and the row. */
export interface GradeRow {
  id: string;
  label: string;
  learned: LearnedRanker;
}

/**
 * The grade arms (`--grade-rows`, T131): today's two scorers as the live arms build them, the blend first as the base,
 * then each grade row with the learned scorer in both modes, under the same gate, targets and power limit.
 */
export const gradeArms = (rows: readonly GradeRow[]): LeverArm[] => [
  ...LIVE_ARMS,
  ...rows.map((row): LeverArm => ({ id: row.id, label: row.label, scorer: 'learned', gate: LIVE_GATE, learned: row.learned })),
];

/**
 * The arms of `--no-pairs`: live Build, the card grade's row in both modes under hosted's gate, first as the base; then
 * the same build with the pair signal out of its scores.
 */
export const noPairsArms = (row: GradeRow): LeverArm[] => {
  const live: LeverArm = { id: 'live', label: 'live (the card grade)', scorer: 'learned', gate: LIVE_GATE, learned: row.learned };
  return [live, { ...live, id: 'no-pairs', label: 'live, no pairs in the score', pairSignal: false }];
};

/** An arm's scorer in one of Build's modes. */
const scorerIn = (arm: LeverArm, mode: Mode): Scorer => (typeof arm.scorer === 'string' ? arm.scorer : arm.scorer[mode]);

interface ArmDef {
  id: string;
  label: string;
}

const CONTRARIAN: ArmDef = { id: 'contrarian', label: 'contrarian control' };

/** Build's two modes, as the rebuild test grades them. */
export type Mode = 'collection' | 'allCards';
/** Where a build's cards come from: a mode, or for the real collections "real". */
type Pool = Mode | 'real';
const MODES: readonly Mode[] = ['collection', 'allCards'];
const MODE_TITLE: Record<Mode, string> = { collection: 'Build from a collection', allCards: 'Build from all cards' };
const MODE_WORDS: Record<Mode, string> = { collection: 'from a collection', allCards: 'from all cards' };

interface ArmGrade {
  /** Share of the deck's nonland cards the build holds. */
  recovery: number;
  /** Share of its distinctive cards the build holds; null when it has none. */
  distinctive: number | null;
  /** Built nonland cards from the binder's staples that the deck doesn't run. */
  stapleIntrusion: number;
  /** Built nonland cards from the donors that the deck doesn't run. */
  donorIntrusion: number;
  landError: number;
  basicError: number;
  roleError: number;
  curveError: number;
  /** The build's largest count of nonland cards sharing one functional tag outside the roles, and the deck's count of it. */
  tagLargest: number;
  tagDeckAtLargest: number;
  /** The largest overshoot of one such tag over the deck's count. */
  tagExcess: number;
  /** Pairing-only and pairing-carried cards, well-played cards, and well-played cards of the base arm's build dropped. */
  pairingOnly: number;
  pairingCarried: number;
  wellPlayed: number;
  wellPlayedLost: number;
}

interface DeckRow {
  id: string;
  key: string;
  typicality: number;
  donors: number;
  /** Share of the deck's nonland and distinctive cards that reach the build's pool at all. */
  coverage: number;
  distinctiveCoverage: number | null;
  arms: Record<string, ArmGrade>;
}

/** One commander's pieces, shared by every build for it. */
export interface CommanderWorld {
  commanderIds: readonly number[];
  set: SetModel;
  /** The smoothed commander rate the gate and diagnostics read. */
  played: (id: number) => number;
  /** Deck stats' targets for the set, today's and per bracket group: only the live arms aim at them. */
  sets: TargetSets | null;
  /** Each card's grade inputs under these commanders (T131), as the fit computed them: a v5 arm's build reads them. */
  grade?: GradeInputsOf | null;
}

export interface ArmBuildInput {
  /** The run's settings with today's learned row folded in: each arm sets its scorer and gate over them. */
  settings: Settings;
  data: Data;
  brackets: BracketData;
  /**
   * The site's build set-up (`--live`): the asked bracket group's targets and the power limit. Null builds as the frozen
   * arms did: lands and roles only, no power limit.
   */
  site: Pick<ReturnType<typeof siteBuilds>, 'buildAt'> | null;
  /** `buildFor`, or a stand-in under test. */
  build?: typeof buildFor;
}

/**
 * How one arm's deck is built for a commander: from `owned` only, or from every card without it. A graded deck never
 * asks for tournament play, so a bracket of 5 is Unlimited.
 */
export function armBuilder(input: ArmBuildInput) {
  const { data, brackets, site } = input;
  const build = input.build ?? buildFor;
  return (
    arm: Pick<LeverArm, 'scorer' | 'gate' | 'learned' | 'pairSignal'>,
    world: CommanderWorld,
    owned: ReadonlySet<number> | undefined,
    bracket: Bracket,
    month: string,
    pairs: Pick<BuildOptions, 'pairs'> = {},
  ) => {
    const gated = armScoring(input.settings.scoring, arm.scorer, arm.gate);
    const scoring = arm.pairSignal === false ? withoutPairSignal(gated) : gated;
    const settings: Settings = { ...input.settings, scoring: arm.learned ? { ...scoring, learned: arm.learned } : scoring };
    if (arm.learned?.version === 5 && !world.grade) throw new Error('eval:ranker --rebuild: a grade row needs the grade inputs.');
    const options = arm.learned?.version === 5 && world.grade ? { ...pairs, gradeInputs: world.grade } : pairs;
    if (!site) return build(world.commanderIds, bracket, world.set, settings, data, brackets, month, owned, options);
    if (!world.sets) throw new Error('eval:ranker --rebuild --live: a commander set without Deck stats targets.');
    return site.buildAt(world.commanderIds, world.set, { bracket, competitive: false }, world.sets, settings, month, owned, options);
  };
}

/**
 * The diagnostics one build gets beside its grade, against the base arm's build and the same build without pairs (none
 * for the contrarian control, which reads no pairs): pairing-carried cards read the commander's decks at or above the
 * bracket asked, as the band gate does.
 */
function leverCounts(
  built: Built,
  base: Built,
  withoutPairs: Built | null,
  world: CommanderWorld,
  bracket: Bracket,
  isNonland: (id: number) => boolean,
) {
  let pairingOnly = 0;
  for (const [id, score] of built.scores ?? []) if (isPairingOnly(score, world.played(id))) pairingOnly++;
  const nonland = [...built.nonbasic].filter(isNonland);
  const atOrAbove = pairGateRate(
    new Map(nonland.map((id) => [id, world.set.rates(id)])),
    world.set.corpus,
    'askedOrHigher',
    askedBandOf(bracket, false),
  );
  return {
    pairingOnly,
    pairingCarried: withoutPairs ? pairingCarried(nonland, withoutPairs.nonbasic, atOrAbove) : 0,
    wellPlayed: wellPlayedCount(nonland, world.played),
    wellPlayedLost: wellPlayedLost([...base.nonbasic].filter(isNonland), built.nonbasic, world.played),
  };
}

export interface RebuildInput {
  data: Data;
  brackets: BracketData;
  base: readonly EvalDeck[];
  /** TopDeck's decks on the base side: the rates' cedh group (T139). */
  topdeckBase: readonly EvalDeck[];
  /** The held-out player decks of the half graded, before the sample. */
  heldOut: readonly EvalDeck[];
  /** The run's settings; the arms take the scoring below. */
  settings: Settings;
  /** The scoring with today's learned row folded in: every arm builds from it, choosing its scorer and gate. */
  learnedScoring: ScoringConfig;
  /** Each card's functional tags (indexes into `tagIds`), for over-concentration; roles are left out. */
  cardTags: ReadonlyMap<number, readonly number[]>;
  tagIds: readonly string[];
  /** Real collections for the collection pass. */
  collections?: CollectionsFile | null;
  /** Graded decks; `REBUILD_DECKS` by default. */
  decks?: number;
  /** One line on the run's data and split, for the report. */
  describe: string;
  final: boolean;
  /** The pair gate's arms and pick (`--pair-gate`, T145) in place of the scorer arms and verdict (T127). */
  pairGate?: boolean;
  /** The live arms, built as the site builds (`--live`, T132), in place of the scorer arms and verdict. */
  live?: boolean;
  /** Scryfall keywords by card, lower case: the Build checklist's instant-speed reading (the live arms' grader). */
  keywords: ReadonlyMap<number, readonly string[]>;
  /** With `live`: every build and each graded deck read by the deck-health checks and the score (`--health`, T132). */
  health?: RebuildHealthInput;
  /**
   * With `live` and `health`: the card grade's rows built beside today's two scorers (`--grade-rows`, T131), each paired
   * on the health score against the mode's fallback scorer, and the arm per mode the development half picks.
   */
  grade?: RebuildGradeInput;
  /** With `grade` holding live Build's one row: live against the same build with no pair signal (`--no-pairs`). */
  noPairs?: boolean;
  /** The base side's training (rates and pairs), already built from `base` (the grade's world): not built again. */
  training?: Training;
  /** Deck ids earlier runs of this half read (`--leave-out`): never drawn, and the draw is fresh. */
  leaveOut?: { ids: ReadonlySet<string>; file: string };
  /** With `grade` on the final half: the arm each mode froze on the development half (`--grade-pick`). */
  gradePicks?: GradePicks;
  /** With `gradePicks`: the time of an earlier read of this final half, when `--again` reads it a second time. */
  readBefore?: string;
  /** Where each commander's decks and each real collection are saved once built, so a stopped run continues; unset, nowhere. */
  progress?: Progress;
}

export interface RebuildGradeInput {
  rows: readonly GradeRow[];
  /** A commander set's grade inputs, through the one function the fit computed its columns with (`gradeInputOf`). */
  inputsFor: (commanderIds: readonly number[], key: string) => GradeInputsOf;
}

export interface RebuildHealthInput {
  /** The fitted score's row (`loadHealthScore`) and its file's name. */
  row: HealthScoreRow;
  rowName: string;
  /** The row against its bar on the final half (`finalResultOf`); null when it was never judged there. */
  trust: ScoreResult | null;
  /** Oracle text by card, lower case (`SnapshotContent.text`): the simulation reads how much mana a card makes from it. */
  text: ReadonlyMap<number, string>;
}

/** The live arms as the health report's sentences name them, the blend first: every pair reads it against the learned row. */
const HEALTH_ARMS: readonly [HealthArm, HealthArm] = [
  { id: 'blend', name: 'the blend' },
  { id: 'learned', name: 'the learned row' },
];
/** The `--no-pairs` arms, by `noPairsArms`' ids, as the health tables name them. */
const NO_PAIRS_HEALTH_ARMS: readonly [HealthArm, HealthArm] = [
  { id: 'live', name: 'the live arm' },
  { id: 'no-pairs', name: 'the no-pairs arm' },
];
/**
 * What a build's games are seeded by, beside whose it is: the pool and the arm. The `--no-pairs` arms share theirs, so
 * both builds play the same shuffles and two builds of the same cards tie.
 */
export const gamesSalt = (where: Pool, armId: string, noPairs: boolean) => (noPairs ? `${where}:shared` : `${where}:${armId}`);
/** The live arm a scorer names. */
const healthArmOf = (scorer: Scorer): HealthArm => HEALTH_ARMS.find((arm) => arm.id === scorer)!;

/**
 * What the builds of one part of the run (a commander's decks, a real collection) add to the health section, and the
 * same summed over the parts done: all that reaches from one part into a later one or the report beside its own rows.
 */
interface Tally {
  /** What pairing changed in each build of a pool (`--no-pairs`), under what its interval resamples. */
  swaps: Record<Pool, { group: string; swap: PairSwap }[]>;
  /** One list of health rows per pool and pair: the pool alone for the live arms, with the first arm's id for the grade's. */
  healthRows: Map<string, HealthRow[]>;
  /** Each read build's outcome by pool and whose it is (`where|id`), then arm: the rows file's health columns. */
  outcomes: Map<string, Record<string, BuildOutcome>>;
}

const newTally = (): Tally => ({ swaps: { collection: [], real: [], allCards: [] }, healthRows: new Map(), outcomes: new Map() });

/** Adds a part's tally to the run's, in the order the parts are done. */
function addTally(total: Tally, part: Tally): void {
  for (const where of ['collection', 'real', 'allCards'] as const) total.swaps[where].push(...part.swaps[where]);
  for (const [key, rows] of part.healthRows) total.healthRows.set(key, [...(total.healthRows.get(key) ?? []), ...rows]);
  for (const [key, outcome] of part.outcomes) total.outcomes.set(key, outcome);
}

/** Runs the rebuild test and writes `rebuild-<time>.md` under MTG_DATA_DIR/reports; returns the report's path. */
export function runRebuild(input: RebuildInput): string {
  const { data, brackets, base, heldOut, settings } = input;
  const e = settings.eval;
  const clock = startClock();
  const learnedSettings: Settings = { ...settings, scoring: input.learnedScoring };
  if (input.live && input.pairGate) throw new Error('eval:ranker --rebuild: --live and --pair-gate are different arms; pick one.');
  if (input.health && !input.live) throw new Error("eval:ranker --rebuild: --health reads the live arms' builds; it goes with --live.");
  if (input.grade && !input.health)
    throw new Error('eval:ranker --rebuild: --grade-rows are judged on deck health; they go with --live --health.');
  const liveRow = input.noPairs ? input.grade?.rows[0] : undefined;
  if (input.noPairs && (!liveRow || input.grade?.rows.length !== 1))
    throw new Error("eval:ranker --rebuild: --no-pairs builds with one --grade-rows file, live Build's row.");
  if (input.noPairs && input.final) throw new Error('eval:ranker --rebuild: --no-pairs reads the development half only.');
  // The rows judged against the fallback scorers; `--no-pairs` builds its one row as live instead.
  const grade = liveRow ? null : (input.grade ?? null);
  const arms = liveRow
    ? noPairsArms(liveRow)
    : grade
      ? gradeArms(grade.rows)
      : input.live
        ? LIVE_ARMS
        : input.pairGate
          ? PAIR_GATE_ARMS
          : LEVER_ARMS;
  // The arm every other is read against: v2 for the scorer arms, live for the pair gate's, the blend for the live arms, live for `--no-pairs`.
  const baseArm = arms[0]!;
  const baseName = input.noPairs || input.pairGate ? 'live' : input.live ? 'blend' : 'v2';
  const healthArms = input.noPairs ? NO_PAIRS_HEALTH_ARMS : HEALTH_ARMS;
  const isNonland = (id: number) => data.nonland.has(id);
  const roleTags = new Set(data.roleTargets.map((t) => t.roleId));
  const roleIndexes = new Set(input.tagIds.flatMap((id, i) => (roleTags.has(id) ? [i] : [])));
  const tagsOf = (id: number) => (input.cardTags.get(id) ?? []).filter((t) => !roleIndexes.has(t));
  const manaValue = (id: number) => data.cards.get(id)?.summary.manaValue ?? 0;

  const trainingDecks = groupBy(base, (d) => d.key);
  const training = input.training ?? clock.time('rates', () => buildTraining(aggregate(base, data, brackets, input.topdeckBase), data));
  if (!input.training) training.pairs = clock.time('pairs', () => trainingPairs(base, trainingDecks, data, settings.pairs));
  const { eligible, graded, leftOut } = rebuildSample(
    heldOut,
    (key) => trainingDecks.get(key)?.length ?? 0,
    e.seed,
    input.decks ?? REBUILD_DECKS,
    input.leaveOut?.ids ?? null,
  );
  const donors = donorIndex(base);
  console.log(`eval:ranker --rebuild: ${graded.length} decks graded of ${eligible.length} eligible (${heldOut.length} held out).`);

  // The live arms' set-up, as the bracket check's: cut points and cEDH rates from the base side, targets as the app serves them.
  const liveSetup = input.live ? siteSetup() : null;
  // The deck-health reading of every build (`--health`): the checks' own data, which holds no rate, count or target.
  const healthData = input.health
    ? {
        cards: data.cards,
        mana: data.mana,
        basics: data.basics,
        nonland: data.nonland,
        text: input.health.text,
        tapped: (data.landEntry ?? landEntryOf(data, input.cardTags, input.tagIds)).tapped,
        tagIds: input.tagIds,
        cardTags: input.cardTags,
        keywords: input.keywords,
      }
    : null;
  const healthRead = input.health && healthData ? buildReader(healthData, input.health.row, e.seed) : null;
  /** The parts done, and the one being built: a build adds to its part alone, so a saved part stands in for its builds. */
  const total = newTally();
  let part = total;
  const progress = input.progress ?? NO_PROGRESS;
  const inPart = <T>(name: string, work: () => T): T => {
    const done = progress.unit(name, () => {
      part = newTally();
      return { value: work(), tally: part };
    });
    addTally(total, done.tally);
    return done.value;
  };
  const instantAnswers = input.noPairs && healthData ? instantAnswersReader(healthData) : null;
  const countSwap = (where: Pool, group: string, world: CommanderWorld, results: ReadonlyMap<string, Built>) => {
    if (!instantAnswers) return;
    const nonlandOf = (arm: HealthArm) => new Set([...results.get(arm.id)!.nonbasic].filter(isNonland));
    const hasRole = (id: number) => (data.roles.get(id) ?? []).some((role) => roleTags.has(role));
    const facts = { played: world.played, manaValue, hasRole, instantAnswers };
    part.swaps[where].push({ group, swap: pairSwap(nonlandOf(healthArms[0]), nonlandOf(healthArms[1]), facts) });
  };
  /**
   * The pairs each pool's health rows read, first against second: the run's two arms (`healthArms`), or (`--grade-rows`)
   * each grade row against the mode's fallback scorer (`FALLBACK_SCORERS`).
   */
  const gradeHealth = grade ? grade.rows.map((row): HealthArm => ({ id: row.id, name: `the ${row.label} row` })) : [];
  const fallbackHealthArm = (where: Pool) => healthArmOf(FALLBACK_SCORERS[where === 'real' ? 'collection' : where]);
  const healthPairs = (where: Pool): readonly (readonly [HealthArm, HealthArm])[] =>
    grade ? gradeHealth.map((arm) => [arm, fallbackHealthArm(where)] as const) : [healthArms];
  const rowsKey = (where: Pool, first: HealthArm) => (grade ? `${where}:${first.id}` : where);
  const targetSets = new Map<string, TargetSets>();
  const worldOf = (commanderIds: readonly number[], key: string): CommanderWorld => {
    const set = setModel(commanderIds, training, settings, data);
    let sets = targetSets.get(key) ?? null;
    if (liveSetup && !sets) {
      sets = liveSetup.site.servedTargetsOf(set, (trainingDecks.get(key) ?? []).filter(isPlayerDeck));
      targetSets.set(key, sets);
    }
    return {
      commanderIds,
      set,
      played: (id) => playedRateOf(set.rates(id)),
      sets,
      grade: input.grade?.inputsFor(commanderIds, key) ?? null,
    };
  };

  /** One arm's build for a commander: from `owned` only, or from every card without it. */
  const buildArm = armBuilder({ settings: learnedSettings, data, brackets, site: liveSetup?.site ?? null });
  /**
   * Every arm's build for a commander in one mode, and per scorer the same build reading no pairs: the gate only filters
   * pairs, so arms sharing a scorer share it. That build places no combo that asks for the commander's own pairs either;
   * under `--no-pairs` the no-pairs arm, which does, stands in.
   */
  const buildArms = (mode: Mode, world: CommanderWorld, owned: ReadonlySet<number> | undefined, bracket: Bracket, month: string) => {
    const results = new Map(arms.map((arm) => [arm.id, buildArm(arm, world, owned, bracket, month)] as const));
    // Keyed by scorer, and by row where an arm carries its own: a grade row's build without pairs is its own.
    const withoutPairs = new Map<string, Built>();
    const noPairsFor = (arm: LeverArm) => {
      if (input.noPairs) return results.get(NO_PAIRS_HEALTH_ARMS[1].id)!;
      const scorer = scorerIn(arm, mode);
      const own = scorer === 'learned' && arm.learned ? arm.learned : null;
      const key = own ? `${scorer}:${arm.id}` : scorer;
      let built = withoutPairs.get(key);
      if (!built) {
        built = buildArm({ scorer, gate: 'none', ...(own ? { learned: own } : {}) }, world, owned, bracket, month, { pairs: false });
        withoutPairs.set(key, built);
      }
      return built;
    };
    return { results, baseBuilt: results.get(baseArm.id)!, noPairsFor };
  };

  /**
   * One pool's two builds as the health section reads them (`--health`): each arm's build through the checks, the Build
   * checklist and our bracket rules. `where` names the pool (a mode, or "real") and `id` whose it is: the games' seeds.
   */
  const readBuilds = (
    where: Pool,
    group: string,
    id: string,
    world: CommanderWorld,
    asked: Bracket,
    results: ReturnType<typeof buildArms>['results'],
    owned: ReadonlySet<number> | undefined,
    own: Reading | null,
  ) => {
    if (!healthRead || !liveSetup || !world.sets) return;
    const sets = world.sets;
    // Each arm's build is read once per pool, whichever pairs it joins (its games' seeds: `gamesSalt`).
    const deckOf = (built: Parameters<typeof builtDeck>[1]) => {
      const deck = builtDeck(world.commanderIds, built, data.basics);
      return input.noPairs ? inFixedOrder(deck) : deck;
    };
    const read = new Map<string, BuildHealth>();
    const healthOf = (arm: HealthArm): BuildHealth => {
      const known = read.get(arm.id);
      if (known) return known;
      const built = results.get(arm.id)!;
      const checklist = liveSetup.grader.grade({
        name: '',
        commanderIds: world.commanderIds,
        cardIds: [...built.nonbasic],
        basicEntries: built.basicEntries,
        asked,
        competitive: false,
        ...sets,
        model: world.set,
        winRoute: built.winPlan !== null && built.winPlan !== undefined,
        openSlots: built.open ?? 0,
        ...(owned ? { owned } : {}),
      });
      const health: BuildHealth = {
        reading: healthRead(deckOf(built), gamesSalt(where, arm.id, input.noPairs === true), id),
        brokenRules: brokenRules(checklist),
        reach: built.estimate - asked,
      };
      read.set(arm.id, health);
      const commanders = new Set(world.commanderIds);
      const combos = completeComboList(new Set([...built.nonbasic, ...commanders]), commanders, brackets.combosByCard).length;
      const outcomeKey = `${where}|${id}`;
      part.outcomes.set(outcomeKey, {
        ...part.outcomes.get(outcomeKey),
        [arm.id]: { asked, score: health.reading.score, reach: health.reach, brokenRules: health.brokenRules, combos },
      });
      return health;
    };
    for (const [first, second] of healthPairs(where)) {
      const key = rowsKey(where, first);
      let rows = part.healthRows.get(key);
      if (!rows) part.healthRows.set(key, (rows = []));
      // The second reading goes by the row's place in the whole run, not in its part.
      const place = (total.healthRows.get(key)?.length ?? 0) + rows.length;
      const firstBuilt = results.get(first.id)!;
      const firstNonland = [...firstBuilt.nonbasic].filter(isNonland);
      const secondBuilt = results.get(second.id)!;
      rows.push({
        group,
        arms: { [first.id]: healthOf(first), [second.id]: healthOf(second) },
        own,
        shared: firstNonland.length === 0 ? 0 : firstNonland.filter((card) => secondBuilt.nonbasic.has(card)).length / firstNonland.length,
        again: place % REREAD_EVERY_ROWS === 0 ? healthRead(deckOf(firstBuilt), `${where}:${first.id}:again`, id) : null,
      });
    }
  };

  const rows: Record<Mode, DeckRow[]> = { collection: [], allCards: [] };
  // Live arms: graded decks whose asked bracket's group has its own target lines; the others read the overall ones.
  let groupAimed = 0;
  /** One commander's graded decks, both modes: a part of the run. */
  const buildGroup = (key: string, group: readonly EvalDeck[]) => {
    const built: Record<Mode, DeckRow[]> = { collection: [], allCards: [] };
    let aimed = 0;
    const world = worldOf(group[0]?.commanderIds ?? [], key);
    const rate = (id: number) => commanderRateOf(world.set.rates(id));
    const staples = world.set.colours.filter(isNonland).slice(0, BINDER_STAPLES);

    for (const deck of group) {
      const nonland = deck.cardIds.filter(isNonland);
      if (nonland.length === 0) continue;
      const distinctive = distinctiveCards(nonland, rate);
      const drawn = drawDonors(deck, donors, BINDER_DONOR_DECKS, e.seed);
      const binder = binderFor(deck, drawn, staples, isNonland);
      const bracket = estimateDeck(deck, data, brackets);
      if (world.sets && world.sets.bandTargets.get(askedBandOf(bracket, false)) !== world.sets.targets) aimed++;
      const own = new Set(deck.cardIds);
      // The player's own deck through the checks, once: both modes' builds are read against it.
      const ownReading = healthRead ? clock.time('health', () => healthRead(testDeckOf(deck, data), 'own', deck.id)) : null;
      const grade = (built: Built, baseBuilt: Built, withoutPairs: Built | null): ArmGrade => {
        const builtNonland = [...built.nonbasic].filter(isNonland);
        const share = (ids: readonly number[]) => ids.filter((id) => built.nonbasic.has(id)).length / ids.length;
        const shape = gradeBuild(built, deck, data);
        const tags = tagConcentration(builtNonland, nonland, tagsOf);
        return {
          recovery: share(nonland),
          distinctive: distinctive.length > 0 ? share(distinctive) : null,
          stapleIntrusion: builtNonland.filter((id) => !own.has(id) && binder.stapleCards.has(id)).length,
          donorIntrusion: builtNonland.filter((id) => !own.has(id) && binder.donorCards.has(id)).length,
          landError: shape.landError,
          basicError: shape.basicError,
          roleError: shape.roleError,
          curveError: curveError(builtNonland, nonland, manaValue),
          tagLargest: tags.largest,
          tagDeckAtLargest: tags.deckAtLargest,
          tagExcess: tags.excess,
          ...leverCounts(built, baseBuilt, withoutPairs, world, bracket, isNonland),
        };
      };

      for (const mode of MODES) {
        const owned = mode === 'collection' ? binder.collection : undefined;
        const { results, baseBuilt, noPairsFor } = buildArms(mode, world, owned, bracket, deck.month);
        countSwap(mode, key, world, results);
        clock.time('health', () => readBuilds(mode, key, deck.id, world, bracket, results, owned, ownReading));
        const grades: Record<string, ArmGrade> = {};
        for (const arm of arms) grades[arm.id] = grade(results.get(arm.id)!, baseBuilt, noPairsFor(arm));
        if (mode === 'collection') {
          // The control takes the base arm's pool and lands, and as many nonland cards as it built, lowest commander rate first.
          const baseLands = [...baseBuilt.nonbasic].filter((id) => !isNonland(id));
          const contrarianCards = [
            ...contrarianPick(baseBuilt.poolIds, rate, isNonland, baseBuilt.nonbasic.size - baseLands.length),
            ...baseLands,
          ];
          grades[CONTRARIAN.id] = grade(
            {
              poolIds: baseBuilt.poolIds,
              nonbasic: new Set(contrarianCards),
              lands: baseBuilt.lands,
              basics: baseBuilt.basics,
              roles: roleCounts(contrarianCards, data),
            },
            baseBuilt,
            null,
          );
        }
        const pool = new Set(baseBuilt.poolIds);
        const reached = (ids: readonly number[]) => ids.filter((id) => pool.has(id)).length / ids.length;
        built[mode].push({
          id: deck.id,
          key,
          typicality: typicality(nonland, rate),
          donors: drawn.length,
          coverage: reached(nonland),
          distinctiveCoverage: distinctive.length > 0 ? reached(distinctive) : null,
          arms: grades,
        });
      }
      const done = rows.collection.length + built.collection.length;
      if (done % PROGRESS_EVERY_DECKS === 0) console.log(`eval:ranker --rebuild: ${done} of ${graded.length} decks built.`);
    }
    return { built, aimed };
  };
  clock.time('builds', () => {
    for (const [key, group] of groupBy(graded, (d) => d.key)) {
      const { built, aimed } = inPart(`commander ${key}`, () => buildGroup(key, group));
      for (const mode of MODES) rows[mode].push(...built[mode]);
      groupAimed += aimed;
    }
  });

  const binderRows = rows.collection;
  const minority = minorityDecks(binderRows);
  const cut = Math.max(...binderRows.filter((r) => minority.has(r.id)).map((r) => r.typicality));
  const binderArms: ArmDef[] = [...arms, CONTRARIAN];
  const summaries = {
    collection: summarize(binderRows, binderArms, baseArm.id, e),
    allCards: summarize(rows.allCards, arms, baseArm.id, e),
  };
  const control = summaries.collection.arms[CONTRARIAN.id]!.recovery.mean;
  const baseRecovery = summaries.collection.arms[baseArm.id]!.recovery.mean;
  const valid = control < baseRecovery;
  const half = input.final ? 'final' : 'development';
  // The title and whether the run is valid; with `--health` the answer follows them, ahead of everything else.
  const validity = valid
    ? `**Valid:** in the binder pass the contrarian control keeps ${pct(control)} of the decks' nonland cards, below ${baseName}'s ${pct(baseRecovery)}.`
    : `**Invalid:** in the binder pass the contrarian control keeps ${pct(control)} of the decks' nonland cards, not below ${baseName}'s ${pct(baseRecovery)}. Fix the binder before reading anything else.`;
  // `--no-pairs` opens with its answer: a valid run says so under the page the owner reads.
  const validityBelow = input.noPairs && valid;
  const head = [
    input.noPairs
      ? '# What pairing is worth in Build'
      : input.live
        ? "# Rebuild test: Build's two scorers, built as the site builds"
        : input.pairGate
          ? '# Rebuild test: the pair gate by bracket'
          : '# Rebuild test: Build scorer per mode',
    '',
    ...(validityBelow ? [] : [validity, '']),
  ];
  const lines = [
    ...(input.noPairs ? ['## How it was run', ''] : []),
    ...(validityBelow ? [validity, ''] : []),
    `${input.describe} Graded: ${binderRows.length} held-out player decks of the ${half} half whose commander has at least ` +
      `${REBUILD_MIN_COMMANDER_DECKS} base decks (${eligible.length} eligible, sampled by seed), ${new Set(binderRows.map((r) => r.key)).size} commanders. EDHREC off.` +
      (input.leaveOut
        ? ` A fresh sample: ${leftOut.toLocaleString('en-US')} eligible decks that earlier runs of this half read (${path.basename(input.leaveOut.file)}) left out, the rest drawn with a new salt.`
        : '') +
      (input.readBefore ? ` **A second read of this final half (\`--again\`); the first was ${input.readBefore}.**` : ''),
    '',
    liveSetup
      ? (input.noPairs
          ? `Two arms. **Live** is Build as the site runs it: the card grade's v5 row in both modes. **No pairs** is the same build with every ` +
            `card's pair affinity read as 0, what live gives a card with no pairs, so each score differs only by the pull of its pairs. Combos and ` +
            `the win route follow one rule in both arms: they still read which cards the commander's decks run together. Combos step's cap ` +
            `${input.learnedScoring.build.extraCombos ?? 0}, reaching the bracket asked ${input.learnedScoring.build.reachBracket ? 'on' : 'off'}. `
          : `Two arms, Build's two scorers, each named for both modes: the **blend** (the hand-weighted blend) and the **learned row** (v2). The site ` +
            `falls back to the blend from a collection and to v2 from all cards when a request has no grade inputs; otherwise it builds with the ` +
            `card grade. `) +
        `Both build as the site does (hosted \`scoring.build\` and \`scoring.corpus\`, read ` +
        `${LIVE_SETTINGS_READ}), through the set-up the bracket check uses. **The live pair gate** (\`pairGatePlayedMin\` at ` +
        `${pct(LIVE_PAIR_GATE_MIN)}, \`pairGateBands\` askedOrHigher, \`pairGateOwnPairs\` on): a pair, the commander's own included, counts only ` +
        `when both its cards reach the threshold among the commander's decks in the asked bracket's band and every band above it; a commander ` +
        `under minDecks effective decks is never gated. **Deck stats' targets** for the asked bracket's group (\`bandTargets\`), from the app's own ` +
        `\`statTargetsFor\` and \`targetsAtBracket\` over the commander's base player decks: Build aims its lands and roles at the group and keeps ` +
        `card types and the curve inside the targets' bands. ${groupAimed} of the ${binderRows.length} graded decks' builds read their group's own ` +
        `lines; for the rest the group holds too few decks and the overall lines stand in, blended toward typical decks, as on the site. ` +
        `**The power limit** ` +
        `(\`bandMatched\`): a build's mean cEDH rate stays under the next bracket's cut point and aims for its own; the rates ` +
        `(${liveSetup.ratedCards.toLocaleString('en-US')} cards) and the cut points (${liveSetup.cutsText}) come from the base side only.` +
        (grade
          ? ` **The card grade's rows** (T131) build beside them: ${grade.rows.map((row) => row.label).join(' and ')}, each a v5 learned row ` +
            `with the learned scorer in both modes, under the same gate, targets and power limit. Each card's grade inputs under the ` +
            `commander come from the function the fit computed its columns with (\`gradeInputOf\`), over the same base decks.`
          : '')
      : input.pairGate
        ? `**No arm here is today's Build:** the site builds with the band gate at ${pct(LIVE_PAIR_GATE_MIN)} and the card grade in both modes. "Live" ` +
          `below is the gate this test set out to replace. ${arms.length} arms, each with the fallback scorer per mode (the blend from a collection, ` +
          `v2 from all cards) through Build's own settings (\`app_config.scoring.build\`): **live**, the gate over every bracket (\`pairGatePlayedMin\` at ${pct(PAIR_PLAYED_MIN)}: an all-deck pair counts only when ` +
          `both its cards are played at least that much by the commander's decks of every bracket; its own pairs always count), and the **band gate** ` +
          `(T145) at ${PAIR_GATE_CANDIDATES.map(pct).join(', ')}: a pair counts only when both its cards reach the threshold among the commander's decks ` +
          `in the asked bracket's band and every band above it (TopDeck's tournament decks included; brackets 1–2 read every band, and every bracket ` +
          `counts again when those bands hold under minDecks decks), its own pairs gated the same way. A commander under minDecks effective decks is ` +
          `never gated.`
        : `Three arms, frozen before the final half: v2 (the snapshot's learned row), v2 + gate, and blend + gate (the hand-weighted blend, no learned ` +
          `row). Each runs through Build's own settings (\`app_config.scoring.build\`): the scorer named for both modes, and the pair gate. With the gate ` +
          `(\`pairGatePlayedMin\` at ${pct(PAIR_PLAYED_MIN)}) an all-deck pair counts only when both its cards are played at least that much under the ` +
          `commander; the commander's own pairs always count, and a commander under minDecks effective decks is never gated.`,
    '',
    `Each deck is rebuilt for its commander at its estimated bracket twice. **From a collection**: its own cards, the nonland cards of up to ` +
      `${BINDER_DONOR_DECKS} base player decks of its colours under other commanders (${mean(binderRows.map((r) => r.donors)).toFixed(1)} on average), and ` +
      `its colours' ${BINDER_STAPLES} most-played nonland cards; one copy each, basics free (the binder pass). **From all cards**: every card, the app's ` +
      `every-card pool (the all-card pass). Both as the app builds, no fill.`,
    '',
    `Typicality is the mean base commander rate of a deck's nonland cards; minority decks are the least typical quarter (typicality up to ${pct(cut)}). ` +
      `Distinctive cards are a deck's nonland cards under ${pct(DISTINCTIVE_RATE_MAX)} base commander rate. Recovery is the share of the deck's nonland cards ` +
      `the build holds. Every figure is a mean over commanders (each commander's decks averaged first), with 95% intervals from ${e.bootstrapResamples} ` +
      `resamples over commanders, paired against ${baseName}.`,
    '',
    `Land and basic errors count lands off the deck's; role error is the mean distance per role from the deck's count; curve error counts the nonland ` +
      `cards out of place by mana value (half the summed difference per bucket). *Pairing-only*: built nonland cards under ${pct(PAIR_PLAYED_MIN)} ` +
      `commander rate whose score at the pick owes more to the pair part than the play-rate part. *Pairing-carried*: built nonland cards that the ` +
      `same build reading no pairs (${input.noPairs ? 'the no-pairs arm' : 'same scorer, same pool; it places no combo either'}) doesn't hold, and that under ${pct(CARRIED_PLAYED_MAX)} of the commander's decks at or ` +
      `above the bracket asked play (as the band gate reads them, unsmoothed). *Well-played*: built nonland cards at ${pct(WELL_PLAYED_MIN)} ` +
      `commander rate or more; *well-played lost*, those in ${baseName}'s build that the arm's build drops. In the binder pass, staple intrusion and ` +
      `donor cards count built nonland cards from the binder's staples and donors that the deck doesn't run; the contrarian control takes ` +
      `${baseName}'s pool and ranks its nonland cards by lowest commander rate first, as many as ${baseName} built, keeping ${baseName}'s lands.`,
  ];
  for (const mode of MODES) {
    const modeRows = rows[mode];
    const modeArms = mode === 'collection' ? binderArms : arms;
    const groups = [
      {
        title: 'minority decks',
        rows: modeRows.filter((r) => minority.has(r.id)),
        s: summarize(
          modeRows.filter((r) => minority.has(r.id)),
          modeArms,
          baseArm.id,
          e,
        ),
      },
      { title: 'all graded decks', rows: modeRows, s: summaries[mode] },
    ];
    for (const g of groups)
      lines.push(
        '',
        `## ${MODE_TITLE[mode]}: ${g.title} (${g.rows.length} decks, ${g.s.commanders} commanders)`,
        '',
        coverageLine(g.s),
        '',
        ...armTable(g.s, modeArms, baseArm.id, baseName, mode === 'collection'),
      );
  }

  let real: RealCounts | null = null;
  if (input.collections) {
    const collections = input.collections;
    const month = heldOut.reduce((latest, d) => (d.month > latest ? d.month : latest), '');
    const pass = clock.time('collections', () => collectionPass(collections, month));
    lines.push(...pass.lines);
    real = pass.counts;
  }

  // Deck health (`--health`): the two scorers' builds on the checks and the score, in each mode, with the guards beside them;
  // with `--grade-rows`, each grade row's against the mode's fallback scorer.
  let answer: string[] = [];
  if (input.health) {
    const recoveryOf = (mode: Mode, ids: readonly string[]) =>
      Object.fromEntries(
        ids.map((id) => {
          const arm = summaries[mode].arms[id]!;
          return [id, { recovery: interval(arm.recovery), distinctive: interval(arm.distinctive) }];
        }),
      );
    const modesFor = (pair: readonly [HealthArm, HealthArm] | null): HealthMode[] => {
      const [first] = pair ?? healthArms;
      const armsIn = (where: Pool) => (pair ? ([first, fallbackHealthArm(where)] as const) : healthArms);
      const against = (where: Pool) => (pair ? `: ${first.name} against ${fallbackHealthArm(where).name}` : '');
      const ids = (where: Pool) => armsIn(where).map((arm) => arm.id);
      const binder: HealthMode = {
        title: `Build from a collection: the binder pass${against('collection')}`,
        words: pair ? `from a binder, ${first.name}` : 'from a binder',
        over: 'commanders',
        fromCollection: true,
        rows: total.healthRows.get(rowsKey('collection', first)) ?? [],
        recovery: recoveryOf('collection', ids('collection')),
        ...(pair ? { arms: armsIn('collection') } : {}),
      };
      const realCollections: HealthMode = {
        title: `Build from a collection: real collections${against('real')}`,
        words: pair ? `from real collections, ${first.name}` : 'from real collections',
        over: 'collections',
        fromCollection: true,
        rows: total.healthRows.get(rowsKey('real', first)) ?? [],
        recovery: null,
        ...(pair ? { arms: armsIn('real') } : {}),
      };
      const allCards: HealthMode = {
        title: `${MODE_TITLE.allCards}${against('allCards')}`,
        words: pair ? `from all cards, ${first.name}` : 'from all cards',
        over: 'commanders',
        fromCollection: false,
        rows: total.healthRows.get(rowsKey('allCards', first)) ?? [],
        recovery: recoveryOf('allCards', ids('allCards')),
        ...(pair ? { arms: armsIn('allCards') } : {}),
      };
      return [binder, ...(input.collections ? [realCollections] : []), allCards];
    };
    const parts = healthReport({
      arms: grade
        ? [
            { id: 'grade', name: 'the grade row' },
            { id: 'fallback', name: "the mode's fallback scorer" },
          ]
        : healthArms,
      modes: grade ? gradeHealth.flatMap((arm) => modesFor([arm, fallbackHealthArm('collection')])) : modesFor(null),
      score: input.health.row,
      rowName: input.health.rowName,
      trust: input.health.trust,
      eval: e,
      ...(grade ? { heading: "the grade rows against each mode's fallback scorer", t129: false } : {}),
      ...(input.noPairs ? { heading: 'live Build against the same build with no pairs in its scores', t129: false } : {}),
    });
    const poolOf = (mode: HealthMode): Pool => (mode.over === 'collections' ? 'real' : mode.fromCollection ? 'collection' : 'allCards');
    if (input.noPairs)
      answer = pairWorthLines(
        parts.results.map((result) => ({ result, swaps: total.swaps[poolOf(result.mode)] })),
        input.health.trust,
        e,
      );
    else answer = grade ? [...gradePickLines(parts.results), ...parts.answer] : parts.answer;
    lines.push(...parts.section);
  }

  const shapeVsBase = (mode: Mode, id: string): ShapeDiff => {
    const a = summaries[mode].arms[id]!;
    const b = summaries[mode].arms[baseArm.id]!;
    return {
      land: a.landError - b.landError,
      basic: a.basicError - b.basicError,
      role: a.roleError - b.roleError,
      curve: a.curveError - b.curveError,
    };
  };
  if (input.live)
    lines.push(
      '',
      `## Reading (${half} half)`,
      '',
      "No verdict rule here. Recovery asks how much of a player's deck comes back, which rewards the scorer that copies the crowd: these tables " +
        'are the guard beside the deck-health checks (T132), not the judge. In the real-collection table the role, land and basic errors are ' +
        "measured against the commander's targets over every bracket, while both arms aim at the asked bracket's group's.",
    );
  else if (input.pairGate) lines.push(...pickLines());
  else lines.push(...verdictLines());
  // The health readings are timed inside the builds and the collections they belong to.
  const healthTimed = clock.ms.health === undefined ? '' : ' (health is part of builds and collections)';
  lines.push('', `Time: ${timings(clock.ms)}${healthTimed}.`, '');
  const report = [...head, ...answer, ...lines].join('\n');
  const dir = path.join(DATA_DIR, 'reports');
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `rebuild-${new Date().toISOString().replace(/[:.]/g, '-')}.md`);
  writeFileSync(file, report);
  // Per-deck recovery beside the report, so two runs over the same seeded decks (a setting on and off) can be paired;
  // with `--health`, each read build's outcome too (`health`, by arm), and the real collections' builds (`real`). The
  // file stays local beside the report: it is for pairing runs, never shown.
  const deckRows = (mode: Mode) =>
    rows[mode].map((r) => ({
      id: r.id,
      key: r.key,
      typicality: r.typicality,
      arms: Object.fromEntries(Object.entries(r.arms).map(([id, g]) => [id, { recovery: g.recovery, distinctive: g.distinctive }])),
      ...(input.health ? { health: total.outcomes.get(`${mode}|${r.id}`) ?? {} } : {}),
    }));
  const realRows = [...total.outcomes].flatMap(([key, health]) =>
    key.startsWith('real|') ? [{ id: key.slice('real|'.length), health }] : [],
  );
  writeFileSync(
    file.replace(/\.md$/, '.rows.json'),
    JSON.stringify({ collection: deckRows('collection'), allCards: deckRows('allCards'), ...(input.health ? { real: realRows } : {}) }),
  );
  console.log(report);
  return file;

  /** What the live arms build through; refuses a scoring that isn't set as hosted's is. */
  function siteSetup() {
    for (const { corpus } of [settings.scoring, input.learnedScoring])
      if (!corpus.bandTargets || !corpus.bandMatched)
        throw new Error('eval:ranker --rebuild --live: scoring.corpus needs bandTargets and bandMatched on, as hosted has them.');
    const power = powerCalibration({
      data,
      brackets: anchoredBrackets(brackets, base),
      base,
      topdeckBase: input.topdeckBase,
      clock,
    });
    const grader = clock.time('targets', () =>
      checklistGrader({
        data,
        brackets,
        base,
        settings,
        buildSettings: learnedSettings,
        cardTags: input.cardTags,
        tagIds: input.tagIds,
        keywords: input.keywords,
        playedMin: LIVE_PAIR_GATE_MIN,
        playedBand: 'asked',
      }),
    );
    return {
      grader,
      site: siteBuilds({ data, brackets, grader, cuts: power.cuts, cedhRate: power.cedhRate }),
      ratedCards: power.rates.size,
      cutsText: POWER_GROUPS.map((g) => `bracket ${g} ${power.cuts[g] === null ? 'none' : pct(power.cuts[g])}`).join(', '),
    };
  }

  /**
   * The grade arm each of Build's modes picks (`pickGradeArm`), from the health results: frozen in the plan before any
   * final-half deck is read.
   */
  function gradePickLines(results: readonly ModeResult[]): string[] {
    if (!grade) return [];
    const resultOf = (armId: string, where: Pool) =>
      results.find(
        (r) =>
          r.mode.arms?.[0].id === armId &&
          (where === 'real'
            ? r.mode.over === 'collections'
            : r.mode.over === 'commanders' && r.mode.fromCollection === (where === 'collection')),
      ) ?? null;
    const brokenOf = (rows: readonly HealthRow[], id: string) => mean(rows.flatMap((row) => row.arms[id]?.brokenRules ?? []));
    const evidence = (mode: Mode): GradeArmEvidence[] =>
      gradeHealth.map((arm) => {
        const wheres: Pool[] = mode === 'collection' ? ['collection', 'real'] : ['allCards'];
        const pools = wheres.flatMap((where): GradePoolEvidence[] => {
          const result = resultOf(arm.id, where);
          if (!result) return [];
          const fallback = fallbackHealthArm(where);
          return [
            {
              words: result.mode.words.replace(`, ${arm.name}`, ''),
              share: result.measures[0]!.arms,
              brokenRules: brokenOf(result.mode.rows, arm.id),
              fallbackBrokenRules: brokenOf(result.mode.rows, fallback.id),
            },
          ];
        });
        const label = grade.rows.find((row) => row.id === arm.id)!.label;
        const recoveryVsV2 = summaries[mode].arms[arm.id]!.recovery.mean - summaries[mode].arms[HEALTH_ARMS[1].id]!.recovery.mean;
        return { id: arm.id, label, pools, recoveryVsV2 };
      });
    const out = [
      `## The pick per mode (${half} half${input.final ? '' : ': frozen before the final half is read'})`,
      '',
      `The rule (T131 Task 7, written before this run): a grade row qualifies in a mode when its builds read better than the mode's live ` +
        `scorer's on the health score in at least one pool, the interval clear above 50%, and worse in none (from a collection the binder ` +
        `and the real collections are the pools); its recovery is no more than ${GRADE_RECOVERY_GUARD * 100} point under v2's; and in no ` +
        `pool do its builds break more Build checklist rules per build than the fallback scorer's. The qualifying row with the highest mean ` +
        `share wins; none qualifies, the mode keeps its fallback scorer (${healthArmOf(FALLBACK_SCORERS.collection).name} from a collection, ` +
        `${healthArmOf(FALLBACK_SCORERS.allCards).name} from all cards). The site uses the fallback scorers only for a request without grade inputs.`,
      '',
    ];
    if (input.final && input.gradePicks) return verdictOnFinal(input.gradePicks, evidence);
    for (const mode of MODES) {
      const { pick, reasons } = pickGradeArm(evidence(mode));
      const picked = pick ? grade.rows.find((row) => row.id === pick)!.label : null;
      out.push(`- **${MODE_TITLE[mode]}: ${picked ? `${picked}` : 'none, the fallback scorer stays'}.** ${reasons.join('. ')}.`);
    }
    out.push('');
    return out;
  }

  /**
   * The final half's verdict (T131 Task 8): each mode's frozen arm read by the same rule, alone. It passes when its
   * builds read better than the fallback scorer's in one pool and worse in none, within the recovery and checklist guards.
   */
  function verdictOnFinal(picks: GradePicks, evidence: (mode: Mode) => GradeArmEvidence[]): string[] {
    const out = [
      '## The verdict per mode (final half, read once)',
      '',
      `Each mode's arm was frozen on the development half before this run. It passes when its builds read better than the mode's live ` +
        `scorer's on the health score in at least one pool, the interval clear above 50%, and worse in none (from a collection the binder ` +
        `and the real collections); its recovery is no more than ${GRADE_RECOVERY_GUARD * 100} point under v2's; and in no pool do its ` +
        `builds break more Build checklist rules per build than the fallback scorer's. Otherwise the mode keeps its fallback scorer.`,
      '',
    ];
    for (const mode of MODES) {
      const id = picks[mode];
      const arm = id ? evidence(mode).find((a) => a.id === id) : undefined;
      if (!id || !arm) {
        out.push(`- **${MODE_TITLE[mode]}: the fallback scorer stays.** No grade arm was frozen for this mode.`);
        continue;
      }
      const { pick, reasons } = pickGradeArm([arm]);
      out.push(
        `- **${MODE_TITLE[mode]}: ${pick ? `${arm.label} passes` : `the fallback scorer stays (${arm.label} does not pass)`}.** ${reasons.join('. ')}.`,
      );
    }
    out.push('');
    return out;
  }

  /** The scorer arms' verdict (T127). */
  function verdictLines(): string[] {
    const evidence = (mode: Mode, id: BuildPick): ArmEvidence => {
      const a = summaries[mode].arms[id]!;
      return {
        recoveryVsBase: a.recoveryVsBase,
        distinctiveVsBase: a.distinctiveVsBase,
        shapeVsBase: shapeVsBase(mode, id),
        pairingOnlyVsBase: mode === 'collection' ? (real?.pairingOnly[id] ?? a.pairingOnlyVsBase) : null,
      };
    };
    const out = [
      '',
      `## Verdict (${half} half${input.final ? '' : ': a preview; the final half decides'})`,
      '',
      `The rule, per mode, against v2, frozen before the final half. **Blend + gate** switches in when recovery rises (its interval's lower bound above 0), ` +
        `distinctive recovery doesn't fall (lower bound at least ${(RECOVERY_FLOOR * 100).toFixed(1)} points under 0), and the land, basic, role and curve ` +
        `errors are each no worse than v2's by more than ${SHAPE_TOLERANCE}; from a collection, pairing-only cards also don't rise. Otherwise **v2 + gate** ` +
        `switches in when recovery doesn't fall and, from a collection, pairing-only cards fall (the interval's upper bound below 0). Otherwise the mode ` +
        `stays on **v2**. All graded decks; pairing-only cards from a collection read the real collections${real ? '' : ' (none given: the binder pass)'}.`,
      '',
    ];
    for (const mode of MODES) {
      const verdict = verdictFor(evidence(mode, 'blend+gate'), evidence(mode, 'v2+gate'), mode === 'collection');
      const label = LEVER_ARMS.find((a) => a.id === verdict.pick)!.label;
      out.push(`- **${MODE_TITLE[mode]}: ${label}.** ${verdict.reasons.join('. ')}.`);
    }
    return out;
  }

  /** The pair gate's pick (T145), and one plain verdict line. */
  function pickLines(): string[] {
    const carriedOf = (id: string) => {
      const fromReal = real?.carried[id];
      if (fromReal) return fromReal;
      const a = summaries.collection.arms[id]!;
      return { mean: a.pairingCarried, vsBase: a.pairingCarriedVsBase };
    };
    const evidence = arms.flatMap((arm): GateEvidence[] => {
      if (typeof arm.gate !== 'object') return [];
      const modeEvidence = (mode: Mode): ModeEvidence => {
        const a = summaries[mode].arms[arm.id]!;
        return {
          recoveryVsBase: a.recoveryVsBase,
          distinctiveVsBase: a.distinctiveVsBase,
          shapeVsBase: shapeVsBase(mode, arm.id),
          wellPlayedVsBase: a.wellPlayedVsBase,
        };
      };
      const carried = carriedOf(arm.id);
      return [
        {
          min: arm.gate.bandMin,
          modes: { collection: modeEvidence('collection'), allCards: modeEvidence('allCards') },
          carried: carried.mean,
          carriedVsBase: carried.vsBase,
        },
      ];
    });
    const pick = pickGate(evidence);
    const live = carriedOf(baseArm.id).mean;
    const chosen = evidence.find((a) => a.min === pick.min);
    return [
      '',
      `## Pick (${half} half${input.final ? ': confirms the floor' : ''})`,
      '',
      `The rule (T145, written before the run that applies it): a band-gate arm qualifies when, from a collection and from all cards alike ` +
        `(the gate's keys apply to both), recovery and distinctive recovery don't fall against live (lower bound at least ` +
        `${(RECOVERY_FLOOR * 100).toFixed(1)} points under 0), the land, basic, role and curve errors are each no worse than live's by more than ` +
        `${SHAPE_TOLERANCE}, and well-played cards don't fall (the interval's upper bound not below 0); and its pairing-carried cards from a collection ` +
        `fall (upper bound below 0). The qualifying arm with the fewest pairing-carried cards from a collection wins, ties at one decimal to the lowest ` +
        `threshold; none qualifies, Build stays on live. Pairing-carried cards from a collection read the real collections` +
        `${real ? '' : ' (none given: the binder pass)'}.`,
      '',
      ...pick.reasons.map((r) => `- ${r}.`),
      '',
      chosen
        ? `**Verdict: the band gate at ${pct(chosen.min)}.** Pairing-carried cards per collection build: ${chosen.carried.toFixed(1)}, against live's ${live.toFixed(1)}.`
        : `**Verdict: stay on live.** No band-gate arm met every condition; live builds hold ${live.toFixed(1)} pairing-carried cards per collection build.`,
    ];
  }

  /**
   * The collection pass: each real collection builds, owned cards only, for up to `COLLECTION_COMMANDERS` commanders it
   * supports, under every arm. No answer key: the counts say how each arm moves on pairing-only cards, well-played cards
   * lost and the deck's shape.
   */
  function collectionPass(file: CollectionsFile, month: string): { lines: string[]; counts: RealCounts | null } {
    const keys = [...trainingDecks].filter(([, decks]) => decks.length >= REBUILD_MIN_COMMANDER_DECKS).map(([key]) => key);
    const firstDeck = (key: string) => trainingDecks.get(key)![0]!;
    // Each commander's pool lists, kept across collections: the support check reads only these.
    const lists = new Map<string, { ordered: readonly number[]; colours: readonly number[] }>();
    const listsOf = (key: string) => {
      let known = lists.get(key);
      if (!known) {
        const set = setModel(firstDeck(key).commanderIds, training, settings, data);
        known = { ordered: set.ordered, colours: set.colours };
        lists.set(key, known);
      }
      return known;
    };
    /** One collection's builds: a part of the run. */
    const buildCollection = (collection: CollectionsFile['collections'][number]): CollectionBuild[] => {
      const builds: CollectionBuild[] = [];
      const owned = new Set(collection.cardIds);
      const supports = (key: string) => {
        const { ordered, colours } = listsOf(key);
        const pool = collectionPool(ordered, colours, owned, new Set(firstDeck(key).commanderIds), ADD_POOL_SIZE);
        return pool.filter(isNonland).length >= COLLECTION_MIN_OWNED;
      };
      const chosen = chooseCommanders(keys, supports, COLLECTION_COMMANDERS, e.seed, collection.name);
      for (const key of chosen) {
        const deck = firstDeck(key);
        const world = worldOf(deck.commanderIds, key);
        const targets = roleTargetsFor(data.roleTargets, world.set.corpus, settings.scoring.skeleton.edhrecPrior);
        const land = landTargets(world.set.corpus, world.set.mask, settings.scoring);
        const { results, baseBuilt, noPairsFor } = buildArms('collection', world, owned, COLLECTION_BRACKET, month);
        countSwap('real', collection.name, world, results);
        clock.time('health', () =>
          readBuilds('real', collection.name, `${collection.name}:${key}`, world, COLLECTION_BRACKET, results, owned, null),
        );
        const baseNonland = [...baseBuilt.nonbasic].filter(isNonland);
        const grades: Record<string, CollectionGrade> = {};
        for (const arm of arms) {
          const built = results.get(arm.id)!;
          const builtNonland = [...built.nonbasic].filter(isNonland);
          const tags = tagConcentration(builtNonland, baseNonland, tagsOf);
          grades[arm.id] = {
            ...leverCounts(built, baseBuilt, noPairsFor(arm), world, COLLECTION_BRACKET, isNonland),
            roleError: mean(targets.map((t) => Math.abs((built.roles.get(t.roleId) ?? 0) - Math.round(t.target)))),
            landError: Math.abs(built.lands - land.lands),
            basicError: Math.abs(built.basics - land.basics),
            open: built.open ?? 0,
            curveVsBase: curveError(builtNonland, baseNonland, manaValue),
            tagLargest: tags.largest,
            tagExcessVsBase: tags.excess,
          };
        }
        builds.push({ collection: collection.name, ownsCommander: deck.commanderIds.every((id) => owned.has(id)), arms: grades });
      }
      console.log(`eval:ranker --rebuild: collection ${collection.name}, ${chosen.length} commanders built.`);
      return builds;
    };
    const perCollection = file.collections.map((collection) => inPart(`collection ${collection.name}`, () => buildCollection(collection)));
    const builds = perCollection.flat();
    const sizes = file.collections.map((collection) => new Set(collection.cardIds).size);
    const unsupported = perCollection.filter((built) => built.length === 0).length;
    return collectionLines(builds, sizes, unsupported, file, arms, baseArm.id, baseName, e);
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// The report

/** The share in words: which build works better, or that neither clearly does. */
const PAIR_ANSWER: Record<Answer, string> = {
  first: 'decks work better with pairs',
  second: 'decks work better without pairs',
  none: 'no clear difference',
};

/**
 * The page `--no-pairs` opens with: the share of builds that work better with pairs per pool, then the cards pairing puts
 * in and those it keeps out, then what the run can't tell. Counts are per build, as means over what the pool's interval
 * resamples (each commander's or collection's builds averaged first).
 */
export function pairWorthLines(
  pools: readonly { result: ModeResult; swaps: readonly { group: string; swap: PairSwap }[] }[],
  trust: ScoreResult | null,
  e: Pick<EvalConfig, 'bootstrapResamples' | 'seed'>,
): string[] {
  const read = pools.filter(({ result }) => result.mode.rows.length > 0);
  const title = (words: string) => words.charAt(0).toUpperCase() + words.slice(1);
  const answers = read.map(({ result, swaps }) => {
    const { mode, measures, answer, groups } = result;
    const theme = measures.find(({ measure }) => measure.key === 'theme');
    const same = swaps.filter(({ swap }) => swap.live.cards + swap.noPairs.cards === 0).length;
    return (
      `- **${title(mode.words)}: ${PAIR_ANSWER[answer]}.** With pairs the deck works better in ${shareCell(measures[0]!.arms)} of ` +
      `${mode.rows.length.toLocaleString('en-US')} builds (${groups} ${mode.over}; ${same} have the same spells either way).` +
      (theme ? ` On shared theme alone: ${shareCell(theme.arms)}.` : '')
    );
  });
  const rows = read.flatMap(({ result, swaps }) => {
    const groups = [...groupBy(swaps, (row) => row.group).values()];
    const perBuild = (side: keyof PairSwap, field: keyof SwapSide) =>
      bootstrapMean(
        groups.map((builds) => mean(builds.map(({ swap }) => swap[side][field]))),
        e.bootstrapResamples,
        e.seed,
      );
    return (['live', 'noPairs'] as const).map((side) => {
      const cards = perBuild(side, 'cards');
      const each = (field: keyof SwapSide) => (cards.mean === 0 ? 0 : perBuild(side, field).mean / cards.mean);
      const count = (field: keyof SwapSide) => perBuild(side, field).mean.toFixed(1);
      return (
        `| ${title(result.mode.words)}, ${side === 'live' ? 'in with pairs' : 'in without pairs'} | ` +
        `${cards.mean.toFixed(1)} (${cards.low.toFixed(1)}–${cards.high.toFixed(1)}) | ${pct(each('played'))} | ${count('rare')} | ${count('some')} | ` +
        `${count('ordinary')} | ${each('manaValue').toFixed(2)} | ${count('withRole')} | ${count('instantAnswers')} |`
      );
    });
  });
  const cols = [
    'Where',
    'Cards per build',
    "Average share of the commander's decks playing them",
    `Under ${pct(SWAP_RARE_MAX)}`,
    `${pct(SWAP_RARE_MAX)} to ${pct(SWAP_ORDINARY_MIN)}`,
    `Over ${pct(SWAP_ORDINARY_MIN)}`,
    'Average mana value',
    'Do a job Build has a target for',
    'Answer at instant speed',
  ];
  const header = `| ${cols.join(' | ')} |`;
  return [
    '## Do decks work better with pairs?',
    '',
    "Each deck was built twice from the same cards: as the site builds it, and with the same Build when its scores ignore which cards are played together. A health score then picked the deck that works better. 50% is an even split; the range in brackets is the 95% interval, and there is a clear difference only when it leaves out 50%. A binder is the deck's own cards mixed with other decks' cards and staples.",
    '',
    ...answers,
    '',
    '## The cards pairing decides',
    '',
    'Spells only, at any play rate. "In with pairs" are in the site\'s build and not in the other; "in without pairs" are the ones the other build takes instead. Every column but the two averages counts cards per build.',
    '',
    header,
    ruleFor(header),
    ...rows,
    '',
    "## What this can't tell",
    '',
    "- **Whether the cards combine well.** The health score reads mana, early plays, shared card themes and instant-speed answers. Two cards that work together in a way their tags don't show earn nothing, so it can miss some of what pairs are for.",
    trust
      ? `- **Small differences.** The score picked a player's upgraded deck over the stock one in ${shareCell(trust.upgrades)} of tests, so a share near 50% means no difference.`
      : '- **Small differences.** The score was never judged on decks kept aside, so nothing says how far to trust it.',
    "- **How good a Build designed without pairs would be.** The card grade's other weights were fitted with pairs beside them and stay as they are, which favours the site's build. If it wins, part of the win may go once the weights are fitted again without pairs; if it ties or loses, a new fit is unlikely to turn that into a win.",
    '- **Which single card is in only for its pairs.** One changed pick changes what the deck needs next, so the counts include knock-on changes. Combos follow the same rule in both builds and are not what is measured.',
    '- **What players would prefer.** No one looked at these decks.',
    '',
  ];
}

interface ArmSummary {
  recovery: Interval;
  recoveryVsBase: Interval;
  distinctive: Interval;
  distinctiveVsBase: Interval;
  stapleIntrusion: number;
  donorIntrusion: number;
  landError: number;
  basicError: number;
  roleError: number;
  curveError: number;
  tagLargest: number;
  tagDeckAtLargest: number;
  tagExcess: number;
  pairingOnly: number;
  pairingOnlyVsBase: Interval;
  pairingCarried: number;
  pairingCarriedVsBase: Interval;
  wellPlayed: number;
  wellPlayedVsBase: Interval;
  wellPlayedLost: number;
}

interface Summary {
  commanders: number;
  coverage: number;
  distinctiveCoverage: number;
  arms: Record<string, ArmSummary>;
}

/** Each commander's mean of a per-deck value (decks with null left out), then the mean over commanders with its interval. */
function overCommanders(rows: readonly DeckRow[], pick: (r: DeckRow) => number | null, e: EvalConfig): Interval {
  const means = [...groupBy(rows, (r) => r.key).values()].flatMap((decks) => {
    const xs = decks.flatMap((r) => {
      const v = pick(r);
      return v === null ? [] : [v];
    });
    return xs.length === 0 ? [] : [mean(xs)];
  });
  return bootstrapMean(means, e.bootstrapResamples, e.seed);
}

const minus = (a: number | null | undefined, b: number | null | undefined) =>
  a === null || a === undefined || b === null || b === undefined ? null : a - b;

/** Means over commanders (each commander's decks first), with intervals paired against the base arm. */
function summarize(rows: readonly DeckRow[], arms: readonly ArmDef[], baseId: string, e: EvalConfig): Summary {
  const plain = (pick: (r: DeckRow) => number | null) => overCommanders(rows, pick, e).mean;
  return {
    commanders: new Set(rows.map((r) => r.key)).size,
    coverage: plain((r) => r.coverage),
    distinctiveCoverage: plain((r) => r.distinctiveCoverage),
    arms: Object.fromEntries(
      arms.map(({ id }): [string, ArmSummary] => {
        const g = (r: DeckRow) => r.arms[id]!;
        const b = (r: DeckRow) => r.arms[baseId]!;
        return [
          id,
          {
            recovery: overCommanders(rows, (r) => g(r).recovery, e),
            recoveryVsBase: overCommanders(rows, (r) => g(r).recovery - b(r).recovery, e),
            distinctive: overCommanders(rows, (r) => g(r).distinctive, e),
            distinctiveVsBase: overCommanders(rows, (r) => minus(g(r).distinctive, b(r).distinctive), e),
            stapleIntrusion: plain((r) => g(r).stapleIntrusion),
            donorIntrusion: plain((r) => g(r).donorIntrusion),
            landError: plain((r) => g(r).landError),
            basicError: plain((r) => g(r).basicError),
            roleError: plain((r) => g(r).roleError),
            curveError: plain((r) => g(r).curveError),
            tagLargest: plain((r) => g(r).tagLargest),
            tagDeckAtLargest: plain((r) => g(r).tagDeckAtLargest),
            tagExcess: plain((r) => g(r).tagExcess),
            pairingOnly: plain((r) => g(r).pairingOnly),
            pairingOnlyVsBase: overCommanders(rows, (r) => g(r).pairingOnly - b(r).pairingOnly, e),
            pairingCarried: plain((r) => g(r).pairingCarried),
            pairingCarriedVsBase: overCommanders(rows, (r) => g(r).pairingCarried - b(r).pairingCarried, e),
            wellPlayed: plain((r) => g(r).wellPlayed),
            wellPlayedVsBase: overCommanders(rows, (r) => g(r).wellPlayed - b(r).wellPlayed, e),
            wellPlayedLost: plain((r) => g(r).wellPlayedLost),
          },
        ];
      }),
    ),
  };
}

const signed = (i: Interval) =>
  `${i.mean >= 0 ? '+' : ''}${(i.mean * 100).toFixed(1)} (${(i.low * 100).toFixed(1)} to ${(i.high * 100).toFixed(1)})`;
const signedCount = (i: Interval) => `${i.mean >= 0 ? '+' : ''}${i.mean.toFixed(1)} (${i.low.toFixed(1)} to ${i.high.toFixed(1)})`;
const interval = (i: Interval) => `${pct(i.mean)} (${pct(i.low)}–${pct(i.high)})`;

const coverageLine = (s: Summary) =>
  `Pool coverage: ${pct(s.coverage)} of the decks' nonland cards and ${pct(s.distinctiveCoverage)} of their distinctive cards reach the build's pool at all.`;

const armHead = (baseName: string) =>
  `| Arm | Recovery | vs ${baseName}, points | Distinctive recovery | vs ${baseName}, points | Pairing-only | Pairing-carried | ` +
  `Well-played | vs ${baseName} | Well-played lost | Land error | Basic error | Role error | Curve error | Largest tag (deck) | Tag excess |`;
const binderHead = (baseName: string) => armHead(baseName).replace('| Land error', '| Staple intrusion | Donor cards | Land error');
/** A markdown table's rule line for a header line. */
const ruleFor = (head: string) =>
  `|${head
    .slice(1, -1)
    .split('|')
    .map(() => '---')
    .join('|')}|`;

function armTable(s: Summary, arms: readonly ArmDef[], baseId: string, baseName: string, binder: boolean): string[] {
  const head = binder ? binderHead(baseName) : armHead(baseName);
  return [
    head,
    ruleFor(head),
    ...arms.map(({ id, label }) => {
      const a = s.arms[id]!;
      const vs = (i: Interval) => (id === baseId ? '' : signed(i));
      const vsCount = (i: Interval) => (id === baseId ? '' : signedCount(i));
      const intrusion = binder ? `${a.stapleIntrusion.toFixed(1)} | ${a.donorIntrusion.toFixed(1)} | ` : '';
      return (
        `| ${label} | ${interval(a.recovery)} | ${vs(a.recoveryVsBase)} | ${interval(a.distinctive)} | ${vs(a.distinctiveVsBase)} | ` +
        `${a.pairingOnly.toFixed(1)} | ${a.pairingCarried.toFixed(1)} | ${a.wellPlayed.toFixed(1)} | ${vsCount(a.wellPlayedVsBase)} | ` +
        `${a.wellPlayedLost.toFixed(1)} | ${intrusion}` +
        `${a.landError.toFixed(1)} | ${a.basicError.toFixed(1)} | ${a.roleError.toFixed(2)} | ${a.curveError.toFixed(1)} | ` +
        `${a.tagLargest.toFixed(1)} (${a.tagDeckAtLargest.toFixed(1)}) | ${a.tagExcess.toFixed(1)} |`
      );
    }),
  ];
}

interface CollectionGrade {
  pairingOnly: number;
  pairingCarried: number;
  wellPlayed: number;
  wellPlayedLost: number;
  /** Mean over roles of the distance to the rounded target, and lands and basic lands off their targets. */
  roleError: number;
  landError: number;
  basicError: number;
  open: number;
  /** No deck to compare with: the curve and the largest tag against the same collection's base build (`curveError`, `tagConcentration`). */
  curveVsBase: number;
  tagLargest: number;
  tagExcessVsBase: number;
}

/** From the real collections, per arm: pairing-only cards against the base arm, and pairing-carried cards with that. */
interface RealCounts {
  pairingOnly: Record<string, Interval>;
  carried: Record<string, { mean: number; vsBase: Interval }>;
}

interface CollectionBuild {
  collection: string;
  ownsCommander: boolean;
  arms: Record<string, CollectionGrade>;
}

const collectionHead = (b: string) =>
  `| Arm | Pairing-only | vs ${b} | Pairing-carried | vs ${b} | Well-played | vs ${b} | Well-played lost | Role error | Land error | ` +
  `Basic error | Open slots | Curve vs ${b} | Largest tag | Tag excess vs ${b} |`;

/** The real-collection table, and each arm's counts against the base arm (null without a build) for the verdict and the pick. */
function collectionLines(
  builds: readonly CollectionBuild[],
  sizes: readonly number[],
  unsupported: number,
  file: CollectionsFile,
  arms: readonly ArmDef[],
  baseId: string,
  baseName: string,
  e: EvalConfig,
): { lines: string[]; counts: RealCounts | null } {
  const sorted = [...sizes].sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)] ?? 0;
  const lines = [
    '',
    '## Build from a collection: real collections',
    '',
    `${file.collections.length} real collections read ${file.takenAt.slice(0, 10)} (median ${median} cards; the owner's ManaBox export and hosted user ` +
      `collections under neutral names). Each builds, owned cards only, at bracket ${COLLECTION_BRACKET}, for up to ${COLLECTION_COMMANDERS} commanders drawn ` +
      `by seed among those with at least ${REBUILD_MIN_COMMANDER_DECKS} base decks whose add pool holds at least ${COLLECTION_MIN_OWNED} owned nonland cards. ` +
      `${builds.length} builds from ${new Set(builds.map((b) => b.collection)).size} collections; ${unsupported} collections support no commander. The ` +
      `collection owns the commander in ${builds.filter((b) => b.ownsCommander).length} of the builds.`,
    '',
    `No answer key: means per build, with 95% intervals over collections (each one's builds averaged first; ${e.bootstrapResamples} resamples) paired against ` +
      `${baseName}. Curve and tag columns compare with the same collection's ${baseName} build. Role error is the mean distance of ` +
      `each role from its rounded target; land and basic errors are the distance from the commander's land targets; open slots are those the collection ` +
      `left empty.`,
    '',
  ];
  if (builds.length === 0) return { lines: [...lines, 'No collection supports a commander: nothing to grade.'], counts: null };
  const avg = (id: string, pick: (g: CollectionGrade) => number) => mean(builds.map((b) => pick(b.arms[id]!)));
  // A collection's builds share its cards, so the interval resamples collections: each one's builds averaged first.
  const groups = new Map<string, CollectionBuild[]>();
  for (const b of builds) groups.set(b.collection, [...(groups.get(b.collection) ?? []), b]);
  const byCollection = [...groups.values()];
  const vsBase = (id: string, pick: (g: CollectionGrade) => number) =>
    bootstrapMean(
      byCollection.map((group) => mean(group.map((b) => pick(b.arms[id]!) - pick(b.arms[baseId]!)))),
      e.bootstrapResamples,
      e.seed,
    );
  const pairingOnly = Object.fromEntries(arms.map(({ id }) => [id, vsBase(id, (g) => g.pairingOnly)]));
  const carried = Object.fromEntries(
    arms.map(({ id }) => [id, { mean: avg(id, (g) => g.pairingCarried), vsBase: vsBase(id, (g) => g.pairingCarried) }]),
  );
  const head = collectionHead(baseName);
  lines.push(
    head,
    ruleFor(head),
    ...arms.map(({ id, label }) => {
      const vs = (i: Interval) => (id === baseId ? '' : signedCount(i));
      return (
        `| ${label} | ${avg(id, (g) => g.pairingOnly).toFixed(1)} | ${vs(pairingOnly[id]!)} | ` +
        `${carried[id]!.mean.toFixed(1)} | ${vs(carried[id]!.vsBase)} | ` +
        `${avg(id, (g) => g.wellPlayed).toFixed(1)} | ${vs(vsBase(id, (g) => g.wellPlayed))} | ` +
        `${avg(id, (g) => g.wellPlayedLost).toFixed(1)} | ${avg(id, (g) => g.roleError).toFixed(2)} | ` +
        `${avg(id, (g) => g.landError).toFixed(1)} | ${avg(id, (g) => g.basicError).toFixed(1)} | ${avg(id, (g) => g.open).toFixed(1)} | ` +
        `${avg(id, (g) => g.curveVsBase).toFixed(1)} | ${avg(id, (g) => g.tagLargest).toFixed(1)} | ${avg(id, (g) => g.tagExcessVsBase).toFixed(1)} |`
      );
    }),
  );
  return { lines, counts: { pairingOnly, carried } };
}
