import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { Bracket, ScoreBreakdown, ScoreComponent } from '@mtg/core/contract';
import {
  ADD_POOL_SIZE,
  bootstrapMean,
  colourRate,
  curveBucket,
  foldIn,
  landTargets,
  mixtureCards,
  mixtureLift,
  roleTargetsFor,
  sample,
  seededRandom,
  type CardPlayRates,
  type CommanderMixes,
  type EvalConfig,
  type Interval,
  type LearnedPlanInput,
  type PlanCache,
  type PlanContext,
  type PlanModel,
  type ScoringConfig,
} from '@mtg/core/scoring';
import type { BracketData } from '../lib/bracket-data';
import { DATA_DIR } from '../lib/config';
import { chooseCommanders, type CollectionsFile } from './eval-collections';
import type { ReviewBuild } from './eval-review';
import {
  aggregate,
  buildFor,
  buildTraining,
  collectionPool,
  eligibleCandidate,
  estimateDeck,
  gradeBuild,
  groupBy,
  isPlayerDeck,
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
} from './eval-holdout';

/**
 * The rebuild test (`cli eval:ranker --rebuild`, T122): does Build keep a real deck's own plan when the collection also
 * holds staples and other plans' cards?
 *
 * For held-out player decks (eval:ranker's split, development or final half), the collection is the deck's own cards
 * plus a binder: the nonland cards of a few base decks of the same colours under other commanders, and the colours'
 * most-played nonland cards. Build runs for the deck's commander from that collection, as the app builds one, and the
 * grade is how much of the deck comes back, above all its distinctive cards (those its commander's decks rarely play).
 *
 * A binder of staples alone would make the test trivial: the deck's own cards would be the least popular ones owned, and
 * "pick the least played card" would win. So the binder carries other decks' distinctive cards too, and a contrarian
 * control (the same pool, lowest commander rate first) must score below v2, or the test is invalid.
 *
 * With a plan fit (`--plan-features`), the test grades the three arms frozen for the final half (`LEVER_ARMS`, Task 7):
 * v2; v2 with the pair gate (`build.pairGatePlayedMin` at `PAIR_PLAYED_MIN`: an all-deck pair counts only when both cards
 * are played under the commander); and the v3 row (v2 + a plan) under the strongest-deck rule with the same gate: a build per candidate
 * theme, the theme blended into the commander's mix at `PLAN_SHARE`, kept by its mean score. (Task 6's report holds the
 * levers dropped since: the played-only gate, low-edge role quotas, the hand-weighted blend, the theme alone.) A theme is a plan some commanders lead with; a package (fast mana, counterspells,
 * utility lands) rides along at a modest share in many commanders' mixes and leads almost none, and is never chosen as a
 * deck's plan (`packagePlans`). Recovery is a floor here (`RECOVERY_FLOOR`); beside it each arm reports plan cards,
 * pairing-only cards and well-played cards lost. With `--collections`, the same arms build from real collections for
 * commanders each one supports (the collection pass), where there is no answer key, only those counts.
 *
 * Every rate, pair, donor deck and plan comes from the base alone; the graded deck never feeds its own statistics. Reads
 * only; the report holds aggregates, never a decklist or a collection.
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
/** A package's first cards the report names: enough to recognise it. */
const TOP_CARDS_SHOWN = 4;

/** Theme candidates per commander for the strongest-deck rule: it builds once per candidate, so each one costs a build. */
export const PLAN_CANDIDATES = 3;
/**
 * The chosen theme's share of a strongest-deck build's mixture, the rest the commander's mix: Task 5's best (75%, at its
 * grid's edge); the theme alone fell under the recovery floor in Task 6.
 */
export const PLAN_SHARE = 0.75;
/**
 * A plan is a package when the commanders it leads (their top plan) hold under this share of its mass over every
 * commander's mix: on the K 100 fit, utility lands, counterspells and wheels sit at 0–6%, and the plans the gallery rated
 * strategies mostly above 15%.
 */
export const PACKAGE_MAX_TOP_SHARE = 0.1;
/** A card is on the commander's plan at this lift or more in its top theme (the Gwen session's cut). */
export const REFERENCE_ON_PLAN_LIFT = 2;
/** A card the commander's decks play at this smoothed rate or more is played (owner, 2026-12-06: 0.5%). */
export const PAIR_PLAYED_MIN = 0.005;
/** A card the commander's decks play at this smoothed rate or more is well played: losing it from v2's build costs the deck. */
export const WELL_PLAYED_MIN = 0.08;
/** An arm whose recovery interval's lower bound falls further than this under v2's is out (Owner decisions, 2026-12-07). */
export const RECOVERY_FLOOR = 0.005;
/** Commanders a real collection is built for: a few plans' worth without one collection outweighing the rest. */
export const COLLECTION_COMMANDERS = 5;
/** A collection supports a commander when its add pool holds this many owned nonland cards: most of a deck's 63 spells. */
export const COLLECTION_MIN_OWNED = 60;
/** The bracket a collection build asks for: no deck says one, and 3 is the bracket most decks sit at. */
const COLLECTION_BRACKET: Bracket = 3;
/** Plan contexts for colours the fit never saw still score: lift alone, a mixture of one expected card. */
export const FALLBACK_EXPECTED_CARDS = 1;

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

// ---------------------------------------------------------------------------------------------------------------------
// The plan pieces (pure, tested)

/**
 * Each plan's spread over commanders, from their plan mixes weighted by decks: the share of its mass in the commanders it
 * leads (their top plan), and the effective number of commanders carrying it (e to the entropy of its mass).
 */
export function planSpread(commanders: CommanderMixes): { topShare: Float64Array; effectiveCommanders: Float64Array } {
  const { k } = commanders;
  const total = new Float64Array(k);
  const led = new Float64Array(k);
  for (const c of commanders.byCommander.values()) {
    let top = 0;
    for (let p = 0; p < k; p++) {
      total[p] = total[p]! + c.decks * c.mix[p]!;
      if (c.mix[p]! > c.mix[top]!) top = p;
    }
    led[top] = led[top]! + c.decks * c.mix[top]!;
  }
  const entropy = new Float64Array(k);
  for (const c of commanders.byCommander.values()) {
    for (let p = 0; p < k; p++) {
      const q = total[p]! > 0 ? (c.decks * c.mix[p]!) / total[p]! : 0;
      if (q > 0) entropy[p] = entropy[p]! - q * Math.log(q);
    }
  }
  return { topShare: Float64Array.from(total, (t, p) => (t > 0 ? led[p]! / t : 0)), effectiveCommanders: entropy.map(Math.exp) };
}

/** The packages: plans the commanders they lead hold under `PACKAGE_MAX_TOP_SHARE` of. */
export const packagePlans = (topShare: Float64Array): Set<number> =>
  new Set([...topShare].flatMap((share, p) => (share < PACKAGE_MAX_TOP_SHARE ? [p] : [])));

/** A commander's candidate themes: no package, played more than its colours' decks play it, by its mix, ties by id. */
export function themeCandidates(mix: Float32Array, colours: Float32Array | null, packages: ReadonlySet<number>, count: number): number[] {
  return [...mix.keys()]
    .filter((p) => !packages.has(p) && mix[p]! > 0 && mix[p]! >= (colours?.[p] ?? 0))
    .sort((a, b) => mix[b]! - mix[a]! || a - b)
    .slice(0, count);
}

/** A build's mixture: `share` on the chosen plan, the rest the commander's mix. */
export function blendTheta(mix: Float32Array, plan: number, share: number): Float32Array {
  const theta = Float32Array.from(mix, (v) => (1 - share) * v);
  theta[plan] = theta[plan]! + share;
  return theta;
}

/** A mixture's plan context for a v3 row, memoised by card. `fallback` when the fit never saw the colours. */
export function planContextOf(model: PlanModel, theta: Float32Array, identity: number): { plan: PlanContext; fallback: boolean } {
  const cards = mixtureCards(model, theta, identity);
  const fallback = !(cards > 0);
  const expectedCards = fallback ? FALLBACK_EXPECTED_CARDS : cards;
  const memo = new Map<number, LearnedPlanInput>();
  const plan: PlanContext = (cardId) => {
    let input = memo.get(cardId);
    if (!input) {
      input = { lift: mixtureLift(model, theta, cardId), colourRate: colourRate(model, identity, cardId), expectedCards };
      memo.set(cardId, input);
    }
    return input;
  };
  return { plan, fallback };
}

/** The index of the highest value, the earlier one on a tie; null for an empty list. */
export const argmax = (values: readonly number[]): number | null =>
  values.length === 0 ? null : values.reduce((best, v, i) => (v > values[best]! ? i : best), 0);

/** A plan's cards at `minLift` or more. */
export function onPlanCards(model: PlanModel, plan: number, minLift: number): Set<number> {
  const cards = new Set<number>();
  for (let i = model.planStart[plan]!; i < model.planStart[plan + 1]!; i++)
    if (model.planLoadings[i]! >= minLift) cards.add(model.planCards[i]!);
  return cards;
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

// ---------------------------------------------------------------------------------------------------------------------
// The levers (pure, tested)

/** A card's smoothed rate under the commander's decks, 0 without any: what the pair gates and diagnostics read. */
export const playedRateOf = (rates: CardPlayRates) => rates.commanderRate?.inclusion ?? 0;

/** An arm's pair gate: none, or Build's own (`build.pairGatePlayedMin`) at `PAIR_PLAYED_MIN`. */
export type PairGate = 'none' | 'played';

/**
 * An arm's scoring: the row it builds with, its scorer named for both of Build's modes and its pair gate, so the arm
 * runs through `buildDeck`'s own choice as the app does once `app_config.scoring.build` says so.
 */
export function armScoring(scoring: ScoringConfig, scorer: 'learned' | 'blend', gate: PairGate): ScoringConfig {
  return {
    ...scoring,
    build: {
      ...scoring.build,
      scorer: { collection: scorer, allCards: scorer },
      ...(gate === 'played' ? { pairGatePlayedMin: PAIR_PLAYED_MIN } : {}),
    },
  };
}

/** The part of a score one component carries: its value at its effective weight. */
const partOf = (score: ScoreBreakdown, component: ScoreComponent) => (score.components[component] ?? 0) * score.effectiveWeights[component];

/**
 * A pairing-only card: rarely played under the commander (under `PAIR_PLAYED_MIN`), not on its plan, and in the build
 * more for its pairs than its play rate (the pair part of its score above the play-rate part).
 */
export const isPairingOnly = (score: ScoreBreakdown, played: number, onPlan: boolean) =>
  played < PAIR_PLAYED_MIN && !onPlan && partOf(score, 'deck') > partOf(score, 'corpus');

/** Cards v2's build holds at `WELL_PLAYED_MIN` commander rate or more that another build drops. */
export function wellPlayedLost(v2: Iterable<number>, built: ReadonlySet<number>, played: (id: number) => number): number {
  let lost = 0;
  for (const id of v2) if (played(id) >= WELL_PLAYED_MIN && !built.has(id)) lost++;
  return lost;
}

// ---------------------------------------------------------------------------------------------------------------------
// The run

export interface LeverArm {
  id: string;
  label: string;
  scorer: 'v2' | 'blend' | 'v3c';
  /** The theme's share of a strongest-deck build's mixture. */
  share?: number;
  gate: PairGate;
  roleFill: 'target' | 'lowEdge';
}

const V2_ARM: LeverArm = { id: 'v2', label: 'v2 (learned row)', scorer: 'v2', gate: 'none', roleFill: 'target' };
const BLEND_ARM: LeverArm = { id: 'blend', label: 'hand-weighted blend', scorer: 'blend', gate: 'none', roleFill: 'target' };
/**
 * The three arms frozen for the final half (owner, 2026-12-07), in report order, role quotas as today and the plan pool
 * off; the contrarian control follows them on the rebuild test.
 */
export const LEVER_ARMS: readonly LeverArm[] = [
  V2_ARM,
  { id: 'v2+gate', label: 'v2 + gate', scorer: 'v2', gate: 'played', roleFill: 'target' },
  { id: 'plan+gate', label: 'plan + gate', scorer: 'v3c', share: PLAN_SHARE, gate: 'played', roleFill: 'target' },
];
/** The blind reviews (Task 7): each pairs two arms' builds from the same collection and commander. */
export const REVIEWS = [
  { id: 'review1', left: 'v2', right: 'v2+gate' },
  { id: 'review2', left: 'v2+gate', right: 'plan+gate' },
] as const;

interface ArmDef {
  id: string;
  label: string;
}

const CONTRARIAN: ArmDef = { id: 'contrarian', label: 'contrarian control' };
const BASE_ARMS: ArmDef[] = [{ id: 'v2', label: 'v2 (learned row)' }, CONTRARIAN, { id: 'blend', label: 'hand-weighted blend' }];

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
  /** Built nonland cards on the commander's plan, pairing-only cards, and well-played cards of v2's build dropped. */
  planCards: number;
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
  /** Theme candidates found for the commander. */
  candidates: number;
  /** The candidate the deck's own whole-deck fold-in weighs most (diagnostic only), and each strongest-deck arm's pick. */
  ownLead: number | null;
  picks: Record<string, number | null>;
  arms: Record<string, ArmGrade>;
}

/** One commander's pieces, shared by every build for it: its set model, its plan mix, themes and plan cards. */
interface CommanderWorld {
  key: string;
  commanderIds: readonly number[];
  identity: number;
  set: SetModel;
  /** The smoothed commander rate the gates and diagnostics read. */
  played: (id: number) => number;
  mix: Float32Array | null;
  candidates: number[];
  /** Cards at `REFERENCE_ON_PLAN_LIFT` or more in the commander's top theme; empty without one. */
  onPlan: Set<number>;
  context: (name: string, theta: () => Float32Array) => PlanContext;
}

/** The diagnostics one build gets beside its grade. */
function leverCounts(built: Built, v2: Built | null, world: CommanderWorld, isNonland: (id: number) => boolean) {
  const nonland = [...built.nonbasic].filter(isNonland);
  let pairingOnly = 0;
  for (const [id, score] of built.scores ?? []) if (isPairingOnly(score, world.played(id), world.onPlan.has(id))) pairingOnly++;
  return {
    planCards: nonland.filter((id) => world.onPlan.has(id)).length,
    pairingOnly,
    wellPlayedLost: v2 ? wellPlayedLost([...v2.nonbasic].filter(isNonland), built.nonbasic, world.played) : 0,
  };
}

/** What a plan run needs: the cached plan fit and the v3 row. */
export interface RebuildPlans {
  cache: PlanCache;
  /** The fit's name, for the report. */
  name: string;
  /** The scoring with the v3 row (v2 + plans) folded in. */
  v3Scoring: ScoringConfig;
  /** Where the v3 row came from, for the report. */
  v3Note: string;
}

export interface RebuildInput {
  data: Data;
  brackets: BracketData;
  base: readonly EvalDeck[];
  /** The held-out player decks of the half graded, before the sample. */
  heldOut: readonly EvalDeck[];
  /** The blend's settings (no learned row). */
  settings: Settings;
  /** The scoring with today's learned row folded in: the v2 arm. */
  learnedScoring: ScoringConfig;
  /** Each card's functional tags (indexes into `tagIds`), for over-concentration; roles are left out. */
  cardTags: ReadonlyMap<number, readonly number[]>;
  tagIds: readonly string[];
  /** The lever arms (Task 6); without it, Task 1's arms. */
  plans?: RebuildPlans | null;
  /** Real collections for the collection pass (needs `plans`). */
  collections?: CollectionsFile | null;
  /** Graded decks; `REBUILD_DECKS` by default. */
  decks?: number;
  /** One line on the run's data and split, for the report. */
  describe: string;
  final: boolean;
}

/**
 * Runs the rebuild test and writes `rebuild-<time>.md` under MTG_DATA_DIR/reports. Returns the report's path and the
 * collection pass's builds, in memory only, for the blind review page.
 */
export function runRebuild(input: RebuildInput): { file: string; reviewBuilds: ReviewBuild[] } {
  const { data, brackets, base, heldOut, settings } = input;
  const e = settings.eval;
  const clock = startClock();
  const learnedSettings: Settings = { ...settings, scoring: input.learnedScoring };
  const plans = input.plans ?? null;
  const v3Settings: Settings | null = plans ? { ...settings, scoring: plans.v3Scoring } : null;
  const arms: ArmDef[] = plans ? [...LEVER_ARMS, CONTRARIAN] : BASE_ARMS;
  const isNonland = (id: number) => data.nonland.has(id);
  const roleTags = new Set(data.roleTargets.map((t) => t.roleId));
  const roleIndexes = new Set(input.tagIds.flatMap((id, i) => (roleTags.has(id) ? [i] : [])));
  const tagsOf = (id: number) => (input.cardTags.get(id) ?? []).filter((t) => !roleIndexes.has(t));

  const training = clock.time('rates', () => buildTraining(aggregate(base, data, brackets), data));
  const trainingDecks = groupBy(base, (d) => d.key);
  training.pairs = clock.time('pairs', () => trainingPairs(base, trainingDecks, data, settings.pairs));
  const eligible = heldOut.filter((d) => (trainingDecks.get(d.key)?.length ?? 0) >= REBUILD_MIN_COMMANDER_DECKS);
  const graded = sample(eligible, input.decks ?? REBUILD_DECKS, seededRandom(seedFor(e.seed, SAMPLE_SALT, 'graded')));
  const donors = donorIndex(base);
  console.log(`eval:ranker --rebuild: ${graded.length} decks graded of ${eligible.length} eligible (${heldOut.length} held out).`);

  const model = plans?.cache.model ?? null;
  const commanders = plans?.cache.commanders ?? null;
  const spread = commanders ? planSpread(commanders) : null;
  const packages = spread ? packagePlans(spread.topShare) : new Set<number>();
  let fallbacks = 0;
  let noMix = 0;

  const worldOf = (key: string, commanderIds: readonly number[], identity: number): CommanderWorld => {
    const set = setModel(commanderIds, training, settings, data);
    const found = commanders?.byCommander.get(key)?.mix ?? commanders?.byIdentity.get(identity) ?? null;
    const mix = model ? (found ?? new Float32Array(model.k).fill(1 / model.k)) : null;
    const candidates = model && mix ? themeCandidates(mix, commanders?.byIdentity.get(identity) ?? null, packages, PLAN_CANDIDATES) : [];
    const contexts = new Map<string, PlanContext>();
    return {
      key,
      commanderIds,
      identity,
      set,
      played: (id) => playedRateOf(set.rates(id)),
      mix,
      candidates,
      onPlan: model && candidates[0] !== undefined ? onPlanCards(model, candidates[0], REFERENCE_ON_PLAN_LIFT) : new Set(),
      context: (name, theta) => {
        const known = contexts.get(name);
        if (known) return known;
        const made = planContextOf(model as PlanModel, theta(), identity);
        if (made.fallback) fallbacks++;
        contexts.set(name, made.plan);
        return made.plan;
      },
    };
  };

  /** One arm's build for a commander from a collection, and the strongest-deck rule's pick among the candidates. */
  const buildArm = (arm: LeverArm, world: CommanderWorld, owned: ReadonlySet<number>, bracket: Bracket, month: string) => {
    const options: BuildOptions = arm.roleFill === 'lowEdge' ? { roleFill: 'lowEdge' } : {};
    const build = (s: Settings, extra: BuildOptions = {}) =>
      buildFor(world.commanderIds, bracket, world.set, s, data, brackets, month, owned, { ...options, ...extra });
    const scored = (s: Settings, scorer: 'learned' | 'blend'): Settings => ({ ...s, scoring: armScoring(s.scoring, scorer, arm.gate) });
    if (arm.scorer === 'v2') return { built: build(scored(learnedSettings, 'learned')), pick: null };
    if (arm.scorer === 'blend') return { built: build(scored(learnedSettings, 'blend')), pick: null };
    if (!v3Settings || !world.mix) throw new Error(`eval:ranker --rebuild: arm ${arm.id} needs the plan fit and the v3 row.`);
    const mix = world.mix;
    const v3 = scored(v3Settings, 'learned');
    // Without a theme candidate, the v3 row builds under the commander's mix.
    if (world.candidates.length === 0) return { built: build(v3, { plan: world.context('mix', () => mix) }), pick: null };
    const share = arm.share ?? 1;
    const builds = world.candidates.map((p) => build(v3, { plan: world.context(`${p}@${share}`, () => blendTheta(mix, p, share)) }));
    const pick = argmax(builds.map((b) => b.meanScore ?? 0)) ?? 0;
    return { built: builds[pick]!, pick };
  };

  const rows: DeckRow[] = [];
  const reviewBuilds: ReviewBuild[] = [];
  clock.time('builds', () => {
    for (const [key, group] of groupBy(graded, (d) => d.key)) {
      const world = worldOf(key, group[0]?.commanderIds ?? [], group[0]?.identity ?? 0);
      if (model && !commanders?.byCommander.has(key) && !commanders?.byIdentity.has(world.identity)) noMix += group.length;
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
            curveError: curveError(builtNonland, nonland, (id) => data.cards.get(id)?.summary.manaValue ?? 0),
            tagLargest: tags.largest,
            tagDeckAtLargest: tags.deckAtLargest,
            tagExcess: tags.excess,
            ...leverCounts(built, v2, world, isNonland),
          };
        };

        const grades: Record<string, ArmGrade> = {};
        const picks: Record<string, number | null> = {};
        const levers = plans ? LEVER_ARMS : [V2_ARM, BLEND_ARM];
        const results = new Map(levers.map((arm) => [arm.id, buildArm(arm, world, binder.collection, bracket, deck.month)] as const));
        const v2 = results.get('v2')!.built;
        for (const arm of levers) {
          const result = results.get(arm.id)!;
          grades[arm.id] = grade(result.built, v2);
          if (arm.scorer === 'v3c') picks[arm.id] = result.pick;
        }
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
        const pool = new Set(v2.poolIds);
        const reached = (ids: readonly number[]) => ids.filter((id) => pool.has(id)).length / ids.length;
        const folded = model ? foldIn(model, nonland, world.identity) : null;
        rows.push({
          id: deck.id,
          key,
          typicality: typicality(nonland, rate),
          donors: drawn.length,
          coverage: reached(nonland),
          distinctiveCoverage: distinctive.length > 0 ? reached(distinctive) : null,
          candidates: world.candidates.length,
          ownLead: folded ? argmax(world.candidates.map((p) => folded[p]!)) : null,
          picks,
          arms: grades,
        });
        if (rows.length % PROGRESS_EVERY_DECKS === 0) console.log(`eval:ranker --rebuild: ${rows.length} of ${graded.length} decks built.`);
      }
    }
  });

  const minority = minorityDecks(rows);
  const cut = Math.max(...rows.filter((r) => minority.has(r.id)).map((r) => r.typicality));
  const groups = [
    { title: 'Minority decks', rows: rows.filter((r) => minority.has(r.id)) },
    { title: 'All graded decks', rows },
  ];
  const summaries = groups.map((g) => summarize(g.rows, arms, e));
  const all = summaries[1]!;
  const control = all.arms[CONTRARIAN.id]!.recovery.mean;
  const v2Recovery = all.arms.v2!.recovery.mean;
  const valid = control < v2Recovery;
  const lines = [
    plans ? '# Rebuild test: collection Build levers' : '# Rebuild test',
    '',
    valid
      ? `**Valid:** the contrarian control keeps ${pct(control)} of the decks' nonland cards, below v2's ${pct(v2Recovery)}.`
      : `**Invalid:** the contrarian control keeps ${pct(control)} of the decks' nonland cards, not below v2's ${pct(v2Recovery)}. Fix the binder before reading anything else.`,
    '',
    `${input.describe} Graded: ${rows.length} held-out player decks of the ${input.final ? 'final' : 'development'} half whose commander has at least ` +
      `${REBUILD_MIN_COMMANDER_DECKS} base decks (${eligible.length} eligible, sampled by seed), ${new Set(rows.map((r) => r.key)).size} commanders. EDHREC off.`,
    '',
    `Each deck's collection is its own cards, the nonland cards of up to ${BINDER_DONOR_DECKS} base player decks of its colours under other commanders ` +
      `(${mean(rows.map((r) => r.donors)).toFixed(1)} on average), and its colours' ${BINDER_STAPLES} most-played nonland cards; one copy each, basics free. ` +
      `Build runs for the deck's commander at its estimated bracket from that collection, as the app builds one (no fill).`,
    '',
    `Typicality is the mean base commander rate of a deck's nonland cards; minority decks are the least typical quarter (typicality up to ${pct(cut)}). ` +
      `Distinctive cards are a deck's nonland cards under ${pct(DISTINCTIVE_RATE_MAX)} base commander rate. Recovery is the share of the deck's nonland cards ` +
      `the build holds; staple intrusion and donor cards count built nonland cards from the binder's staples and donors that the deck doesn't run. ` +
      `Every figure is a mean over commanders (each commander's decks averaged first), with 95% intervals from ${e.bootstrapResamples} resamples over commanders, paired against v2.`,
    '',
    `The contrarian control takes v2's pool and ranks its nonland cards by lowest commander rate first, as many as v2 built; it keeps v2's lands, so its land ` +
      `and basic errors are v2's. Curve error counts the nonland cards out of place by mana value against the deck (half the summed difference per bucket). ` +
      `Largest tag is the build's largest count of nonland cards sharing one functional tag outside the roles, beside the deck's count of that tag; tag excess ` +
      `is the largest overshoot of any one such tag over the deck's count.`,
  ];
  if (plans && spread) lines.push(...leverMethodLines(plans, rows, spread, packages, fallbacks, noMix, data, e));
  for (const [i, g] of groups.entries()) {
    const s = summaries[i]!;
    lines.push(
      '',
      `## ${g.title} (${g.rows.length} decks, ${s.commanders} commanders)`,
      '',
      coverageLine(s),
      '',
      ...armTable(s, arms, plans !== null),
    );
  }
  if (plans) {
    const passing = LEVER_ARMS.filter((a) => a.id !== 'v2' && all.arms[a.id]!.recoveryVsV2.low >= -RECOVERY_FLOOR).map((a) => a.label);
    lines.push(
      '',
      `**Recovery floor** (all graded decks): an arm is out when its recovery interval's lower bound falls more than ${(RECOVERY_FLOOR * 100).toFixed(1)} ` +
        `points under v2's. Passing: ${passing.length > 0 ? passing.join('; ') : 'none'}.`,
    );
  }
  if (plans && input.collections) {
    const collections = input.collections;
    const month = heldOut.reduce((latest, d) => (d.month > latest ? d.month : latest), '');
    lines.push(...clock.time('collections', () => collectionPass(collections, month)));
  }
  lines.push('', `Time: ${timings(clock.ms)}.`, '');
  const report = lines.join('\n');
  const dir = path.join(DATA_DIR, 'reports');
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `rebuild-${new Date().toISOString().replace(/[:.]/g, '-')}.md`);
  writeFileSync(file, report);
  console.log(report);
  return { file, reviewBuilds };

  /**
   * The collection pass: each real collection builds, owned cards only, for up to `COLLECTION_COMMANDERS` commanders it
   * supports, under every lever arm. No answer key: the counts say how each arm moves on plan cards, pairing-only cards
   * and well-played cards lost.
   */
  function collectionPass(file: CollectionsFile, month: string): string[] {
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
      for (const key of chosen) {
        const deck = firstDeck(key);
        const world = worldOf(key, deck.commanderIds, deck.identity);
        const targets = roleTargetsFor(data.roleTargets, world.set.corpus, settings.scoring.skeleton.edhrecPrior);
        const land = landTargets(world.set.corpus, world.set.mask, settings.scoring);
        const results = new Map(LEVER_ARMS.map((arm) => [arm.id, buildArm(arm, world, owned, COLLECTION_BRACKET, month).built] as const));
        const v2 = results.get('v2')!;
        const v2Nonland = [...v2.nonbasic].filter(isNonland);
        const grades: Record<string, CollectionGrade> = {};
        for (const arm of LEVER_ARMS) {
          const built = results.get(arm.id)!;
          const builtNonland = [...built.nonbasic].filter(isNonland);
          const tags = tagConcentration(builtNonland, v2Nonland, tagsOf);
          grades[arm.id] = {
            ...leverCounts(built, v2, world, isNonland),
            roleError: mean(targets.map((t) => Math.abs((built.roles.get(t.roleId) ?? 0) - Math.round(t.target)))),
            landError: Math.abs(built.lands - land.lands),
            basicError: Math.abs(built.basics - land.basics),
            open: built.open ?? 0,
            curveVsV2: curveError(builtNonland, v2Nonland, (id) => data.cards.get(id)?.summary.manaValue ?? 0),
            tagLargest: tags.largest,
            tagExcessVsV2: tags.excess,
          };
        }
        builds.push({ collection: collection.name, ownsCommander: deck.commanderIds.every((id) => owned.has(id)), arms: grades });
        reviewBuilds.push({
          collection: collection.name,
          key,
          commanderIds: [...deck.commanderIds],
          arms: Object.fromEntries(
            LEVER_ARMS.map(({ id }) => {
              const built = results.get(id)!;
              return [id, { nonbasic: [...built.nonbasic], basics: built.basics, open: built.open ?? 0 }];
            }),
          ),
        });
      }
      console.log(`eval:ranker --rebuild: collection ${collection.name}, ${chosen.length} commanders built.`);
    }
    return collectionLines(builds, sizes, unsupported, file, e);
  }
}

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
  planCards: number;
  pairingOnly: number;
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
            planCards: plain((r) => g(r).planCards),
            pairingOnly: plain((r) => g(r).pairingOnly),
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

const LEVER_HEAD =
  '| Arm | Recovery | vs v2, points | Floor | Distinctive recovery | vs v2, points | Plan cards | Pairing-only | Well-played lost | Staple intrusion | Donor cards | Land error | Basic error | Role error | Curve error | Largest tag (deck) | Tag excess |';
const BASE_HEAD =
  '| Arm | Recovery | vs v2, points | Distinctive recovery | vs v2, points | Staple intrusion | Donor cards | Land error | Basic error | Role error | Curve error | Largest tag (deck) | Tag excess |';
/** A markdown table's rule line for a header line. */
const ruleFor = (head: string) =>
  `|${head
    .slice(1, -1)
    .split('|')
    .map(() => '---')
    .join('|')}|`;

function armTable(s: Summary, arms: readonly ArmDef[], levers: boolean): string[] {
  const head = levers ? LEVER_HEAD : BASE_HEAD;
  return [
    head,
    ruleFor(head),
    ...arms.map(({ id, label }) => {
      const a = s.arms[id]!;
      const vs = (i: Interval) => (id === 'v2' ? '' : signed(i));
      const floor = id === 'v2' || id === CONTRARIAN.id ? '' : a.recoveryVsV2.low >= -RECOVERY_FLOOR ? 'passes' : 'out';
      const shape =
        `${a.landError.toFixed(1)} | ${a.basicError.toFixed(1)} | ${a.roleError.toFixed(2)} | ${a.curveError.toFixed(1)} | ` +
        `${a.tagLargest.toFixed(1)} (${a.tagDeckAtLargest.toFixed(1)}) | ${a.tagExcess.toFixed(1)} |`;
      return levers
        ? `| ${label} | ${interval(a.recovery)} | ${vs(a.recoveryVsV2)} | ${floor} | ${interval(a.distinctive)} | ${vs(a.distinctiveVsV2)} | ` +
            `${a.planCards.toFixed(1)} | ${a.pairingOnly.toFixed(1)} | ${a.wellPlayedLost.toFixed(1)} | ` +
            `${a.stapleIntrusion.toFixed(1)} | ${a.donorIntrusion.toFixed(1)} | ${shape}`
        : `| ${label} | ${interval(a.recovery)} | ${vs(a.recoveryVsV2)} | ${interval(a.distinctive)} | ${vs(a.distinctiveVsV2)} | ` +
            `${a.stapleIntrusion.toFixed(1)} | ${a.donorIntrusion.toFixed(1)} | ${shape}`;
    }),
  ];
}

interface CollectionGrade {
  planCards: number;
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
  '| Arm | Plan cards | vs v2 | Pairing-only | vs v2 | Well-played lost | Role error | Land error | Basic error | Open slots | Curve vs v2 | Largest tag | Tag excess vs v2 |';

function collectionLines(
  builds: readonly CollectionBuild[],
  sizes: readonly number[],
  unsupported: number,
  file: CollectionsFile,
  e: EvalConfig,
): string[] {
  const sorted = [...sizes].sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)] ?? 0;
  const lines = [
    '',
    '## Collection pass',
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
  if (builds.length === 0) return [...lines, 'No collection supports a commander: nothing to grade.'];
  const avg = (id: string, pick: (g: CollectionGrade) => number) => mean(builds.map((b) => pick(b.arms[id]!)));
  // A collection's builds share its cards, so the interval resamples collections: each one's builds averaged first.
  const groups = new Map<string, CollectionBuild[]>();
  for (const b of builds) groups.set(b.collection, [...(groups.get(b.collection) ?? []), b]);
  const byCollection = [...groups.values()];
  const vsV2 = (id: string, pick: (g: CollectionGrade) => number) =>
    id === 'v2'
      ? ''
      : signedCount(
          bootstrapMean(
            byCollection.map((group) => mean(group.map((b) => pick(b.arms[id]!) - pick(b.arms.v2!)))),
            e.bootstrapResamples,
            e.seed,
          ),
        );
  lines.push(
    COLLECTION_HEAD,
    ruleFor(COLLECTION_HEAD),
    ...LEVER_ARMS.map(
      ({ id, label }) =>
        `| ${label} | ${avg(id, (g) => g.planCards).toFixed(1)} | ${vsV2(id, (g) => g.planCards)} | ${avg(id, (g) => g.pairingOnly).toFixed(1)} | ` +
        `${vsV2(id, (g) => g.pairingOnly)} | ${avg(id, (g) => g.wellPlayedLost).toFixed(1)} | ${avg(id, (g) => g.roleError).toFixed(2)} | ` +
        `${avg(id, (g) => g.landError).toFixed(1)} | ${avg(id, (g) => g.basicError).toFixed(1)} | ${avg(id, (g) => g.open).toFixed(1)} | ` +
        `${avg(id, (g) => g.curveVsV2).toFixed(1)} | ${avg(id, (g) => g.tagLargest).toFixed(1)} | ${avg(id, (g) => g.tagExcessVsV2).toFixed(1)} |`,
    ),
  );
  return lines;
}

function leverMethodLines(
  plans: RebuildPlans,
  rows: readonly DeckRow[],
  spread: { topShare: Float64Array; effectiveCommanders: Float64Array },
  packages: ReadonlySet<number>,
  fallbacks: number,
  noMix: number,
  data: Data,
  e: EvalConfig,
): string[] {
  const { model } = plans.cache;
  const name = (id: number) => data.catalog.get(id)?.name ?? String(id);
  const topCards = (p: number) => {
    const ids: number[] = [];
    for (let i = model.planStart[p]!; i < model.planStart[p + 1]! && ids.length < TOP_CARDS_SHOWN; i++) ids.push(model.planCards[i]!);
    return ids.map(name).join(', ');
  };
  const several = rows.filter((r) => r.ownLead !== null && r.candidates > 1);
  const agree = (arm: string) => overCommanders(several, (r) => (r.picks[arm] === r.ownLead ? 1 : 0), e);
  const ranked = [...packages].sort((a, b) => spread.topShare[a]! - spread.topShare[b]! || a - b);
  const themes = [...spread.topShare.keys()].filter((p) => !packages.has(p));
  const median = (xs: readonly number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)] ?? 0;
  const effective = (ps: readonly number[]) => Math.round(median(ps.map((p) => spread.effectiveCommanders[p]!)));
  return [
    '',
    '## The levers',
    '',
    `Plan fit ${plans.name}; v3 row ${plans.v3Note}. Three arms, frozen before the final half: v2 (the snapshot's learned row), v2 + gate, and ` +
      `plan + gate. Role quotas fill to the rounded target and the plan pool is off in every arm.`,
    '',
    `- **The gate** (Build's own, \`build.pairGatePlayedMin\`). An all-deck pair counts only when both its cards pass; the commander's own pairs always ` +
      `count, and a commander under minDecks effective decks is never gated. A card passes when its smoothed commander rate is at least ${pct(PAIR_PLAYED_MIN)}.`,
    `- **Plan** (the strongest-deck rule). The v3 row scores each candidate with v2's features plus its plan lift and plan probability under the build's ` +
      `mixture θ: the candidate theme at ${pct(PLAN_SHARE)}, the rest the commander's mix. It builds once per candidate (the commander's top ` +
      `${PLAN_CANDIDATES} themes by its mix, among the plans its decks play at least as much as its colours' decks do) and keeps the build with the highest ` +
      `mean score over its picked nonland cards.`,
    '',
    `**Diagnostics.** *Plan cards*: built nonland cards at lift ${REFERENCE_ON_PLAN_LIFT} or more in the commander's top theme. *Pairing-only*: built ` +
      `nonland cards under ${pct(PAIR_PLAYED_MIN)} commander rate, not on the plan, whose score at the pick owes more to the pair part than the play-rate ` +
      `part (for the v3 arms the pair part also holds the plan features). *Well-played lost*: cards at ${pct(WELL_PLAYED_MIN)} commander rate or more in ` +
      `v2's build that the arm's build drops.`,
    '',
    `**Theme, not package.** A package rides along in many commanders' mixes and leads almost none: a plan is a package when the commanders whose top plan ` +
      `it is hold under ${pct(PACKAGE_MAX_TOP_SHARE)} of its mass over every commander's mix (decks weighted). ${packages.size} of ${model.k} plans are packages ` +
      `(median ${effective(ranked)} effective commanders, against ${effective(themes)} for themes); none is ever a candidate or the top theme. By the share ` +
      `their leading commanders hold, lowest first:`,
    '',
    ...ranked.map(
      (p) =>
        `- plan ${p}: ${pct(spread.topShare[p]!)}, ${Math.round(spread.effectiveCommanders[p]!)} effective commanders; first cards ${topCards(p)}`,
    ),
    '',
    `Theme candidates per deck: ${mean(rows.map((r) => r.candidates)).toFixed(2)} on average; ${rows.filter((r) => r.candidates === 0).length} decks have none ` +
      `and build the v3 arms under the commander's mix. ${noMix} decks' commanders had no plan mix (uniform θ); ${fallbacks} mixtures had colours the fit never saw.`,
    '',
    `Diagnostic only (never an input): among ${several.length} decks with two or more candidates, the strongest-deck rule picks the candidate the deck's ` +
      `own whole-deck fold-in weighs most in ${LEVER_ARMS.filter((a) => a.scorer === 'v3c')
        .map((a) => `${interval(agree(a.id))} of decks (${a.label})`)
        .join(' and ')}; ` +
      `picking at random would agree about ${pct(mean(several.map((r) => 1 / r.candidates)))} of the time.`,
  ];
}
