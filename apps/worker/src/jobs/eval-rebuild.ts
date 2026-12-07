import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import {
  bootstrapMean,
  colourRate,
  curveBucket,
  foldIn,
  mixtureCards,
  mixtureLift,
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
  type PmiIndex,
  type ScoringConfig,
} from '@mtg/core/scoring';
import type { BracketData } from '../lib/bracket-data';
import { DATA_DIR } from '../lib/config';
import {
  aggregate,
  buildFor,
  buildTraining,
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
 * With a plan fit (`--plan-features`, Task 5), the test becomes a factorial over what a plan could change in Build:
 * pool expansion (a third pool list of owned cards by plan lift) on or off, crossed with the scorer: v2, or the v3 row
 * (v2 + the deck's plan) under each plan source. The source is (a) the commander's plan mix, (b) the theme the
 * collection covers best, or (c) the strongest deck: a build per candidate theme, kept by its mean score. (b) and (c)
 * blend the chosen theme into the commander's mix at each share in `PLAN_BLEND_SHARES`. A theme is a plan some
 * commanders lead with; a package (fast mana, counterspells, utility lands) rides along at a modest share in many
 * commanders' mixes and leads almost none, and is never chosen as a deck's plan (`packagePlans`).
 *
 * Every rate, pair, donor deck and plan comes from the base alone; the graded deck never feeds its own statistics. Reads
 * only; the report holds aggregates, never a decklist.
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

/** Theme candidates per commander for (b) and (c): (c) builds once per candidate, so each one costs a build. */
export const PLAN_CANDIDATES = 3;
/** The chosen theme's share of a (b) or (c) build's mixture, the rest the commander's mix; the report grades each. */
export const PLAN_BLEND_SHARES = [0.25, 0.5, 0.75] as const;
/** Owned cards the plan list adds after the commander's and colours' lists, read off the coverage table (`PLAN_POOL_REPORT_SIZES`). */
export const PLAN_POOL_SIZE = 100;
/** Plan list sizes the coverage table reads (no builds): the evidence PLAN_POOL_SIZE rests on. */
const PLAN_POOL_REPORT_SIZES = [50, 100, 200] as const;
/** The plan list takes cards above this lift only: one the plan doesn't favour over its colours is the colours' list's. */
const PLAN_POOL_MIN_LIFT = 1;
/** A theme's top cards by lift in the commander's colours that coverage counts: its signature, as Task 3's tag check read 50. */
export const PLAN_COVERAGE_CARDS = 50;
/**
 * A plan is a package when the commanders it leads (their top plan) hold under this share of its mass over every
 * commander's mix: on the K 100 fit, utility lands, counterspells and wheels sit at 0–6%, and the plans the gallery rated
 * strategies mostly above 15%.
 */
export const PACKAGE_MAX_TOP_SHARE = 0.1;
/** The reference arm's cut (the Gwen session's): an all-deck pair counts when both cards sit at this lift in the theme. */
export const REFERENCE_ON_PLAN_LIFT = 2;
/** Plan contexts for colours the fit never saw still score: lift alone, a mixture of one expected card. */
const FALLBACK_EXPECTED_CARDS = 1;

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

/** The plan list: owned cards `keep` lets through, above `PLAN_POOL_MIN_LIFT`, highest lift first (ties by id). */
export function planPoolList(lift: (id: number) => number, owned: Iterable<number>, keep: (id: number) => boolean, size: number): number[] {
  return [...owned]
    .filter(keep)
    .map((id) => ({ id, lift: lift(id) }))
    .filter((c) => c.lift > PLAN_POOL_MIN_LIFT)
    .sort((a, b) => b.lift - a.lift || a.id - b.id)
    .slice(0, size)
    .map((c) => c.id);
}

/** How much of a plan a collection holds: the owned share of its `count` top cards by lift that `fits` lets through. */
export function planCoverage(
  model: PlanModel,
  plan: number,
  owned: ReadonlySet<number>,
  fits: (id: number) => boolean,
  count: number = PLAN_COVERAGE_CARDS,
): number {
  const cards: { id: number; lift: number }[] = [];
  for (let i = model.planStart[plan]!; i < model.planStart[plan + 1]!; i++) {
    const id = model.planCards[i]!;
    if (fits(id)) cards.push({ id, lift: model.planLoadings[i]! });
  }
  const top = cards.sort((a, b) => b.lift - a.lift || a.id - b.id).slice(0, count);
  return top.length === 0 ? 0 : top.filter((c) => owned.has(c.id)).length / top.length;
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

/** The all-deck pairs whose two cards are both on the plan. */
export function onPlanPairs(global: PmiIndex, onPlan: ReadonlySet<number>): PmiIndex {
  const out = new Map<number, Map<number, number>>();
  for (const a of onPlan) {
    const kept = new Map([...(global.get(a) ?? [])].filter(([b]) => onPlan.has(b)));
    if (kept.size > 0) out.set(a, kept);
  }
  return out;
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
// The run

interface ArmDef {
  id: string;
  label: string;
}

const POOL = '+pool';
const withPool = (arm: string) => `${arm}${POOL}`;
const shareName = (share: number) => `${Math.round(share * 100)}%`;
const sourceB = (share: number) => `v3b@${shareName(share)}`;
const sourceC = (share: number) => `v3c@${shareName(share)}`;
const BASE_ARMS: ArmDef[] = [
  { id: 'v2', label: 'v2 (learned row)' },
  { id: 'contrarian', label: 'contrarian control' },
  { id: 'blend', label: 'hand-weighted blend' },
];

/** Every arm a plan run grades, in report order. */
function planArms(): ArmDef[] {
  const both = (id: string, label: string): ArmDef[] => [
    { id, label },
    { id: withPool(id), label: `${label} + plan pool` },
  ];
  return [
    ...both('v2', 'v2 (learned row)'),
    ...both('v3a', "v3, (a) commander's mix"),
    ...PLAN_BLEND_SHARES.flatMap((s) => [
      ...both(sourceB(s), `v3, (b) best-covered theme at ${shareName(s)}`),
      ...both(sourceC(s), `v3, (c) strongest deck at ${shareName(s)}`),
    ]),
    { id: 'reference', label: 'v2 + plan-filtered pairs (reference)' },
    { id: 'contrarian', label: 'contrarian control' },
    { id: 'blend', label: 'hand-weighted blend' },
  ];
}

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
}

interface DeckRow {
  id: string;
  key: string;
  typicality: number;
  donors: number;
  /** Share of the deck's nonland and distinctive cards that reach the build's pool at all. */
  coverage: number;
  distinctiveCoverage: number | null;
  /** Distinctive coverage with the plan list (commander's mix) at each of `PLAN_POOL_REPORT_SIZES`. */
  planCoverage: (number | null)[];
  /** Of the distinctive cards the base pool misses, the share the plan fit keeps at all, and the share at lift above
   * `PLAN_POOL_MIN_LIFT` under the commander's mix (what the plan list can reach); null when none is missed. */
  missedKnown: number | null;
  missedLifted: number | null;
  /** Theme candidates found for the commander. */
  candidates: number;
  /** The candidate the deck's own whole-deck fold-in weighs most (diagnostic only), and (b)'s and (c)'s picks. */
  ownLead: number | null;
  pickB: number | null;
  pickC: Record<string, number | null>;
  arms: Record<string, ArmGrade>;
}

interface Grader {
  data: Data;
  tagsOf: (id: number) => readonly number[];
}

function gradeArm(
  built: Built,
  deck: EvalDeck,
  nonland: readonly number[],
  distinctive: readonly number[],
  binder: Binder,
  g: Grader,
): ArmGrade {
  const { data } = g;
  const own = new Set(deck.cardIds);
  const builtNonland = [...built.nonbasic].filter((id) => data.nonland.has(id));
  const share = (ids: readonly number[]) => ids.filter((id) => built.nonbasic.has(id)).length / ids.length;
  const shape = gradeBuild(built, deck, data);
  const tags = tagConcentration(builtNonland, nonland, g.tagsOf);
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
  /** The plan factorial (Task 5); without it, Task 1's arms. */
  plans?: RebuildPlans | null;
  /** Graded decks; `REBUILD_DECKS` by default. */
  decks?: number;
  /** One line on the run's data and split, for the report. */
  describe: string;
  final: boolean;
}

/** Runs the rebuild test and writes `rebuild-<time>.md` under MTG_DATA_DIR/reports. Returns the report's path. */
export function runRebuild(input: RebuildInput): string {
  const { data, brackets, base, heldOut, settings } = input;
  const e = settings.eval;
  const clock = startClock();
  const learnedSettings: Settings = { ...settings, scoring: input.learnedScoring };
  const plans = input.plans ?? null;
  const v3Settings: Settings | null = plans ? { ...settings, scoring: plans.v3Scoring } : null;
  const arms = plans ? planArms() : BASE_ARMS;
  const isNonland = (id: number) => data.nonland.has(id);
  const roleTags = new Set(data.roleTargets.map((t) => t.roleId));
  const roleIndexes = new Set(input.tagIds.flatMap((id, i) => (roleTags.has(id) ? [i] : [])));
  const grader: Grader = { data, tagsOf: (id) => (input.cardTags.get(id) ?? []).filter((t) => !roleIndexes.has(t)) };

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

  const rows: DeckRow[] = [];
  clock.time('builds', () => {
    for (const [key, group] of groupBy(graded, (d) => d.key)) {
      const commanderIds = group[0]?.commanderIds ?? [];
      const identity = group[0]?.identity ?? 0;
      const set = setModel(commanderIds, training, settings, data);
      const rate = (id: number) => commanderRateOf(set.rates(id));
      const staples = set.colours.filter(isNonland).slice(0, BINDER_STAPLES);
      const fits = (id: number) => eligibleCandidate(data.cards.get(id), set.mask);

      // The commander's plan pieces, shared by its decks: its mix, its theme candidates and every mixture's context.
      const found = commanders?.byCommander.get(key)?.mix ?? commanders?.byIdentity.get(identity) ?? null;
      if (model && !found) noMix += group.length;
      const mix = model ? (found ?? new Float32Array(model.k).fill(1 / model.k)) : null;
      const candidates = model && mix ? themeCandidates(mix, commanders?.byIdentity.get(identity) ?? null, packages, PLAN_CANDIDATES) : [];
      const contexts = new Map<string, PlanContext>();
      const contextFor = (name: string, theta: () => Float32Array): PlanContext => {
        const known = contexts.get(name);
        if (known) return known;
        const made = planContextOf(model as PlanModel, theta(), identity);
        if (made.fallback) fallbacks++;
        contexts.set(name, made.plan);
        return made.plan;
      };
      const reference =
        model && training.pairs && candidates[0] !== undefined
          ? onPlanPairs(training.pairs.global, onPlanCards(model, candidates[0], REFERENCE_ON_PLAN_LIFT))
          : null;

      for (const deck of group) {
        const nonland = deck.cardIds.filter(isNonland);
        if (nonland.length === 0) continue;
        const distinctive = distinctiveCards(nonland, rate);
        const drawn = drawDonors(deck, donors, BINDER_DONOR_DECKS, e.seed);
        const binder = binderFor(deck, drawn, staples, isNonland);
        const owned = binder.collection;
        const bracket = estimateDeck(deck, data, brackets);
        const build = (s: Settings, options?: BuildOptions) =>
          buildFor(commanderIds, bracket, set, s, data, brackets, deck.month, owned, options);
        const grade = (built: Built) => gradeArm(built, deck, nonland, distinctive, binder, grader);

        const v2 = build(learnedSettings);
        const blend = build(settings);
        // The control takes v2's pool and v2's lands, and as many nonland cards as v2 built, lowest commander rate first.
        const v2Lands = [...v2.nonbasic].filter((id) => !isNonland(id));
        const picks = contrarianPick(v2.poolIds, rate, isNonland, v2.nonbasic.size - v2Lands.length);
        const contrarianCards = [...picks, ...v2Lands];
        const contrarian: Built = {
          poolIds: v2.poolIds,
          nonbasic: new Set(contrarianCards),
          lands: v2.lands,
          basics: v2.basics,
          roles: roleCounts(contrarianCards, data),
        };
        const pool = new Set(v2.poolIds);
        const reached = (ids: readonly number[], extra: ReadonlySet<number> = new Set()) =>
          ids.filter((id) => pool.has(id) || extra.has(id)).length / ids.length;
        const grades: Record<string, ArmGrade> = { v2: grade(v2), contrarian: grade(contrarian), blend: grade(blend) };
        const row: DeckRow = {
          id: deck.id,
          key,
          typicality: typicality(nonland, rate),
          donors: drawn.length,
          coverage: reached(nonland),
          distinctiveCoverage: distinctive.length > 0 ? reached(distinctive) : null,
          planCoverage: [],
          missedKnown: null,
          missedLifted: null,
          candidates: candidates.length,
          ownLead: null,
          pickB: null,
          pickC: {},
          arms: grades,
        };

        if (model && mix && v3Settings) {
          // The plan list: owned cards outside the base pool, in the commander's colours, by lift under the mixture.
          const keep = (id: number) => isNonland(id) && !pool.has(id) && !commanderIds.includes(id) && fits(id);
          const listFor = (plan: PlanContext, size: number = PLAN_POOL_SIZE) => planPoolList((id) => plan(id).lift, owned, keep, size);
          const mixPlan = contextFor('a', () => mix);
          const widest = listFor(mixPlan, Math.max(...PLAN_POOL_REPORT_SIZES));
          row.planCoverage = PLAN_POOL_REPORT_SIZES.map((size) =>
            distinctive.length > 0 ? reached(distinctive, new Set(widest.slice(0, size))) : null,
          );
          const missed = distinctive.filter((id) => !pool.has(id));
          if (missed.length > 0) {
            row.missedKnown = missed.filter((id) => model.byCard.has(id)).length / missed.length;
            row.missedLifted = missed.filter((id) => mixPlan(id).lift > PLAN_POOL_MIN_LIFT).length / missed.length;
          }

          grades[withPool('v2')] = grade(build(learnedSettings, { planPool: listFor(mixPlan) }));
          grades.v3a = grade(build(v3Settings, { plan: mixPlan }));
          grades[withPool('v3a')] = grade(build(v3Settings, { plan: mixPlan, planPool: listFor(mixPlan) }));
          grades.reference = reference ? grade(build(learnedSettings, { globalPairs: reference })) : grades.v2!;

          const folded = foldIn(model, nonland, identity);
          row.ownLead = argmax(candidates.map((p) => folded[p]!));
          row.pickB = argmax(candidates.map((p) => planCoverage(model, p, owned, fits)));
          for (const share of PLAN_BLEND_SHARES) {
            const off: { built: Built; grade: ArmGrade }[] = [];
            const on: { built: Built; grade: ArmGrade }[] = [];
            for (const p of candidates) {
              const plan = contextFor(`${p}@${share}`, () => blendTheta(mix, p, share));
              const without = build(v3Settings, { plan });
              const withList = build(v3Settings, { plan, planPool: listFor(plan) });
              off.push({ built: without, grade: grade(without) });
              on.push({ built: withList, grade: grade(withList) });
            }
            for (const [cells, suffix] of [
              [off, ''],
              [on, POOL],
            ] as const) {
              const pickC = argmax(cells.map((c) => c.built.meanScore ?? 0));
              row.pickC[`${sourceC(share)}${suffix}`] = pickC;
              // Without a theme candidate, (b) and (c) build as (a).
              const fallback = suffix ? grades[withPool('v3a')]! : grades.v3a!;
              grades[`${sourceB(share)}${suffix}`] = row.pickB === null ? fallback : cells[row.pickB]!.grade;
              grades[`${sourceC(share)}${suffix}`] = pickC === null ? fallback : cells[pickC]!.grade;
            }
          }
        }
        rows.push(row);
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
  const control = all.arms.contrarian!.recovery.mean;
  const v2Recovery = all.arms.v2!.recovery.mean;
  const valid = control < v2Recovery;
  const lines = [
    plans ? '# Rebuild test: plan-aware Build' : '# Rebuild test',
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
  if (plans && spread) {
    lines.push(...planMethodLines(plans, rows, spread, packages, fallbacks, noMix, data, e));
    const best = bestShare(summaries[0]!);
    lines.push(...shareLines(summaries, groups, best));
    for (const [i, g] of groups.entries()) {
      const s = summaries[i]!;
      lines.push(
        '',
        `## ${g.title} (${g.rows.length} decks, ${s.commanders} commanders)`,
        '',
        coverageLine(s, g.rows),
        '',
        ...armTable(s, mainArms(arms, best)),
      );
      lines.push('', `### The factorial at share ${shareName(best)}`, '', ...factorialLines(g.rows, best, e));
    }
  } else {
    for (const [i, g] of groups.entries()) {
      const s = summaries[i]!;
      lines.push(
        '',
        `## ${g.title} (${g.rows.length} decks, ${s.commanders} commanders)`,
        '',
        coverageLine(s, g.rows),
        '',
        ...armTable(s, arms),
      );
    }
  }
  lines.push('', `Time: ${timings(clock.ms)}.`, '');
  const report = lines.join('\n');
  const dir = path.join(DATA_DIR, 'reports');
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `rebuild-${new Date().toISOString().replace(/[:.]/g, '-')}.md`);
  writeFileSync(file, report);
  console.log(report);
  return file;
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
          },
        ];
      }),
    ),
  };
}

const signed = (i: Interval) =>
  `${i.mean >= 0 ? '+' : ''}${(i.mean * 100).toFixed(1)} (${(i.low * 100).toFixed(1)} to ${(i.high * 100).toFixed(1)})`;
const interval = (i: Interval) => `${pct(i.mean)} (${pct(i.low)}–${pct(i.high)})`;

function coverageLine(s: Summary, rows: readonly DeckRow[]): string {
  const line = `Pool coverage: ${pct(s.coverage)} of the decks' nonland cards and ${pct(s.distinctiveCoverage)} of their distinctive cards reach the build's pool at all.`;
  if (!rows.some((r) => r.planCoverage.length > 0)) return line;
  const sizes = PLAN_POOL_REPORT_SIZES.map((size, i) => {
    const means = [...groupBy(rows, (r) => r.key).values()].flatMap((decks) => {
      const xs = decks.flatMap((r) => {
        const v = r.planCoverage[i];
        return v === null || v === undefined ? [] : [v];
      });
      return xs.length === 0 ? [] : [mean(xs)];
    });
    return `${size} cards ${pct(mean(means))}`;
  });
  const plain = (pick: (r: DeckRow) => number | null) =>
    mean(
      [...groupBy(rows, (r) => r.key).values()].flatMap((decks) => {
        const xs = decks.flatMap((r) => {
          const v = pick(r);
          return v === null ? [] : [v];
        });
        return xs.length === 0 ? [] : [mean(xs)];
      }),
    );
  return (
    `${line} With the plan list under the commander's mix, distinctive coverage reaches: ${sizes.join(', ')} (builds use ${PLAN_POOL_SIZE}). ` +
    `Of the distinctive cards the base pool misses, the plan fit keeps ${pct(plain((r) => r.missedKnown))} at all and ${pct(plain((r) => r.missedLifted))} ` +
    `sit above lift ${PLAN_POOL_MIN_LIFT} under the commander's mix.`
  );
}

function armTable(s: Summary, arms: readonly ArmDef[]): string[] {
  return [
    '| Arm | Recovery | vs v2, points | Distinctive recovery | vs v2, points | Staple intrusion | Donor cards | Land error | Basic error | Role error | Curve error | Largest tag (deck) | Tag excess |',
    '|---|---|---|---|---|---|---|---|---|---|---|---|---|',
    ...arms.map(({ id, label }) => {
      const a = s.arms[id]!;
      const vs = (i: Interval) => (id === 'v2' ? '' : signed(i));
      return (
        `| ${label} | ${interval(a.recovery)} | ${vs(a.recoveryVsV2)} | ${interval(a.distinctive)} | ${vs(a.distinctiveVsV2)} | ` +
        `${a.stapleIntrusion.toFixed(1)} | ${a.donorIntrusion.toFixed(1)} | ${a.landError.toFixed(1)} | ${a.basicError.toFixed(1)} | ` +
        `${a.roleError.toFixed(2)} | ${a.curveError.toFixed(1)} | ${a.tagLargest.toFixed(1)} (${a.tagDeckAtLargest.toFixed(1)}) | ${a.tagExcess.toFixed(1)} |`
      );
    }),
  ];
}

/** The share (b) and (c) are read at: the one under which (c) with the plan pool recovers most distinctive cards on minority decks. */
function bestShare(minority: Summary): number {
  const distinctive = (s: number) => minority.arms[withPool(sourceC(s))]!.distinctive.mean;
  return PLAN_BLEND_SHARES.reduce<number>((best, s) => (distinctive(s) > distinctive(best) ? s : best), PLAN_BLEND_SHARES[0]);
}

function shareLines(summaries: readonly Summary[], groups: readonly { title: string }[], best: number): string[] {
  const lines = [
    '',
    '## The blend share',
    '',
    `(b) and (c) blend the chosen theme into the commander's mix at each share. Distinctive recovery against v2, points:`,
    '',
    `| Share | ${groups.map((g) => `${g.title}: (b) / (b) + pool / (c) / (c) + pool`).join(' | ')} |`,
    `|---|${groups.map(() => '---').join('|')}|`,
  ];
  for (const s of PLAN_BLEND_SHARES) {
    const ids = [sourceB(s), withPool(sourceB(s)), sourceC(s), withPool(sourceC(s))];
    lines.push(
      `| ${shareName(s)} | ${summaries.map((sum) => ids.map((id) => signed(sum.arms[id]!.distinctiveVsV2)).join(' / ')).join(' | ')} |`,
    );
  }
  lines.push(
    '',
    `Read at ${shareName(best)}: the share under which (c) with the plan pool recovers the most distinctive cards on minority decks. A choice for Task 7.`,
  );
  return lines;
}

function mainArms(arms: readonly ArmDef[], share: number): ArmDef[] {
  const shown = new Set([
    'v2',
    withPool('v2'),
    'v3a',
    withPool('v3a'),
    sourceB(share),
    withPool(sourceB(share)),
    sourceC(share),
    withPool(sourceC(share)),
    'reference',
    'contrarian',
    'blend',
  ]);
  return arms.filter((a) => shown.has(a.id));
}

/** Main effects and interactions of the 2 × 4 factorial, paired per deck, means over commanders. */
function factorialLines(rows: readonly DeckRow[], share: number, e: EvalConfig): string[] {
  const scorers = [
    { id: 'v3a', label: "v3 (a) commander's mix" },
    { id: sourceB(share), label: 'v3 (b) best-covered theme' },
    { id: sourceC(share), label: 'v3 (c) strongest deck' },
  ];
  const every = ['v2', ...scorers.map((s) => s.id)];
  const lines: string[] = [];
  for (const [metric, label] of [
    ['recovery', 'recovery'],
    ['distinctive', 'distinctive recovery'],
  ] as const) {
    const m = (r: DeckRow, arm: string) => r.arms[arm]![metric];
    const poolEffect = (r: DeckRow, arm: string) => minus(m(r, withPool(arm)), m(r, arm));
    const meanOf = (xs: (number | null)[]) => (xs.some((x) => x === null) ? null : mean(xs as number[]));
    const pool = overCommanders(rows, (r) => meanOf(every.map((a) => poolEffect(r, a))), e);
    lines.push(`- **Plan pool, ${label}:** ${signed(pool)} points, averaged over the four scorers.`);
    for (const s of scorers) {
      const main = overCommanders(
        rows,
        (r) => meanOf([minus(m(r, s.id), m(r, 'v2')), minus(m(r, withPool(s.id)), m(r, withPool('v2')))]),
        e,
      );
      const inter = overCommanders(rows, (r) => minus(poolEffect(r, s.id), poolEffect(r, 'v2')), e);
      lines.push(
        `- **${s.label} over v2, ${label}:** ${signed(main)} points, averaged over pool off and on; the plan pool helps it ${signed(inter)} points more than it helps v2 (interaction).`,
      );
    }
  }
  return lines;
}

function planMethodLines(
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
  const agree = (pick: (r: DeckRow) => number | null) => overCommanders(several, (r) => (pick(r) === r.ownLead ? 1 : 0), e);
  const ranked = [...packages].sort((a, b) => spread.topShare[a]! - spread.topShare[b]! || a - b);
  const themes = [...spread.topShare.keys()].filter((p) => !packages.has(p));
  const median = (xs: readonly number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)] ?? 0;
  const effective = (ps: readonly number[]) => Math.round(median(ps.map((p) => spread.effectiveCommanders[p]!)));
  const middle = PLAN_BLEND_SHARES[1];
  return [
    '',
    '## Plans in Build',
    '',
    `Plan fit ${plans.name}; v3 row ${plans.v3Note}. The v3 row scores each candidate with v2's features plus its plan lift and plan probability under the ` +
      `build's mixture θ, held for the whole build. (a) θ is the commander's plan mix. (b) θ blends into the commander's mix the theme whose ${PLAN_COVERAGE_CARDS} ` +
      `top cards by lift (in the commander's colours) the collection holds the largest share of. (c) builds once per theme candidate and keeps the build with ` +
      `the highest mean score over its picked nonland cards, each build scored under its own θ. Candidates are the commander's top ${PLAN_CANDIDATES} themes by ` +
      `its mix, among the plans its decks play at least as much as its colours' decks do. The plan pool adds up to ${PLAN_POOL_SIZE} owned nonland cards outside ` +
      `the commander's and colours' lists, highest lift under θ first, lift above ${PLAN_POOL_MIN_LIFT}; for v2 it uses the commander's mix. The reference is v2 ` +
      `with the all-deck pairs cut to those whose two cards both sit at lift ${REFERENCE_ON_PLAN_LIFT} or more in the commander's top theme (the Gwen session's ` +
      `plan-filtered pairs); the commander's own pairs stay.`,
    '',
    `**Theme, not package.** A package rides along in many commanders' mixes and leads almost none: a plan is a package when the commanders whose top plan ` +
      `it is hold under ${pct(PACKAGE_MAX_TOP_SHARE)} of its mass over every commander's mix (decks weighted). ${packages.size} of ${model.k} plans are packages ` +
      `(median ${effective(ranked)} effective commanders, against ${effective(themes)} for themes); none is ever a candidate. By the share their leading ` +
      `commanders hold, lowest first:`,
    '',
    ...ranked.map(
      (p) =>
        `- plan ${p}: ${pct(spread.topShare[p]!)}, ${Math.round(spread.effectiveCommanders[p]!)} effective commanders; first cards ${topCards(p)}`,
    ),
    '',
    `Theme candidates per deck: ${mean(rows.map((r) => r.candidates)).toFixed(2)} on average; ${rows.filter((r) => r.candidates === 0).length} decks have none ` +
      `and build (b) and (c) as (a). ${noMix} decks' commanders had no plan mix (uniform θ); ${fallbacks} mixtures had colours the fit never saw.`,
    '',
    `Diagnostic only (never an input): among ${several.length} decks with two or more candidates, (b) picks the candidate the deck's own whole-deck fold-in ` +
      `weighs most in ${interval(agree((r) => r.pickB))} of decks, and (c) with the plan pool at ${shareName(middle)} in ` +
      `${interval(agree((r) => r.pickC[withPool(sourceC(middle))] ?? null))}; picking at random would agree about ` +
      `${pct(mean(several.map((r) => 1 / r.candidates)))} of the time.`,
  ];
}
