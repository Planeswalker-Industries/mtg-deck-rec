import { limitOver } from '@mtg/core/commander';
import type { BasicColour, EvalConfig } from '@mtg/core/scoring';
import type { BuildChecklist } from './build-checklist';
import {
  HEALTH_CHECKS,
  healthReader,
  pairShare,
  readsBetter,
  shareCell,
  type CheckValues,
  type HealthCheck,
  type HealthData,
  type HealthDeck,
  type PairShare,
} from './deck-health';
import { GAMES_PER_DECK } from './deck-sim';
import { seedFor } from './eval-holdout';
import { SCORE_DAMAGE_MIN_SHARE, SCORE_UPGRADES_MIN_SHARE, scoreReader, type HealthScoreRow, type ScoreResult } from './health-score';

/**
 * Build's two scorers on the deck-health checks (T132): the part of the rebuild test's `--live --health` run that reads
 * every build, and the player's own deck, by the kept checks (`deck-health.ts`) and the fitted score (`health-score.ts`),
 * and says which scorer's builds work better.
 *
 * A pair is two decks for one commander from the same cards: the two scorers' builds, or a build and the player's deck.
 * The answer per mode is the share of pairs where the first reads better on the score, as a mean over commanders (over
 * collections for the real ones) with its interval: one scorer is better when the interval lies clear of an even split,
 * and otherwise there is no clear difference. Recovery, the Build checklist's broken rules and the bracket reached stand
 * beside it as guards.
 *
 * The score's own values are never written: with the checks' means beside them they would give its weights away. Only
 * which deck it picks is.
 */

/**
 * Games per build and per player's deck: what each intact deck played when the score was judged (`GAMES_PER_DECK`), so
 * its final-half figures say how far to trust these readings too.
 */
export const GAMES_PER_BUILD = GAMES_PER_DECK;
/**
 * One paired build in this many has its first arm's build read a second time, from other shuffles: about 400 pairs per
 * mode in a 2,000-deck run, enough to say how often the simulation's noise alone changes an answer.
 */
export const REREAD_EVERY_ROWS = 5;
/** An even split: an interval that holds it is no clear difference. */
const EVEN_SPLIT = 0.5;
const SEED_SALT = 'rebuild-health';

/** What one deck reads: every kept check, and the score. */
export type Reading = CheckValues & { score: number };
type Measure = HealthCheck & { key: keyof Reading };

const SCORE_MEASURE: Measure = { key: 'score', label: 'Health score', better: 'higher' };
/** The score first, then the checks in their own order. */
const MEASURES: readonly Measure[] = [SCORE_MEASURE, ...HEALTH_CHECKS];

/** A build's basic lands by colour, as it chose them. */
export function basicsOf(
  entries: readonly { id: number; quantity: number }[],
  basics: ReadonlyMap<BasicColour, { summary: { id: number } }>,
): Map<BasicColour, number> {
  const colourOf = new Map([...basics].map(([colour, card]) => [card.summary.id, colour] as const));
  const out = new Map<BasicColour, number>();
  for (const { id, quantity } of entries) {
    const colour = colourOf.get(id);
    if (colour === undefined) throw new Error(`rebuild health: card ${id} among a build's basics is not a basic land.`);
    out.set(colour, (out.get(colour) ?? 0) + quantity);
  }
  return out;
}

/** A build as the checks read it: its commanders, the cards it picked and the basics it chose. */
export const builtDeck = (
  commanderIds: readonly number[],
  built: { nonbasic: ReadonlySet<number>; basicEntries: readonly { id: number; quantity: number }[] },
  basics: ReadonlyMap<BasicColour, { summary: { id: number } }>,
): HealthDeck => ({ commanderIds: [...commanderIds], cardIds: [...built.nonbasic], basics: basicsOf(built.basicEntries, basics) });

/**
 * The deck with its cards and basics by id and colour. A shuffle deals positions, so two builds of the same cards play the
 * same games from one seed only when both are listed in one order.
 */
export const inFixedOrder = (deck: HealthDeck): HealthDeck => ({
  ...deck,
  cardIds: [...deck.cardIds].sort((a, b) => a - b),
  basics: new Map([...deck.basics].sort(([a], [b]) => a.localeCompare(b))),
});

/**
 * Reads decks by every check and the score, `GAMES_PER_BUILD` games each. A deck's games come from the run's seed, what
 * the deck is (`salt`: the mode and the arm, or the player's own) and whose it is (`id`), so a run repeats exactly.
 */
export function buildReader(data: HealthData, row: HealthScoreRow, seed: number): (deck: HealthDeck, salt: string, id: string) => Reading {
  const read = healthReader(data);
  const scoreOf = scoreReader(row);
  return (deck, salt, id) => {
    const values = read(deck, GAMES_PER_BUILD, seedFor(seed, `${SEED_SALT}:${salt}`, id));
    return { ...values, score: scoreOf(values) };
  };
}

/**
 * The rules a build broke on the Build checklist: each bracket limit it is over at the bracket asked (a limit its
 * commanders alone break is no fault of the build's), each complete combo above that bracket, and each thing that makes
 * it not a legal deck.
 */
export const brokenRules = (checklist: Pick<BuildChecklist, 'limits' | 'commanderBreaks' | 'combosOver' | 'issues'>): number =>
  checklist.limits.filter((use) => limitOver(use) && !checklist.commanderBreaks.includes(use.key)).length +
  checklist.combosOver +
  new Set(checklist.issues).size;

/** One arm's build in a pair. */
export interface BuildHealth {
  reading: Reading;
  /** `brokenRules` of its Build checklist. */
  brokenRules: number;
  /** The bracket Build reads its deck at (our rules and its power, as the site shows it), less the bracket asked: 0 reached it. */
  reach: number;
}

/** The two arms' builds for one commander from one pool of cards. */
export interface HealthRow {
  /** What an interval resamples: the commander, or for a real collection the collection. */
  group: string;
  /** By arm id. */
  arms: Readonly<Record<string, BuildHealth>>;
  /** The player's own deck; null where there is none (a real collection). */
  own: Reading | null;
  /** The share of the first arm's nonland cards that the second arm's build holds too. */
  shared: number;
  /** The first arm's build read again from other shuffles, on one row in `REREAD_EVERY_ROWS`; null on the others. */
  again: Reading | null;
}

export interface HealthArm {
  id: string;
  /** As a sentence names it: "the blend". */
  name: string;
}

export interface HealthMode {
  title: string;
  /** As a sentence says it: "from a binder". */
  words: string;
  /** What a share's interval resamples. */
  over: 'commanders' | 'collections';
  /** Whether the mode builds from a collection: where T129 asks its question. */
  fromCollection: boolean;
  rows: readonly HealthRow[];
  /** Recovery and distinctive recovery per arm id, as the run's own tables show them; null where there is no answer key. */
  recovery: Readonly<Record<string, { recovery: string; distinctive: string }>> | null;
  /** The two arms this mode's pairs read, first against second, where they are not the report's (`HealthReportInput.arms`). */
  arms?: readonly [HealthArm, HealthArm];
}

/** Which arm's builds read better on a measure: the first, the second, or neither clearly. */
export type Answer = 'first' | 'second' | 'none';

/** One arm is better when the share's interval lies clear of an even split; an interval that holds it is no clear difference. */
export const answerOf = (share: PairShare): Answer =>
  share.commanders === 0 ? 'none' : share.low > EVEN_SPLIT ? 'first' : share.high < EVEN_SPLIT ? 'second' : 'none';

export interface MeasureResult {
  measure: HealthCheck;
  /** The share of pairs where the first arm's build reads better than the second's. */
  arms: PairShare;
  /** Each arm's build against the player's own deck, in the arms' order. */
  overOwn: [PairShare, PairShare];
  /** Means over groups: the first arm's builds, the second's, and the players' decks (null without any). */
  means: [number, number, number | null];
  /** Of the builds read a second time, the share whose answer against the second arm stood; null with none read again. */
  stood: number | null;
}

export interface ModeResult {
  mode: HealthMode;
  groups: number;
  /** The score, then each check. */
  measures: MeasureResult[];
  /** On the score. */
  answer: Answer;
}

const meanOf = (values: readonly number[]) => (values.length === 0 ? 0 : values.reduce((a, b) => a + b, 0) / values.length);

type Evaluation = Pick<EvalConfig, 'bootstrapResamples' | 'seed'>;

/** One mode's pairs on every measure. */
export function readMode(mode: HealthMode, arms: readonly [HealthArm, HealthArm], e: Evaluation): ModeResult {
  const byGroup = new Map<string, HealthRow[]>();
  for (const row of mode.rows) {
    const rows = byGroup.get(row.group);
    if (rows) rows.push(row);
    else byGroup.set(row.group, [row]);
  }
  const groups = [...byGroup.values()];
  const first = (row: HealthRow) => row.arms[arms[0].id]?.reading ?? null;
  const second = (row: HealthRow) => row.arms[arms[1].id]?.reading ?? null;
  const own = (row: HealthRow) => row.own;
  type ReadingOf = (row: HealthRow) => Reading | null;
  const share = (measure: Measure, favoured: ReadingOf, other: ReadingOf) =>
    pairShare(
      measure,
      groups.map((rows) =>
        rows.flatMap((row) => {
          const a = favoured(row);
          const b = other(row);
          return a && b ? [{ favoured: a, other: b }] : [];
        }),
      ),
      e.bootstrapResamples,
      e.seed,
    );
  /** The mean over groups of each group's mean; null when no row has the deck. */
  const level = (measure: Measure, pick: ReadingOf) => {
    const means = groups.flatMap((rows) => {
      const values = rows.flatMap((row) => {
        const reading = pick(row);
        return reading ? [reading[measure.key]] : [];
      });
      return values.length === 0 ? [] : [meanOf(values)];
    });
    return means.length === 0 ? null : meanOf(means);
  };
  const reread = mode.rows.filter((row) => row.again !== null);
  const measures = MEASURES.map((measure): MeasureResult => {
    const stood = reread.flatMap((row) => {
      const a = first(row);
      const b = second(row);
      if (!a || !b || !row.again) return [];
      const key = measure.key;
      return [readsBetter(measure, a[key], b[key]) === readsBetter(measure, row.again[key], b[key]) ? 1 : 0];
    });
    return {
      measure,
      arms: share(measure, first, second),
      overOwn: [share(measure, first, own), share(measure, second, own)],
      means: [level(measure, first) ?? 0, level(measure, second) ?? 0, level(measure, own)],
      stood: stood.length === 0 ? null : meanOf(stood),
    };
  });
  return { mode, groups: groups.length, measures, answer: answerOf((measures[0] as MeasureResult).arms) };
}

export interface HealthReportInput {
  /** The two scorers; every pair reads the first against the second, unless its mode names its own (`HealthMode.arms`). */
  arms: readonly [HealthArm, HealthArm];
  /** The section's heading after "Deck health: ": "Build's two scorers" by default. */
  heading?: string;
  /** Whether the answer says what it means for T129 (Build's two scorers); on by default. */
  t129?: boolean;
  /** In report order. */
  modes: readonly HealthMode[];
  /** The score's row: the checks it reads and what it was fitted on. No weight is read here. */
  score: Pick<HealthScoreRow, 'checks' | 'fittedOn'>;
  /** The row's file name. */
  rowName: string;
  /** The score against its bar on the final half (`finalResultOf`); null when the row was never judged there. */
  trust: ScoreResult | null;
  eval: Evaluation;
}

const capital = (words: string) => words.charAt(0).toUpperCase() + words.slice(1);
const whole = (share: number) => `${(share * 100).toFixed(0)}%`;
const figure = (n: number) => (Math.abs(n) >= 10 ? n.toFixed(1) : n.toFixed(2));
const count = (n: number) => n.toLocaleString('en-US');
const listed = (items: readonly string[]) =>
  items.length <= 1 ? (items[0] ?? '') : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1] ?? ''}`;

/** One mode's answer as a list item: the verdict in plain words, the score's share, and the checks that lean either way. */
function answerLine(result: ModeResult, arms: readonly [HealthArm, HealthArm]): string {
  const [score, ...checks] = result.measures as [MeasureResult, ...MeasureResult[]];
  const [a, b] = arms;
  const where = capital(result.mode.words);
  if (score.arms.commanders === 0) return `- **${where}: no builds to compare.**`;
  const verdict =
    result.answer === 'none' ? 'no clear difference' : `${result.answer === 'first' ? a.name : b.name} builds the better-working deck`;
  const leaning = (side: Answer) => checks.filter((check) => answerOf(check.arms) === side);
  const named = (list: readonly MeasureResult[]) => listed(list.map((check) => `${check.measure.label} (${whole(check.arms.mean)})`));
  const forFirst = leaning('first');
  const forSecond = leaning('second');
  const even = checks.length - forFirst.length - forSecond.length;
  const byCheck = [
    ...(forFirst.length > 0 ? [`${a.name}'s builds read better on ${named(forFirst)}`] : []),
    ...(forSecond.length > 0 ? [`${b.name}'s on ${named(forSecond)}`] : []),
    forFirst.length + forSecond.length === 0
      ? 'no check leans either way'
      : `${even === 0 ? 'none holds' : even === 1 ? 'the other one holds' : `the other ${even} hold`} 50%`,
  ].join('; ');
  return (
    `- **${where}: ${verdict}.** On the score ${a.name}'s build reads better than ${b.name}'s in ${shareCell(score.arms)} of ` +
    `${count(result.mode.rows.length)} paired builds${result.answer === 'none' ? '; the interval holds 50%' : ''}. ` +
    `By check (the share is ${a.name}'s): ${byCheck}.`
  );
}

/** What the answers mean for T129, whose condition is that the scorer moves the checks from a collection. */
function t129Line(results: readonly ModeResult[]): string {
  const collection = results.filter((result) => result.mode.fromCollection && result.measures[0]?.arms.commanders);
  const moved = collection.filter((result) => result.answer !== 'none');
  const still = collection.filter((result) => result.answer === 'none');
  const where = (list: readonly ModeResult[]) => listed(list.map((result) => result.mode.words));
  const finding =
    collection.length === 0
      ? 'no build from a collection was read'
      : moved.length === 0
        ? `it doesn't: ${where(still)}, the two scorers' builds score alike`
        : still.length === 0
          ? `it does: ${where(moved)}, one scorer's builds score clearly better`
          : `it does ${where(moved)}, and not ${where(still)}`;
  return (
    `**For T129.** Its condition is that the choice of scorer moves these checks for builds from a collection, real collections first: ` +
    `${finding}. The owner decides T129.`
  );
}

function trustLine(trust: ScoreResult | null): string {
  if (!trust) return '**How far to trust the score.** Its row was never judged on the final half: no figure says how far to trust it.';
  return (
    `**How far to trust the score.** On the final half of the precon commanders, read once, it picked a player's upgraded deck over ` +
    `the stock list in ${shareCell(trust.upgrades)} of pairs (bar ${whole(SCORE_UPGRADES_MIN_SHARE)}) and an intact deck over a damaged ` +
    `copy in ${shareCell(trust.anyDamage)} (bar ${whole(SCORE_DAMAGE_MIN_SHARE)}). Two scorers' builds are both intact decks, so a ` +
    `difference between them is of the first, weaker kind: read a share near 50% as no difference.`
  );
}

/** A mode's table of measures: levels, the pairs' shares and how many answers stood a second reading. */
function measureTable(result: ModeResult, arms: readonly [HealthArm, HealthArm], inScore: ReadonlySet<string>): string[] {
  const [a, b] = arms;
  const withOwn = result.mode.rows.some((row) => row.own !== null);
  const head = [
    'Measure',
    'Better',
    `${capital(a.name)}'s builds`,
    `${capital(b.name)}'s builds`,
    ...(withOwn ? ["Players' decks"] : []),
    `${capital(a.name)}'s build reads better than ${b.name}'s`,
    ...(withOwn ? [`${capital(a.name)}'s than the player's deck`, `${capital(b.name)}'s than the player's deck`] : []),
    'Answer stood a second reading',
  ];
  return [
    `| ${head.join(' | ')} |`,
    `|${head.map(() => '---').join('|')}|`,
    ...result.measures.map(({ measure, arms: share, overOwn, means, stood }) => {
      const isScore = measure.key === SCORE_MEASURE.key;
      // The score's levels stay out: see the note at the top of this file.
      const value = (n: number | null) => (isScore || n === null ? '' : figure(n));
      return `| ${[
        `${measure.label}${inScore.has(measure.key) ? ' *' : ''}`,
        measure.better,
        value(means[0]),
        value(means[1]),
        ...(withOwn ? [value(means[2])] : []),
        shareCell(share),
        ...(withOwn ? [shareCell(overOwn[0]), shareCell(overOwn[1])] : []),
        stood === null ? '' : whole(stood),
      ].join(' | ')} |`;
    }),
  ];
}

/** A mode's guards per arm: recovery where there is an answer key, the checklist's broken rules and the bracket reached. */
function guardTable(result: ModeResult, arms: readonly [HealthArm, HealthArm]): string[] {
  const { rows, recovery } = result.mode;
  const head = [
    'Arm',
    ...(recovery ? ['Recovery', 'Distinctive recovery'] : []),
    'Broken rules per build',
    'Builds that break a rule',
    'Builds read at the bracket asked',
    'Under it',
    'Over it',
  ];
  const shareOf = (builds: readonly BuildHealth[], test: (build: BuildHealth) => boolean) =>
    builds.length === 0 ? '' : whole(builds.filter(test).length / builds.length);
  return [
    `| ${head.join(' | ')} |`,
    `|${head.map(() => '---').join('|')}|`,
    ...arms.map((arm) => {
      const builds = rows.flatMap((row) => row.arms[arm.id] ?? []);
      return `| ${[
        capital(arm.name),
        ...(recovery ? [recovery[arm.id]?.recovery ?? '', recovery[arm.id]?.distinctive ?? ''] : []),
        meanOf(builds.map((build) => build.brokenRules)).toFixed(2),
        shareOf(builds, (build) => build.brokenRules > 0),
        shareOf(builds, (build) => build.reach === 0),
        shareOf(builds, (build) => build.reach < 0),
        shareOf(builds, (build) => build.reach > 0),
      ].join(' | ')} |`;
    }),
  ];
}

/**
 * The run's health parts: `answer`, the plain-words lines for the top of the report, and `section`, the tables behind
 * them. Aggregates only: no deck, no deck's id, no weight and no score value.
 */
export function healthReport(input: HealthReportInput): { answer: string[]; section: string[]; results: ModeResult[] } {
  const { arms, score } = input;
  const [a, b] = arms;
  const armsOf = (mode: HealthMode) => mode.arms ?? arms;
  const results = input.modes.map((mode) => readMode(mode, armsOf(mode), input.eval));
  const inScore = new Set<string>(score.checks);
  const labelOf = (key: string) => HEALTH_CHECKS.find((check) => check.key === key)?.label ?? key;
  const answer = [
    '## The answer: which scorer builds the better-working deck',
    '',
    ...results.map((result) => answerLine(result, armsOf(result.mode))),
    '',
    ...(input.t129 === false ? [] : [t129Line(results), '']),
    trustLine(input.trust),
    '',
    'The tables behind this are under "Deck health" below; the recovery tables before it are the guard, not the judge.',
    '',
  ];
  const section = [
    '',
    `## Deck health: ${input.heading ?? "Build's two scorers"} on the checks`,
    '',
    `Every build of both arms, and each graded deck as its player built it, is read by the ${HEALTH_CHECKS.length} kept deck-health ` +
      `checks and by the fitted score (${input.rowName}: ${score.fittedOn}), which reads ${score.checks.length} of them (marked *): ` +
      `${score.checks.map(labelOf).join(', ')}. Each deck plays ${count(GAMES_PER_BUILD)} simulated games, as many as when the score was ` +
      `judged. A build's basic lands are the ones it chose; a player's deck holds only a count of basics, split by its spells' mana symbols. ` +
      `No check reads a play rate, a deck count or one of Build's targets.`,
    '',
    `A pair is two decks for one commander from the same cards. A share is the mean over commanders, each one's pairs averaged first and ` +
      `a tie counting half (over collections for the real ones), with its 95% interval from ${input.eval.bootstrapResamples} resamples. One ` +
      `arm is better on a measure when the interval lies clear of 50%. The first three columns of figures are means over commanders; ` +
      `the score's own values are left out, since with the checks' means they would give its weights away. "Answer stood a second ` +
      `reading": one paired build in ${REREAD_EVERY_ROWS} had ${a.name}'s build read again from other shuffles, and this is how often it ` +
      `still read better, the same or worse than ${b.name}'s: the simulation's own noise.`,
    '',
    `Guards beside each table: recovery and distinctive recovery (how much of the player's deck comes back; they reward copying the ` +
      `crowd), the rules a build breaks on the Build checklist (a bracket limit over at the bracket asked, the commanders' own aside; a ` +
      `complete combo above it; anything that makes the deck not legal), and the bracket the build reads at (our rules and its power, as the site shows it) ` +
      `against the one asked.`,
  ];
  for (const result of results) {
    const { mode } = result;
    const reread = mode.rows.filter((row) => row.again !== null).length;
    section.push('', `### ${mode.title} (${count(mode.rows.length)} paired builds, ${count(result.groups)} ${mode.over})`, '');
    if (mode.rows.length === 0) {
      section.push('No builds to read.');
      continue;
    }
    const [first, second] = armsOf(mode);
    section.push(
      `${capital(second.name)}'s build holds ${whole(meanOf(mode.rows.map((row) => row.shared)))} of the nonland cards in ${first.name}'s, on average. ` +
        `${count(reread)} builds were read a second time.` +
        (mode.rows.some((row) => row.own !== null) ? '' : " No player's deck to compare with: the collection has no answer key."),
      '',
      ...measureTable(result, armsOf(mode), inScore),
      '',
      ...guardTable(result, armsOf(mode)),
    );
  }
  return { answer, section, results };
}
