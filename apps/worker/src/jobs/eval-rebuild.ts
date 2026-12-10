import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { Bracket, ScoreBreakdown, ScoreComponent } from '@mtg/core/contract';
import {
  ADD_POOL_SIZE,
  bootstrapMean,
  curveBucket,
  easeContext,
  neighbourIndex,
  type BuildHandoffPoint,
  type EaseModel,
  type NeighbourIndex,
  landTargets,
  roleTargetsFor,
  sample,
  seededRandom,
  type CardPlayRates,
  type EvalConfig,
  type Interval,
  type ScoringConfig,
} from '@mtg/core/scoring';
import type { BracketData } from '../lib/bracket-data';
import { DATA_DIR } from '../lib/config';
import { EasePool } from '../lib/ease-pool';
import { chooseCommanders, type CollectionsFile } from './eval-collections';
import {
  aggregate,
  buildFor,
  buildTraining,
  collectionPool,
  estimateDeck,
  gradeBuild,
  groupBy,
  isPlayerDeck,
  mean,
  nearCopies,
  pct,
  roleCounts,
  seedFor,
  setModel,
  startClock,
  timings,
  trainingPairs,
  type Built,
  type Data,
  type EvalDeck,
  type SetModel,
  type Settings,
} from './eval-holdout';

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
 * With a v4 row (`--ease-row`, T125 Task 6), two more arms build with the pair gate: v2 + EASE (the v4 row, the deck's EASE
 * score following the build's own picks; none on the first pick) and, when given, the v2 row refitted on the same rows
 * without EASE. Each is graded against T127's live setting of each mode (`LIVE_PICK`) by `easeVerdictFor`. EASE fits on
 * base decks only, each commander's own, with the graded deck's near copies downdated out.
 *
 * Handoff arms (`--handoffs`, T125 Task 6b) build with the mode's live scorer up to a point (the role quotas done, the card
 * types and curve bars too, or a count of nonland cards), then with the v4 row for the rest; the EASE context takes every
 * pick from the first. On the development half `chooseHandoff` picks each mode's point; the final half grades it once.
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
const DONOR_SALT = 'rebuild-donor';
/** Decks between progress lines. */
const PROGRESS_EVERY_DECKS = 100;

/** A card the commander's decks play at this smoothed rate or more is played (owner, 2026-12-06: 0.5%). */
export const PAIR_PLAYED_MIN = 0.005;
/** A card the commander's decks play at this smoothed rate or more is well played: losing it from v2's build costs the deck. */
export const WELL_PLAYED_MIN = 0.08;
/**
 * Recovery and distinctive recovery don't fall when their interval's lower bound against v2 is at most this far under 0:
 * half a point (the verdict rule, owner 2026-12-07).
 */
export const RECOVERY_FLOOR = 0.005;
/** A land, basic, role or curve error no worse than v2's by more than this (cards) keeps the deck's shape (the verdict rule). */
export const SHAPE_TOLERANCE = 0.2;
/** Commanders a real collection is built for: a few plans' worth without one collection outweighing the rest. */
export const COLLECTION_COMMANDERS = 5;
/** A collection supports a commander when its add pool holds this many owned nonland cards: most of a deck's 63 spells. */
export const COLLECTION_MIN_OWNED = 60;
/** The bracket a collection build asks for: no deck says one, and 3 is the bracket most decks sit at. */
const COLLECTION_BRACKET: Bracket = 3;
/** Commanders whose EASE models are fitted ahead of the one being built, per pool worker: keeps every worker busy. */
const EASE_LOOKAHEAD_PER_WORKER = 2;
const MS_PER_SECOND = 1000;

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

/** An arm's pair gate: none, or Build's own (`build.pairGatePlayedMin`) at `PAIR_PLAYED_MIN`. */
export type PairGate = 'none' | 'played';

/**
 * An arm's scoring: the row it builds with, its scorer named for both of Build's modes and its pair gate, so the arm
 * runs through `buildDeck`'s own choice as the app does once `app_config.scoring.build` says so.
 */
export function armScoring(scoring: ScoringConfig, scorer: 'learned' | 'blend', gate: PairGate): ScoringConfig {
  // A snapshot taken after go-live carries the live gate: an ungated arm drops it, or v2 is measured gated.
  const { pairGatePlayedMin: _liveGate, ...build } = scoring.build;
  return {
    ...scoring,
    build: {
      ...build,
      scorer: { collection: scorer, allCards: scorer },
      ...(gate === 'played' ? { pairGatePlayedMin: PAIR_PLAYED_MIN } : {}),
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

/** Cards v2's build holds at `WELL_PLAYED_MIN` commander rate or more that another build drops. */
export function wellPlayedLost(v2: Iterable<number>, built: ReadonlySet<number>, played: (id: number) => number): number {
  let lost = 0;
  for (const id of v2) if (played(id) >= WELL_PLAYED_MIN && !built.has(id)) lost++;
  return lost;
}

// ---------------------------------------------------------------------------------------------------------------------
// The verdict rule (pure, tested; frozen before the final half, T127)

/** An interval rises when its lower bound is above 0, and falls when its upper bound is below 0. */
const rises = (i: Interval) => i.low > 0;
const falls = (i: Interval) => i.high < 0;
/** Doesn't fall: the lower bound at most `RECOVERY_FLOOR` under 0. */
const holds = (i: Interval) => i.low >= -RECOVERY_FLOOR;

/** One arm's evidence against v2 in one mode. */
export interface ArmEvidence {
  recoveryVsV2: Interval;
  distinctiveVsV2: Interval;
  /** Each error's mean minus v2's mean, in cards. */
  shapeVsV2: { land: number; basic: number; role: number; curve: number };
  /** Pairing-only cards per build against v2; null outside the collection mode. */
  pairingOnlyVsV2: Interval | null;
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
  if (!rises(blend.recoveryVsV2)) blendFails.push('recovery does not rise');
  if (!holds(blend.distinctiveVsV2)) blendFails.push('distinctive recovery falls');
  for (const [name, diff] of Object.entries(blend.shapeVsV2))
    if (diff > SHAPE_TOLERANCE) blendFails.push(`${name} error worse by ${diff.toFixed(2)}`);
  if (collections && (blend.pairingOnlyVsV2 === null || rises(blend.pairingOnlyVsV2))) blendFails.push('pairing-only cards rise');
  if (blendFails.length === 0) return { pick: 'blend+gate', reasons: ['blend + gate passes every condition'] };
  const reasons = [`blend + gate: ${blendFails.join('; ')}`];
  const gateFails: string[] = [];
  if (!holds(gate.recoveryVsV2)) gateFails.push('recovery falls');
  if (collections && (gate.pairingOnlyVsV2 === null || !falls(gate.pairingOnlyVsV2))) gateFails.push('pairing-only cards do not fall');
  if (gateFails.length === 0) return { pick: 'v2+gate', reasons: [...reasons, 'v2 + gate passes every condition'] };
  return { pick: 'v2', reasons: [...reasons, `v2 + gate: ${gateFails.join('; ')}`] };
}

/** One extra arm's evidence against a mode's live setting: paired intervals, and each shape error's mean difference. */
export interface LiveEvidence {
  recovery: Interval;
  distinctive: Interval;
  pairingOnly: Interval;
  shape: { land: number; basic: number; role: number; curve: number };
}

export type EaseOutcome = 'beats' | 'ties' | 'loses';

/**
 * The EASE rule (T125 Task 6, frozen before the final half), per mode against its live setting. A guard failed loses:
 * distinctive recovery falls (lower bound more than `RECOVERY_FLOOR` under 0), pairing-only cards rise (drift: lower bound
 * above 0), or a land, basic, role or curve error worse by more than `SHAPE_TOLERANCE`. Past the guards, recovery that
 * rises beats, recovery that falls loses, and anything else ties.
 */
export function easeVerdictFor(v: LiveEvidence): { outcome: EaseOutcome; reasons: string[] } {
  const guards: string[] = [];
  if (!holds(v.distinctive)) guards.push('distinctive recovery falls');
  if (rises(v.pairingOnly)) guards.push('pairing-only cards rise');
  for (const [name, diff] of Object.entries(v.shape)) if (diff > SHAPE_TOLERANCE) guards.push(`${name} error worse by ${diff.toFixed(2)}`);
  if (guards.length > 0) return { outcome: 'loses', reasons: guards };
  if (rises(v.recovery)) return { outcome: 'beats', reasons: ['recovery rises, every guard holds'] };
  if (falls(v.recovery)) return { outcome: 'loses', reasons: ['recovery falls'] };
  return { outcome: 'ties', reasons: ['recovery neither rises nor falls, every guard holds'] };
}

/** A handoff point as the command line names it: 'roles', 'bands', or a count of nonland cards. */
export type HandoffName = 'roles' | 'bands' | number;

/** Reads a handoff point from the command line ('roles', 'bands' or a whole number of nonland cards). */
export function parseHandoff(text: string): HandoffName {
  const t = text.trim();
  if (t === 'roles' || t === 'bands') return t;
  const n = Number(t);
  if (!Number.isInteger(n) || n <= 0) throw new Error(`eval:ranker --handoffs: "${text}" is not roles, bands or a count of nonland cards.`);
  return n;
}

const handoffPointOf = (name: HandoffName): BuildHandoffPoint => (typeof name === 'number' ? { nonland: name } : name);

const OUTCOME_ORDER: Record<EaseOutcome, number> = { beats: 0, ties: 1, loses: 2 };

/**
 * The development half's choice of handoff point for one mode (T125 Task 6b): the best outcome under `easeVerdictFor`
 * (beats, then ties, then loses), then the higher recovery against the live setting, then the earlier listed point.
 */
export function chooseHandoff<T extends { outcome: EaseOutcome; recovery: Interval }>(candidates: readonly T[]): T | null {
  let best: T | null = null;
  for (const c of candidates)
    if (
      !best ||
      OUTCOME_ORDER[c.outcome] < OUTCOME_ORDER[best.outcome] ||
      (c.outcome === best.outcome && c.recovery.mean > best.recovery.mean)
    )
      best = c;
  return best;
}

// ---------------------------------------------------------------------------------------------------------------------
// The run

export interface LeverArm {
  id: BuildPick;
  label: string;
  scorer: 'learned' | 'blend';
  gate: PairGate;
}

/** The three arms frozen for the final half (T127, Task 2), in report order; the contrarian control follows them in the binder pass. */
export const LEVER_ARMS: readonly LeverArm[] = [
  { id: 'v2', label: 'v2 (learned row)', scorer: 'learned', gate: 'none' },
  { id: 'v2+gate', label: 'v2 + gate', scorer: 'learned', gate: 'played' },
  { id: 'blend+gate', label: 'blend + gate', scorer: 'blend', gate: 'played' },
];

interface ArmDef {
  id: string;
  label: string;
}

const CONTRARIAN: ArmDef = { id: 'contrarian', label: 'contrarian control' };

/** The arms a v4 row adds (T125 Task 6): learned, gated, each with its own row. */
interface RowArm extends ArmDef {
  row: 'ease' | 'refit';
}
const EASE_ARM: RowArm = { id: 'v2+ease+gate', label: 'v2 + EASE + gate', row: 'ease' };
const REFIT_ARM: RowArm = { id: 'refit+gate', label: 'v2 refit + gate (no EASE)', row: 'refit' };

/** A handoff arm (T125 Task 6b): the mode's live scorer up to `point`, the v4 row (+ gate) after it. */
interface HandoffArm extends ArmDef {
  point: HandoffName;
}
const handoffLabel = (point: HandoffName) =>
  point === 'roles'
    ? 'live, then v4 after the role quotas'
    : point === 'bands'
      ? 'live, then v4 after roles and bands'
      : `live, then v4 from ${point} nonland cards`;
const handoffArm = (point: HandoffName): HandoffArm => ({ id: `handoff:${point}`, label: handoffLabel(point), point });

/** Build's two modes, as the rebuild test grades them. */
type Mode = 'collection' | 'allCards';
/** T127's live Build setting per mode (`app_config.scoring.build` since 2026-12-08): the EASE arms' reference. */
export const LIVE_PICK: Record<Mode, BuildPick> = { collection: 'blend+gate', allCards: 'v2+gate' };
const MODE_TITLE: Record<Mode, string> = { collection: 'Build from a collection', allCards: 'Build from all cards' };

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
  /** Pairing-only cards, and well-played cards of v2's build dropped. */
  pairingOnly: number;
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
interface CommanderWorld {
  commanderIds: readonly number[];
  set: SetModel;
  /** The smoothed commander rate the gate and diagnostics read. */
  played: (id: number) => number;
}

/** The diagnostics one build gets beside its grade. */
function leverCounts(built: Built, v2: Built, world: CommanderWorld, isNonland: (id: number) => boolean) {
  let pairingOnly = 0;
  for (const [id, score] of built.scores ?? []) if (isPairingOnly(score, world.played(id))) pairingOnly++;
  return { pairingOnly, wellPlayedLost: wellPlayedLost([...v2.nonbasic].filter(isNonland), built.nonbasic, world.played) };
}

export interface RebuildInput {
  data: Data;
  brackets: BracketData;
  base: readonly EvalDeck[];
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
  /**
   * The v4 row's scoring (v2 + EASE, `--ease-row`), and optionally the v2 row refitted beside it without EASE
   * (`--refit-row`): each adds a gated arm. EASE's fit settings come from the v4 row.
   */
  easeScoring?: ScoringConfig | null;
  refitScoring?: ScoringConfig | null;
  /** Training decks within this Jaccard of a graded deck are downdated out of its EASE model. */
  nearDuplicate: number;
  /** Handoff points (T125 Task 6b), each an arm in both modes; needs the v4 row. */
  handoffs?: readonly HandoffName[];
  /** The point the development half chose per mode (`--handoff-pick`): the final half's verdict reads it. */
  handoffPick?: Partial<Record<'collection' | 'allCards', HandoffName>> | null;
}

/** Runs the rebuild test and writes `rebuild-<time>.md` under MTG_DATA_DIR/reports; returns the report's path. */
export async function runRebuild(input: RebuildInput): Promise<string> {
  // EASE's worker pool keeps the process alive until it is closed, error or not.
  const pool = input.easeScoring ? new EasePool() : null;
  try {
    return await rebuild(input, pool);
  } finally {
    await pool?.close();
  }
}

async function rebuild(input: RebuildInput, pool: EasePool | null): Promise<string> {
  const { data, brackets, base, heldOut, settings } = input;
  const e = settings.eval;
  const clock = startClock();
  const learnedSettings: Settings = { ...settings, scoring: input.learnedScoring };
  const isNonland = (id: number) => data.nonland.has(id);
  const roleTags = new Set(data.roleTargets.map((t) => t.roleId));
  const roleIndexes = new Set(input.tagIds.flatMap((id, i) => (roleTags.has(id) ? [i] : [])));
  const tagsOf = (id: number) => (input.cardTags.get(id) ?? []).filter((t) => !roleIndexes.has(t));
  const manaValue = (id: number) => data.cards.get(id)?.summary.manaValue ?? 0;

  const training = clock.time('rates', () => buildTraining(aggregate(base, data, brackets), data));
  const trainingDecks = groupBy(base, (d) => d.key);
  training.pairs = clock.time('pairs', () => trainingPairs(base, trainingDecks, data, settings.pairs));
  const eligible = heldOut.filter((d) => (trainingDecks.get(d.key)?.length ?? 0) >= REBUILD_MIN_COMMANDER_DECKS);
  const graded = sample(eligible, input.decks ?? REBUILD_DECKS, seededRandom(seedFor(e.seed, SAMPLE_SALT, 'graded')));
  const donors = donorIndex(base);
  console.log(`eval:ranker --rebuild: ${graded.length} decks graded of ${eligible.length} eligible (${heldOut.length} held out).`);

  const worldOf = (commanderIds: readonly number[]): CommanderWorld => {
    const set = setModel(commanderIds, training, settings, data);
    return { commanderIds, set, played: (id) => playedRateOf(set.rates(id)) };
  };

  /** One arm's build for a commander: from `owned` only, or from every card without it. */
  const buildArm = (arm: LeverArm, world: CommanderWorld, owned: ReadonlySet<number> | undefined, bracket: Bracket, month: string) =>
    buildFor(
      world.commanderIds,
      bracket,
      world.set,
      { ...learnedSettings, scoring: armScoring(learnedSettings.scoring, arm.scorer, arm.gate) },
      data,
      brackets,
      month,
      owned,
    );

  // The v4 row's arms: the row each builds with, and EASE's fit from the v4 row's own settings.
  const rowArms: { arm: RowArm; scoring: ScoringConfig }[] = [
    ...(input.easeScoring ? [{ arm: EASE_ARM, scoring: armScoring(input.easeScoring, 'learned', 'played') }] : []),
    ...(input.refitScoring ? [{ arm: REFIT_ARM, scoring: armScoring(input.refitScoring, 'learned', 'played') }] : []),
  ];
  const v4 = input.easeScoring?.learned;
  if (input.easeScoring && v4?.version !== 4) throw new Error('eval:ranker --ease-row: the row is not a version 4 (v2 + EASE) row.');
  if (input.refitScoring && input.refitScoring.learned?.version !== 2)
    throw new Error('eval:ranker --refit-row: the row is not a version 2 row.');
  const easeParams = v4?.version === 4 ? v4.ease : null;
  /** A commander's own EASE model over its base decks; null without a v4 row or under the row's deck floor. */
  const fitEaseFor = (key: string): Promise<EaseModel | null> => {
    const decks = trainingDecks.get(key) ?? [];
    if (!pool || !easeParams || decks.length < easeParams.minDecks) return Promise.resolve(null);
    return pool.fit(
      decks.map((d) => d.cardIds),
      { lambdaShare: easeParams.ridgeShare, minSupport: easeParams.minSupport, maxItems: easeParams.maxItems },
    );
  };
  /** A row arm's build; the EASE context is new for every build, since it follows that build's picks. */
  const buildRowArm = (
    a: (typeof rowArms)[number],
    world: CommanderWorld,
    owned: ReadonlySet<number> | undefined,
    bracket: Bracket,
    month: string,
    ease: { model: EaseModel | null; removed: readonly (readonly number[])[] },
  ) =>
    buildFor(world.commanderIds, bracket, world.set, { ...learnedSettings, scoring: a.scoring }, data, brackets, month, owned, {
      ease: a.arm.row === 'ease' ? easeContext(ease.model, null, ease.removed) : null,
    });
  // The handoff arms: the mode's live scorer (its scorer and the gate), then the v4 row.
  const handoffArms = (input.handoffs ?? []).map(handoffArm);
  if (handoffArms.length > 0 && v4?.version !== 4) throw new Error('eval:ranker --handoffs needs --ease-row (the v4 row).');
  for (const [mode, point] of Object.entries(input.handoffPick ?? {}))
    if (!handoffArms.some((a) => a.point === point))
      throw new Error(`eval:ranker --handoff-pick: ${mode}'s point ${point} is not in --handoffs.`);
  const liveScorer = (mode: Mode) => LEVER_ARMS.find((a) => a.id === LIVE_PICK[mode])!.scorer;
  const buildHandoffArm = (
    arm: HandoffArm,
    mode: Mode,
    world: CommanderWorld,
    owned: ReadonlySet<number> | undefined,
    bracket: Bracket,
    month: string,
    ease: { model: EaseModel | null; removed: readonly (readonly number[])[] },
  ) =>
    buildFor(
      world.commanderIds,
      bracket,
      world.set,
      { ...learnedSettings, scoring: armScoring(learnedSettings.scoring, liveScorer(mode), 'played') },
      data,
      brackets,
      month,
      owned,
      { ease: easeContext(ease.model, null, ease.removed), handoff: v4 ? { at: handoffPointOf(arm.point), learned: v4 } : null },
    );
  let easeModels = 0;
  let nearCopiesRemoved = 0;

  const rows: Record<Mode, DeckRow[]> = { collection: [], allCards: [] };
  const groups = [...groupBy(graded, (d) => d.key)];
  const lookahead = Math.max(1, (pool?.size ?? 0) * EASE_LOOKAHEAD_PER_WORKER);
  const fitting = new Map<string, Promise<EaseModel | null>>();
  const buildsFrom = performance.now();
  {
    for (let k = 0; k < groups.length; k++) {
      for (let ahead = k; ahead < Math.min(groups.length, k + lookahead); ahead++) {
        const next = groups[ahead]![0];
        if (!fitting.has(next)) fitting.set(next, fitEaseFor(next));
      }
      const [key, group] = groups[k]!;
      const easeModel = await fitting.get(key)!;
      fitting.delete(key);
      if (easeModel) easeModels++;
      // The graded decks' near copies among the commander's base decks, which EASE takes back out per deck.
      const copiesIndex: NeighbourIndex | null = easeModel ? neighbourIndex((trainingDecks.get(key) ?? []).map((d) => d.cardIds)) : null;
      const world = worldOf(group[0]?.commanderIds ?? []);
      const rate = (id: number) => commanderRateOf(world.set.rates(id));
      const staples = world.set.colours.filter(isNonland).slice(0, BINDER_STAPLES);

      for (const deck of group) {
        const nonland = deck.cardIds.filter(isNonland);
        if (nonland.length === 0) continue;
        const distinctive = distinctiveCards(nonland, rate);
        const drawn = drawDonors(deck, donors, BINDER_DONOR_DECKS, e.seed);
        const binder = binderFor(deck, drawn, staples, isNonland);
        const bracket = estimateDeck(deck, data, brackets);
        const own = new Set(deck.cardIds);
        const removed = copiesIndex ? nearCopies(copiesIndex, deck.cardIds, input.nearDuplicate) : [];
        nearCopiesRemoved += removed.length;
        const grade = (built: Built, v2: Built): ArmGrade => {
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
            ...leverCounts(built, v2, world, isNonland),
          };
        };

        for (const mode of ['collection', 'allCards'] as const) {
          const owned = mode === 'collection' ? binder.collection : undefined;
          const results = new Map(LEVER_ARMS.map((arm) => [arm.id, buildArm(arm, world, owned, bracket, deck.month)] as const));
          const v2 = results.get('v2')!;
          const grades: Record<string, ArmGrade> = {};
          for (const arm of LEVER_ARMS) grades[arm.id] = grade(results.get(arm.id)!, v2);
          for (const a of rowArms)
            grades[a.arm.id] = grade(buildRowArm(a, world, owned, bracket, deck.month, { model: easeModel, removed }), v2);
          for (const arm of handoffArms)
            grades[arm.id] = grade(buildHandoffArm(arm, mode, world, owned, bracket, deck.month, { model: easeModel, removed }), v2);
          if (mode === 'collection') {
            // The control takes v2's pool and v2's lands, and as many nonland cards as v2 built, lowest commander rate first.
            const v2Lands = [...v2.nonbasic].filter((id) => !isNonland(id));
            const contrarianCards = [...contrarianPick(v2.poolIds, rate, isNonland, v2.nonbasic.size - v2Lands.length), ...v2Lands];
            grades[CONTRARIAN.id] = grade(
              {
                poolIds: v2.poolIds,
                nonbasic: new Set(contrarianCards),
                lands: v2.lands,
                basics: v2.basics,
                roles: roleCounts(contrarianCards, data),
              },
              v2,
            );
          }
          const pool = new Set(v2.poolIds);
          const reached = (ids: readonly number[]) => ids.filter((id) => pool.has(id)).length / ids.length;
          rows[mode].push({
            id: deck.id,
            key,
            typicality: typicality(nonland, rate),
            donors: drawn.length,
            coverage: reached(nonland),
            distinctiveCoverage: distinctive.length > 0 ? reached(distinctive) : null,
            arms: grades,
          });
        }
        const done = rows.collection.length;
        if (done % PROGRESS_EVERY_DECKS === 0) console.log(`eval:ranker --rebuild: ${done} of ${graded.length} decks built.`);
      }
    }
  }
  clock.ms.builds = (clock.ms.builds ?? 0) + performance.now() - buildsFrom;

  const binderRows = rows.collection;
  const minority = minorityDecks(binderRows);
  const cut = Math.max(...binderRows.filter((r) => minority.has(r.id)).map((r) => r.typicality));
  const extraArms: ArmDef[] = [...rowArms.map((a) => a.arm), ...handoffArms];
  const binderArms: ArmDef[] = [...LEVER_ARMS, ...extraArms, CONTRARIAN];
  const cardArms: ArmDef[] = [...LEVER_ARMS, ...extraArms];
  const summaries = {
    collection: summarize(binderRows, binderArms, e),
    allCards: summarize(rows.allCards, cardArms, e),
  };
  const control = summaries.collection.arms[CONTRARIAN.id]!.recovery.mean;
  const v2Recovery = summaries.collection.arms.v2!.recovery.mean;
  const valid = control < v2Recovery;
  const half = input.final ? 'final' : 'development';
  const lines = [
    '# Rebuild test: Build scorer per mode',
    '',
    valid
      ? `**Valid:** in the binder pass the contrarian control keeps ${pct(control)} of the decks' nonland cards, below v2's ${pct(v2Recovery)}.`
      : `**Invalid:** in the binder pass the contrarian control keeps ${pct(control)} of the decks' nonland cards, not below v2's ${pct(v2Recovery)}. Fix the binder before reading anything else.`,
    '',
    `${input.describe} Graded: ${binderRows.length} held-out player decks of the ${half} half whose commander has at least ` +
      `${REBUILD_MIN_COMMANDER_DECKS} base decks (${eligible.length} eligible, sampled by seed), ${new Set(binderRows.map((r) => r.key)).size} commanders. EDHREC off.`,
    '',
    `Three arms, frozen before the final half: v2 (the snapshot's learned row), v2 + gate, and blend + gate (the hand-weighted blend, no learned ` +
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
      `resamples over commanders, paired against v2.`,
    '',
    `Land and basic errors count lands off the deck's; role error is the mean distance per role from the deck's count; curve error counts the nonland ` +
      `cards out of place by mana value (half the summed difference per bucket). *Pairing-only*: built nonland cards under ${pct(PAIR_PLAYED_MIN)} ` +
      `commander rate whose score at the pick owes more to the pair part than the play-rate part. *Well-played lost*: cards at ${pct(WELL_PLAYED_MIN)} ` +
      `commander rate or more in v2's build that the arm's build drops. In the binder pass, staple intrusion and donor cards count built nonland cards ` +
      `from the binder's staples and donors that the deck doesn't run; the contrarian control takes v2's pool and ranks its nonland cards by lowest ` +
      `commander rate first, as many as v2 built, keeping v2's lands.`,
  ];
  for (const mode of ['collection', 'allCards'] as const) {
    const modeRows = rows[mode];
    const arms = mode === 'collection' ? binderArms : cardArms;
    const groups = [
      {
        title: 'minority decks',
        rows: modeRows.filter((r) => minority.has(r.id)),
        s: summarize(
          modeRows.filter((r) => minority.has(r.id)),
          arms,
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
        ...armTable(g.s, arms, mode === 'collection'),
      );
  }

  let realPairingOnly: Record<string, Interval> | null = null;
  let realPairingOnlyVs: ((id: string, reference: string) => Interval) | null = null;
  if (input.collections) {
    const collections = input.collections;
    const month = heldOut.reduce((latest, d) => (d.month > latest ? d.month : latest), '');
    const from = performance.now();
    const pass = await collectionPass(collections, month);
    clock.ms.collections = (clock.ms.collections ?? 0) + performance.now() - from;
    lines.push(...pass.lines);
    realPairingOnly = pass.pairingOnly;
    realPairingOnlyVs = pass.pairingOnlyVs;
  }

  const evidence = (mode: Mode, id: BuildPick): ArmEvidence => {
    const a = summaries[mode].arms[id]!;
    const v2 = summaries[mode].arms.v2!;
    return {
      recoveryVsV2: a.recoveryVsV2,
      distinctiveVsV2: a.distinctiveVsV2,
      shapeVsV2: {
        land: a.landError - v2.landError,
        basic: a.basicError - v2.basicError,
        role: a.roleError - v2.roleError,
        curve: a.curveError - v2.curveError,
      },
      pairingOnlyVsV2: mode === 'collection' ? (realPairingOnly?.[id] ?? a.pairingOnlyVsV2) : null,
    };
  };
  lines.push(
    '',
    `## Verdict (${half} half${input.final ? '' : ': a preview; the final half decides'})`,
    '',
    `The rule, per mode, against v2, frozen before the final half. **Blend + gate** switches in when recovery rises (its interval's lower bound above 0), ` +
      `distinctive recovery doesn't fall (lower bound at least ${(RECOVERY_FLOOR * 100).toFixed(1)} points under 0), and the land, basic, role and curve ` +
      `errors are each no worse than v2's by more than ${SHAPE_TOLERANCE}; from a collection, pairing-only cards also don't rise. Otherwise **v2 + gate** ` +
      `switches in when recovery doesn't fall and, from a collection, pairing-only cards fall (the interval's upper bound below 0). Otherwise the mode ` +
      `stays on **v2**. All graded decks; pairing-only cards from a collection read the real collections${realPairingOnly ? '' : ' (none given: the binder pass)'}.`,
    '',
  );
  for (const mode of ['collection', 'allCards'] as const) {
    const verdict = verdictFor(evidence(mode, 'blend+gate'), evidence(mode, 'v2+gate'), mode === 'collection');
    const label = LEVER_ARMS.find((a) => a.id === verdict.pick)!.label;
    lines.push(`- **${MODE_TITLE[mode]}: ${label}.** ${verdict.reasons.join('. ')}.`);
  }
  if (extraArms.length > 0) lines.push(...easeSection());
  lines.push('', `Time: ${timings(clock.ms)}.`, '');
  const report = lines.join('\n');
  const dir = path.join(DATA_DIR, 'reports');
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `rebuild-${new Date().toISOString().replace(/[:.]/g, '-')}.md`);
  writeFileSync(file, report);
  console.log(report);
  return file;

  /**
   * The collection pass: each real collection builds, owned cards only, for up to `COLLECTION_COMMANDERS` commanders it
   * supports, under every arm. No answer key: the counts say how each arm moves on pairing-only cards, well-played cards
   * lost and the deck's shape.
   */
  async function collectionPass(
    file: CollectionsFile,
    month: string,
  ): Promise<{
    lines: string[];
    pairingOnly: Record<string, Interval> | null;
    pairingOnlyVs: ((id: string, reference: string) => Interval) | null;
  }> {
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
    const builds: CollectionBuild[] = [];
    const sizes: number[] = [];
    let unsupported = 0;
    for (const collection of file.collections) {
      const owned = new Set(collection.cardIds);
      sizes.push(owned.size);
      const supports = (key: string) => {
        const { ordered, colours } = listsOf(key);
        const pool = collectionPool(ordered, colours, owned, new Set(firstDeck(key).commanderIds), ADD_POOL_SIZE);
        return pool.filter(isNonland).length >= COLLECTION_MIN_OWNED;
      };
      const chosen = chooseCommanders(keys, supports, COLLECTION_COMMANDERS, e.seed, collection.name);
      if (chosen.length === 0) unsupported++;
      // No graded deck here, so nothing to downdate: each commander's model over its base decks, fitted side by side.
      const models = new Map(await Promise.all(chosen.map(async (key) => [key, await fitEaseFor(key)] as const)));
      for (const key of chosen) {
        const deck = firstDeck(key);
        const world = worldOf(deck.commanderIds);
        const targets = roleTargetsFor(data.roleTargets, world.set.corpus, settings.scoring.skeleton.edhrecPrior);
        const land = landTargets(world.set.corpus, world.set.mask, settings.scoring);
        const results = new Map<string, Built>(
          LEVER_ARMS.map((arm) => [arm.id, buildArm(arm, world, owned, COLLECTION_BRACKET, month)] as const),
        );
        for (const a of rowArms)
          results.set(a.arm.id, buildRowArm(a, world, owned, COLLECTION_BRACKET, month, { model: models.get(key) ?? null, removed: [] }));
        for (const arm of handoffArms)
          results.set(
            arm.id,
            buildHandoffArm(arm, 'collection', world, owned, COLLECTION_BRACKET, month, { model: models.get(key) ?? null, removed: [] }),
          );
        const v2 = results.get('v2')!;
        const v2Nonland = [...v2.nonbasic].filter(isNonland);
        const grades: Record<string, CollectionGrade> = {};
        for (const arm of [...LEVER_ARMS, ...extraArms]) {
          const built = results.get(arm.id)!;
          const builtNonland = [...built.nonbasic].filter(isNonland);
          const tags = tagConcentration(builtNonland, v2Nonland, tagsOf);
          grades[arm.id] = {
            ...leverCounts(built, v2, world, isNonland),
            roleError: mean(targets.map((t) => Math.abs((built.roles.get(t.roleId) ?? 0) - Math.round(t.target)))),
            landError: Math.abs(built.lands - land.lands),
            basicError: Math.abs(built.basics - land.basics),
            open: built.open ?? 0,
            curveVsV2: curveError(builtNonland, v2Nonland, manaValue),
            tagLargest: tags.largest,
            tagExcessVsV2: tags.excess,
          };
        }
        builds.push({ collection: collection.name, ownsCommander: deck.commanderIds.every((id) => owned.has(id)), arms: grades });
      }
      console.log(`eval:ranker --rebuild: collection ${collection.name}, ${chosen.length} commanders built.`);
    }
    return collectionLines(builds, sizes, unsupported, file, e, [...LEVER_ARMS, ...extraArms]);
  }

  /** The EASE arms against each mode's live setting, on all graded decks and the minority quarter, and the verdicts. */
  function easeSection(): string[] {
    const out = [
      '',
      `## EASE in Build (T125 Task 6, ${half} half${input.final ? '' : ': a preview; the final half decides'})`,
      '',
      `"${EASE_ARM.label}" builds with the v4 row (${v4?.fittedOn ?? 'no fit note'}): v2's features plus the deck's EASE score, ` +
        `which follows the build's own picks (the first pick has none and reads the fit's mean). EASE is each commander's own model over its base ` +
        `decks (ridge ${easeParams?.ridgeShare} of its decks, at most ${easeParams?.maxItems} cards, min support ${easeParams?.minSupport}); ` +
        `${easeModels} models, ${nearCopiesRemoved} near copies of graded decks (Jaccard ${input.nearDuplicate}) downdated out` +
        `${pool ? `, ${Math.round(pool.busyMs / MS_PER_SECOND)} s inverting over ${pool.size} workers` : ''}. ` +
        (input.refitScoring
          ? `"${REFIT_ARM.label}" is the v2 row fitted on the same rows without EASE (${input.refitScoring.learned?.fittedOn ?? 'no fit note'}), so the ` +
            `gap between the two is EASE's alone. `
          : '') +
        `Every arm keeps the pair gate. Each mode is graded against T127's live setting: ${MODE_TITLE.collection.toLowerCase()} ` +
        `"${LEVER_ARMS.find((a) => a.id === LIVE_PICK.collection)!.label}", ${MODE_TITLE.allCards.toLowerCase()} ` +
        `"${LEVER_ARMS.find((a) => a.id === LIVE_PICK.allCards)!.label}". Points and counts are paired over commanders; shape columns are mean differences in cards.`,
      '',
      `The rule, frozen before the final half (\`easeVerdictFor\`): an arm **loses** when distinctive recovery falls (lower bound more than ` +
        `${(RECOVERY_FLOOR * 100).toFixed(1)} points under 0), pairing-only cards rise (lower bound above 0: drift), or a land, basic, role or curve error ` +
        `is worse by more than ${SHAPE_TOLERANCE}; past those guards it **beats** the live setting when recovery rises (lower bound above 0), **loses** when ` +
        `recovery falls, and otherwise **ties**. Pairing-only cards from a collection read the real collections${realPairingOnlyVs ? '' : ' (none given: the binder pass)'}.`,
    ];
    for (const mode of ['collection', 'allCards'] as const) {
      const live = LIVE_PICK[mode];
      const modeRows = rows[mode];
      const head =
        '| Arm | Decks | Recovery vs live, points | Distinctive vs live, points | Pairing-only vs live | ' +
        (mode === 'collection' ? 'Staple intrusion vs live | ' : '') +
        'Land | Basic | Role | Curve |';
      out.push('', `### ${MODE_TITLE[mode]}: against ${LEVER_ARMS.find((a) => a.id === live)!.label}`, '', head, ruleFor(head));
      for (const [title, subset] of [
        ['all graded', modeRows],
        ['minority', modeRows.filter((r) => minority.has(r.id))],
      ] as const)
        for (const arm of extraArms) {
          const v = versus(subset, arm.id, live, e);
          out.push(
            `| ${arm.label} (${title}) | ${subset.length} | ${signed(v.recovery)} | ${signed(v.distinctive)} | ${signedCount(v.pairingOnly)} | ` +
              (mode === 'collection' ? `${signedCount(v.stapleIntrusion)} | ` : '') +
              `${fixed(v.shape.land)} | ${fixed(v.shape.basic)} | ${fixed(v.shape.role)} | ${fixed(v.shape.curve)} |`,
          );
        }
      if (mode === 'collection' && realPairingOnlyVs)
        out.push(
          '',
          `Real collections, pairing-only cards per build against ${LEVER_ARMS.find((a) => a.id === live)!.label}: ` +
            extraArms.map((arm) => `${arm.label} ${signedCount(realPairingOnlyVs!(arm.id, live))}`).join('; ') +
            '.',
        );
    }
    out.push('', '### EASE verdict per mode', '');
    const verdictOf = (mode: Mode, id: string) => {
      const live = LIVE_PICK[mode];
      const v = versus(rows[mode], id, live, e);
      const pairingOnly = mode === 'collection' && realPairingOnlyVs ? realPairingOnlyVs(id, live) : v.pairingOnly;
      return { recovery: v.recovery, ...easeVerdictFor({ recovery: v.recovery, distinctive: v.distinctive, pairingOnly, shape: v.shape }) };
    };
    for (const mode of ['collection', 'allCards'] as const)
      for (const arm of extraArms) {
        const verdict = verdictOf(mode, arm.id);
        out.push(`- **${MODE_TITLE[mode]}, ${arm.label}: ${verdict.outcome} the live setting.** ${verdict.reasons.join('; ')}.`);
      }
    if (handoffArms.length > 0) out.push(...handoffChoice(verdictOf));
    return out;
  }

  /**
   * The handoff point per mode: on the development half the one `chooseHandoff` picks; on the final half the one the
   * development half chose (`--handoff-pick`), graded once.
   */
  function handoffChoice(verdictOf: (mode: Mode, id: string) => { outcome: EaseOutcome; reasons: string[]; recovery: Interval }): string[] {
    const out = [
      '',
      '### Handoff point per mode (T125 Task 6b)',
      '',
      `Handoff arms build with the mode's live scorer (${MODE_TITLE.collection.toLowerCase()}: ${LEVER_ARMS.find((a) => a.id === LIVE_PICK.collection)!.label}; ` +
        `${MODE_TITLE.allCards.toLowerCase()}: ${LEVER_ARMS.find((a) => a.id === LIVE_PICK.allCards)!.label}) up to the point, then with the v4 row and the ` +
        `gate; the EASE context takes every pick from the first. The rebuild test builds without Deck stats' targets, so it has no card type or curve ` +
        `phases: "after roles and bands" is the same build as "after the role quotas". The development half picks the point by outcome (beats, ties, ` +
        `loses), then recovery against the live setting; the final half grades only that point.`,
      '',
    ];
    for (const mode of ['collection', 'allCards'] as const) {
      const picked = input.handoffPick?.[mode];
      if (input.final && picked !== undefined) {
        const arm = handoffArms.find((a) => a.point === picked)!;
        const v = verdictOf(mode, arm.id);
        out.push(
          `- **${MODE_TITLE[mode]}: ${arm.label} (chosen on the development half) ${v.outcome} the live setting.** ${v.reasons.join('; ')}.`,
        );
        continue;
      }
      const chosen = chooseHandoff(handoffArms.map((arm) => ({ arm, ...verdictOf(mode, arm.id) })));
      if (chosen)
        out.push(
          `- **${MODE_TITLE[mode]}: ${chosen.arm.label}** (${chosen.outcome}, recovery ${signed(chosen.recovery)} points against the live setting)` +
            `${input.final ? ': no --handoff-pick given, so this is chosen on the final half itself and decides nothing' : ''}.`,
        );
    }
    return out;
  }
}

/** One arm against another on the same decks: paired intervals over commanders, and the shape errors' mean differences. */
function versus(rows: readonly DeckRow[], id: string, reference: string, e: EvalConfig) {
  const diff = (pick: (g: ArmGrade) => number | null) => overCommanders(rows, (r) => minus(pick(r.arms[id]!), pick(r.arms[reference]!)), e);
  return {
    recovery: diff((g) => g.recovery),
    distinctive: diff((g) => g.distinctive),
    pairingOnly: diff((g) => g.pairingOnly),
    stapleIntrusion: diff((g) => g.stapleIntrusion),
    shape: {
      land: diff((g) => g.landError).mean,
      basic: diff((g) => g.basicError).mean,
      role: diff((g) => g.roleError).mean,
      curve: diff((g) => g.curveError).mean,
    },
  };
}

const fixed = (n: number) => `${n >= 0 ? '+' : ''}${n.toFixed(2)}`;

// ---------------------------------------------------------------------------------------------------------------------
// The report

interface ArmSummary {
  recovery: Interval;
  recoveryVsV2: Interval;
  distinctive: Interval;
  distinctiveVsV2: Interval;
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
  pairingOnlyVsV2: Interval;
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

/** Means over commanders (each commander's decks first), with intervals paired against v2. */
function summarize(rows: readonly DeckRow[], arms: readonly ArmDef[], e: EvalConfig): Summary {
  const plain = (pick: (r: DeckRow) => number | null) => overCommanders(rows, pick, e).mean;
  return {
    commanders: new Set(rows.map((r) => r.key)).size,
    coverage: plain((r) => r.coverage),
    distinctiveCoverage: plain((r) => r.distinctiveCoverage),
    arms: Object.fromEntries(
      arms.map(({ id }): [string, ArmSummary] => {
        const g = (r: DeckRow) => r.arms[id]!;
        return [
          id,
          {
            recovery: overCommanders(rows, (r) => g(r).recovery, e),
            recoveryVsV2: overCommanders(rows, (r) => g(r).recovery - r.arms.v2!.recovery, e),
            distinctive: overCommanders(rows, (r) => g(r).distinctive, e),
            distinctiveVsV2: overCommanders(rows, (r) => minus(g(r).distinctive, r.arms.v2!.distinctive), e),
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
            pairingOnlyVsV2: overCommanders(rows, (r) => g(r).pairingOnly - r.arms.v2!.pairingOnly, e),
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

const ARM_HEAD =
  '| Arm | Recovery | vs v2, points | Distinctive recovery | vs v2, points | Pairing-only | Well-played lost | Land error | Basic error | Role error | Curve error | Largest tag (deck) | Tag excess |';
const BINDER_HEAD = ARM_HEAD.replace('| Land error', '| Staple intrusion | Donor cards | Land error');
/** A markdown table's rule line for a header line. */
const ruleFor = (head: string) =>
  `|${head
    .slice(1, -1)
    .split('|')
    .map(() => '---')
    .join('|')}|`;

function armTable(s: Summary, arms: readonly ArmDef[], binder: boolean): string[] {
  const head = binder ? BINDER_HEAD : ARM_HEAD;
  return [
    head,
    ruleFor(head),
    ...arms.map(({ id, label }) => {
      const a = s.arms[id]!;
      const vs = (i: Interval) => (id === 'v2' ? '' : signed(i));
      const intrusion = binder ? `${a.stapleIntrusion.toFixed(1)} | ${a.donorIntrusion.toFixed(1)} | ` : '';
      return (
        `| ${label} | ${interval(a.recovery)} | ${vs(a.recoveryVsV2)} | ${interval(a.distinctive)} | ${vs(a.distinctiveVsV2)} | ` +
        `${a.pairingOnly.toFixed(1)} | ${a.wellPlayedLost.toFixed(1)} | ${intrusion}` +
        `${a.landError.toFixed(1)} | ${a.basicError.toFixed(1)} | ${a.roleError.toFixed(2)} | ${a.curveError.toFixed(1)} | ` +
        `${a.tagLargest.toFixed(1)} (${a.tagDeckAtLargest.toFixed(1)}) | ${a.tagExcess.toFixed(1)} |`
      );
    }),
  ];
}

interface CollectionGrade {
  pairingOnly: number;
  wellPlayedLost: number;
  /** Mean over roles of the distance to the rounded target, and lands and basic lands off their targets. */
  roleError: number;
  landError: number;
  basicError: number;
  open: number;
  /** No deck to compare with: the curve and the largest tag against the same collection's v2 build (`curveError`, `tagConcentration`). */
  curveVsV2: number;
  tagLargest: number;
  tagExcessVsV2: number;
}

interface CollectionBuild {
  collection: string;
  ownsCommander: boolean;
  arms: Record<string, CollectionGrade>;
}

const COLLECTION_HEAD =
  '| Arm | Pairing-only | vs v2 | Well-played lost | Role error | Land error | Basic error | Open slots | Curve vs v2 | Largest tag | Tag excess vs v2 |';

/** The real-collection table, and each arm's pairing-only cards against v2 (null without a build) for the verdict. */
function collectionLines(
  builds: readonly CollectionBuild[],
  sizes: readonly number[],
  unsupported: number,
  file: CollectionsFile,
  e: EvalConfig,
  arms: readonly ArmDef[],
): { lines: string[]; pairingOnly: Record<string, Interval> | null; pairingOnlyVs: ((id: string, reference: string) => Interval) | null } {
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
      `v2. Curve and tag columns compare with the same collection's v2 build. Role error is the mean distance of ` +
      `each role from its rounded target; land and basic errors are the distance from the commander's land targets; open slots are those the collection ` +
      `left empty.`,
    '',
  ];
  if (builds.length === 0)
    return { lines: [...lines, 'No collection supports a commander: nothing to grade.'], pairingOnly: null, pairingOnlyVs: null };
  const avg = (id: string, pick: (g: CollectionGrade) => number) => mean(builds.map((b) => pick(b.arms[id]!)));
  // A collection's builds share its cards, so the interval resamples collections: each one's builds averaged first.
  const groups = new Map<string, CollectionBuild[]>();
  for (const b of builds) groups.set(b.collection, [...(groups.get(b.collection) ?? []), b]);
  const byCollection = [...groups.values()];
  const versusArm = (id: string, reference: string, pick: (g: CollectionGrade) => number) =>
    bootstrapMean(
      byCollection.map((group) => mean(group.map((b) => pick(b.arms[id]!) - pick(b.arms[reference]!)))),
      e.bootstrapResamples,
      e.seed,
    );
  const pairingOnly = Object.fromEntries(arms.map(({ id }) => [id, versusArm(id, 'v2', (g) => g.pairingOnly)]));
  lines.push(
    COLLECTION_HEAD,
    ruleFor(COLLECTION_HEAD),
    ...arms.map(
      ({ id, label }) =>
        `| ${label} | ${avg(id, (g) => g.pairingOnly).toFixed(1)} | ${id === 'v2' ? '' : signedCount(pairingOnly[id]!)} | ` +
        `${avg(id, (g) => g.wellPlayedLost).toFixed(1)} | ${avg(id, (g) => g.roleError).toFixed(2)} | ` +
        `${avg(id, (g) => g.landError).toFixed(1)} | ${avg(id, (g) => g.basicError).toFixed(1)} | ${avg(id, (g) => g.open).toFixed(1)} | ` +
        `${avg(id, (g) => g.curveVsV2).toFixed(1)} | ${avg(id, (g) => g.tagLargest).toFixed(1)} | ${avg(id, (g) => g.tagExcessVsV2).toFixed(1)} |`,
    ),
  );
  return { lines, pairingOnly, pairingOnlyVs: (id, reference) => versusArm(id, reference, (g) => g.pairingOnly) };
}
