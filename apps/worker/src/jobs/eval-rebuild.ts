import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import {
  bootstrapMean,
  sample,
  seededRandom,
  type CardPlayRates,
  type EvalConfig,
  type Interval,
  type ScoringConfig,
} from '@mtg/core/scoring';
import type { BracketData } from '../lib/bracket-data';
import { DATA_DIR } from '../lib/config';
import {
  aggregate,
  buildFor,
  buildTraining,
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
 * Every rate, pair and donor deck comes from the base alone; the graded deck never feeds its own statistics. Reads only;
 * the report holds aggregates, never a decklist.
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

const ARMS = ['v2', 'contrarian', 'blend'] as const;
type Arm = (typeof ARMS)[number];
const ARM_LABELS: Record<Arm, string> = {
  v2: 'v2 (learned row)',
  contrarian: 'contrarian control',
  blend: 'hand-weighted blend',
};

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
// The run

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
}

interface DeckRow {
  id: string;
  key: string;
  typicality: number;
  donors: number;
  /** Share of the deck's nonland and distinctive cards that reach the build's pool at all. */
  coverage: number;
  distinctiveCoverage: number | null;
  arms: Record<Arm, ArmGrade>;
}

function gradeArm(
  built: Built,
  deck: EvalDeck,
  nonland: readonly number[],
  distinctive: readonly number[],
  binder: Binder,
  data: Data,
): ArmGrade {
  const own = new Set(deck.cardIds);
  const builtNonland = [...built.nonbasic].filter((id) => data.nonland.has(id));
  const share = (ids: readonly number[]) => ids.filter((id) => built.nonbasic.has(id)).length / ids.length;
  const shape = gradeBuild(built, deck, data);
  return {
    recovery: share(nonland),
    distinctive: distinctive.length > 0 ? share(distinctive) : null,
    stapleIntrusion: builtNonland.filter((id) => !own.has(id) && binder.stapleCards.has(id)).length,
    donorIntrusion: builtNonland.filter((id) => !own.has(id) && binder.donorCards.has(id)).length,
    landError: shape.landError,
    basicError: shape.basicError,
    roleError: shape.roleError,
  };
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
  const isNonland = (id: number) => data.nonland.has(id);

  const training = clock.time('rates', () => buildTraining(aggregate(base, data, brackets), data));
  const trainingDecks = groupBy(base, (d) => d.key);
  training.pairs = clock.time('pairs', () => trainingPairs(base, trainingDecks, data, settings.pairs));
  const eligible = heldOut.filter((d) => (trainingDecks.get(d.key)?.length ?? 0) >= REBUILD_MIN_COMMANDER_DECKS);
  const graded = sample(eligible, REBUILD_DECKS, seededRandom(seedFor(e.seed, SAMPLE_SALT, 'graded')));
  const donors = donorIndex(base);
  console.log(`eval:ranker --rebuild: ${graded.length} decks graded of ${eligible.length} eligible (${heldOut.length} held out).`);

  const rows: DeckRow[] = [];
  clock.time('builds', () => {
    for (const [key, group] of groupBy(graded, (d) => d.key)) {
      const commanderIds = group[0]?.commanderIds ?? [];
      const model = setModel(commanderIds, training, settings, data);
      const rate = (id: number) => commanderRateOf(model.rates(id));
      const staples = model.colours.filter(isNonland).slice(0, BINDER_STAPLES);
      for (const deck of group) {
        const nonland = deck.cardIds.filter(isNonland);
        if (nonland.length === 0) continue;
        const distinctive = distinctiveCards(nonland, rate);
        const drawn = drawDonors(deck, donors, BINDER_DONOR_DECKS, e.seed);
        const binder = binderFor(deck, drawn, staples, isNonland);
        const bracket = estimateDeck(deck, data, brackets);
        const v2 = buildFor(commanderIds, bracket, model, learnedSettings, data, brackets, deck.month, binder.collection);
        const blend = buildFor(commanderIds, bracket, model, settings, data, brackets, deck.month, binder.collection);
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
        const reached = (ids: readonly number[]) => ids.filter((id) => pool.has(id)).length / ids.length;
        rows.push({
          id: deck.id,
          key,
          typicality: typicality(nonland, rate),
          donors: drawn.length,
          coverage: reached(nonland),
          distinctiveCoverage: distinctive.length > 0 ? reached(distinctive) : null,
          arms: {
            v2: gradeArm(v2, deck, nonland, distinctive, binder, data),
            contrarian: gradeArm(contrarian, deck, nonland, distinctive, binder, data),
            blend: gradeArm(blend, deck, nonland, distinctive, binder, data),
          },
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
  const all = summarize(rows, e);
  const control = all.arms.contrarian.recovery.mean;
  const v2Recovery = all.arms.v2.recovery.mean;
  const valid = control < v2Recovery;
  const lines = [
    '# Rebuild test',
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
      `and basic errors are v2's.`,
  ];
  for (const g of groups) {
    const s = g === groups[1] ? all : summarize(g.rows, e);
    lines.push(
      '',
      `## ${g.title} (${g.rows.length} decks, ${s.commanders} commanders)`,
      '',
      `Pool coverage: ${pct(s.coverage)} of the decks' nonland cards and ${pct(s.distinctiveCoverage)} of their distinctive cards reach the build's pool at all.`,
      '',
      '| Arm | Recovery | vs v2, points | Distinctive recovery | vs v2, points | Staple intrusion | Donor cards | Land error | Basic error | Role error |',
      '|---|---|---|---|---|---|---|---|---|---|',
    );
    for (const arm of ARMS) {
      const a = s.arms[arm];
      lines.push(
        `| ${ARM_LABELS[arm]} | ${interval(a.recovery)} | ${arm === 'v2' ? '' : signed(a.recoveryVsV2)} | ${interval(a.distinctive)} | ` +
          `${arm === 'v2' ? '' : signed(a.distinctiveVsV2)} | ${a.stapleIntrusion.toFixed(1)} | ${a.donorIntrusion.toFixed(1)} | ` +
          `${a.landError.toFixed(1)} | ${a.basicError.toFixed(1)} | ${a.roleError.toFixed(2)} |`,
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
}

/** Means over commanders (each commander's decks first), with intervals paired against v2. */
function summarize(rows: readonly DeckRow[], e: EvalConfig) {
  const byKey = [...groupBy(rows, (r) => r.key).values()];
  const keyMean = (pick: (r: DeckRow) => number | null) =>
    byKey.map((decks) => {
      const xs = decks.flatMap((r) => {
        const v = pick(r);
        return v === null ? [] : [v];
      });
      return xs.length === 0 ? null : mean(xs);
    });
  const present = (xs: readonly (number | null)[]) => xs.filter((x): x is number => x !== null);
  const boot = (xs: readonly number[]) => bootstrapMean(xs, e.bootstrapResamples, e.seed);
  const paired = (a: readonly (number | null)[], b: readonly (number | null)[]) =>
    boot(a.flatMap((x, i) => (x === null || b[i] === null || b[i] === undefined ? [] : [x - (b[i] as number)])));
  const v2Recovery = keyMean((r) => r.arms.v2.recovery);
  const v2Distinctive = keyMean((r) => r.arms.v2.distinctive);
  const arms = Object.fromEntries(
    ARMS.map((arm): [Arm, ArmSummary] => {
      const recovery = keyMean((r) => r.arms[arm].recovery);
      const distinctive = keyMean((r) => r.arms[arm].distinctive);
      const plain = (pick: (g: ArmGrade) => number) => mean(present(keyMean((r) => pick(r.arms[arm]))));
      return [
        arm,
        {
          recovery: boot(present(recovery)),
          recoveryVsV2: paired(recovery, v2Recovery),
          distinctive: boot(present(distinctive)),
          distinctiveVsV2: paired(distinctive, v2Distinctive),
          stapleIntrusion: plain((g) => g.stapleIntrusion),
          donorIntrusion: plain((g) => g.donorIntrusion),
          landError: plain((g) => g.landError),
          basicError: plain((g) => g.basicError),
          roleError: plain((g) => g.roleError),
        },
      ];
    }),
  ) as Record<Arm, ArmSummary>;
  return {
    commanders: byKey.length,
    coverage: mean(present(keyMean((r) => r.coverage))),
    distinctiveCoverage: mean(present(keyMean((r) => r.distinctiveCoverage))),
    arms,
  };
}

const signed = (i: Interval) =>
  `${i.mean >= 0 ? '+' : ''}${(i.mean * 100).toFixed(1)} (${(i.low * 100).toFixed(1)} to ${(i.high * 100).toFixed(1)})`;
const interval = (i: Interval) => `${pct(i.mean)} (${pct(i.low)}–${pct(i.high)})`;
