import {
  bracketLimitUse,
  bracketLimitsOf,
  comboMinBracket,
  forCommanders,
  isCheckedComplete,
  limitOver,
  type BracketCards,
  type BracketLimitUse,
  type BracketRules,
  type ComboIndex,
  type IndexedCombo,
} from '@mtg/core/commander';
import type { Bracket, StatTargets } from '@mtg/core/contract';
import { CURVE_LINE, gradeDeck, type BracketInput, type DeckTally, type StatGroup } from '@mtg/core/journey';
import { isFrontLand } from '@mtg/core/scoring';

/**
 * The Build checklist (T142): what a build holds against the rules and Deck stats' targets, never which cards older
 * decks played. Each build is graded on:
 * - the app's own Deck stats lines (`gradeDeck`: lands, basic lands, roles, card types, colour sources, the curve as
 *   one line), against today's targets and against its bracket group's (`bandTargets`);
 * - every bracket limit at the bracket asked (`bracketLimitUse`, as the Deck stats bracket row counts it), complete
 *   combos above it, and whether it is a legal deck (and, from a collection, only owned cards);
 * - the measures with no target yet: board wipes, nonbasic and tapped lands, hard-to-cast cards, the curve's distance
 *   and mean mana value, the win route at 3 to 5, what the deck can answer, and cards almost never played with the
 *   commander.
 * The bracket check (`eval-bracket-builds.ts`) runs it on every build it makes.
 */

/** Bumped when the summary's shape changes, so `--checklist-against` refuses a file it would misread. */
export const CHECKLIST_VERSION = 2;

/** The curve's line in the checklist: few cards out of place (`CURVE_CARDS_OFF_MAX`), as Deck stats reads it. */
const CURVE_LABEL = 'Mana curve';
/** Brackets a build must place a win route at (T139): 3 to 5. */
const WIN_ROUTE_FROM_BRACKET = 3;
/**
 * A line's builds in range must move by at least this many to count as better or worse in a comparison: one build
 * crossing a tolerance edge is noise. Rule breaks and illegal decks count from one.
 */
export const MIN_BUILDS_MOVED = 2;
/** The builds listed by name as furthest off, per line. */
const WORST_LISTED = 3;

/** What a deck can answer, by Tagger role. */
export const INTERACTION_KINDS = ['creature', 'artifact', 'enchantment', 'graveyard', 'counterspell', 'instantSpeed'] as const;
export type InteractionKind = (typeof INTERACTION_KINDS)[number];
const INTERACTION_LABEL: Record<InteractionKind, string> = {
  creature: 'Answers to creatures',
  artifact: 'Answers to artifacts',
  enchantment: 'Answers to enchantments',
  graveyard: 'Graveyard hate',
  counterspell: 'Counterspells',
  instantSpeed: 'Instant-speed interaction',
};

export interface ChecklistLine {
  key: string;
  group: StatGroup | typeof CURVE_LINE;
  label: string;
  value: number;
  target: number;
  ok: boolean;
}

export interface BuildChecklist {
  /** The commanders' names, for the worst-builds lists. */
  name: string;
  lines: ChecklistLine[];
  /** The same lines against the bracket group's targets; null without them. */
  bandLines: ChecklistLine[] | null;
  /** Each bracket limit the build uses or the bracket sets, against the bracket asked. */
  limits: BracketLimitUse[];
  /**
   * Limits the commanders alone break at the bracket asked (a Game Changer commander at 2): the ask can't be met, so
   * they are no fault of the build's.
   */
  commanderBreaks: string[];
  /** Slots Build left open: a collection too small to fill the deck. */
  openSlots: number;
  /** Complete combos (no template piece) above the bracket asked, or an extra-turn loop it forbids. */
  combosOver: number;
  /** What makes the deck not a legal Commander deck (`validateCommanderDeck`'s codes, and NOT_OWNED from a binder). */
  issues: string[];
  /** Whether Build placed a win route; null below bracket 3, where it places none. */
  winRoute: boolean | null;
  hardToCast: number;
  /** Cards out of place on the curve (`curveCardsOff`): the fewest cards to add, take out or move to match every bar. */
  curveCardsOff: number;
  meanManaValue: number;
  targetManaValue: number;
  wipes: number;
  nonbasicLands: number;
  tappedLands: number;
  interaction: Record<InteractionKind, number>;
  /** Nonland cards the commander's decks almost never play (under the pair gate's played minimum). */
  belowPlayedMin: number;
}

/**
 * The bracket input `gradeDeck` asks for. The checklist reads its stat lines, curve and mana base only; the bracket is
 * graded here from the limits, so its signals stay empty.
 */
const neutralBracket = (chosen: Bracket): BracketInput => ({
  chosen,
  signals: {
    gameChangerCount: 0,
    gameChangerCategoryIds: {},
    massLandDenialIds: [],
    extraTurnIds: [],
    comboBracket: null,
    powerBracket: null,
    competitiveShare: null,
    liftIds: [],
    extraTurnLoop: false,
  },
  combos: [],
  overBracketAdds: new Map(),
});

/** Complete, checkable combos a deck holds: every named piece in it, the commander pieces among its commanders. */
export function completeComboList(ids: ReadonlySet<number>, commanders: ReadonlySet<number>, index: ComboIndex): IndexedCombo[] {
  const found = new Map<string, IndexedCombo>();
  for (const id of ids) {
    for (const c of index.get(id) ?? []) {
      if (found.has(c.variantId) || !isCheckedComplete(c)) continue;
      if (c.pieces.every((p) => ids.has(p)) && c.commanderPieces.every((p) => commanders.has(p)))
        found.set(c.variantId, forCommanders(c, commanders));
    }
  }
  return [...found.values()];
}

/** A curve's mean mana value, its last bar (7 and up) read as its own value. */
export const curveMeanManaValue = (bars: readonly number[]): number => {
  const cards = bars.reduce((a, b) => a + b, 0);
  return cards === 0 ? 0 : bars.reduce((sum, count, manaValue) => sum + count * manaValue, 0) / cards;
};

export interface ChecklistInput {
  name: string;
  tally: DeckTally;
  targets: StatTargets;
  /** The bracket group's targets (`bandTargets`), when the run has them. */
  bandTargets?: StatTargets;
  asked: Bracket;
  /** Every card of the deck, commanders included. */
  ids: ReadonlySet<number>;
  isGameChanger: (id: number) => boolean;
  isWipe: (id: number) => boolean;
  isTapland: (id: number) => boolean;
  /** Which interaction kinds a nonland card counts toward. */
  interactionOf: (id: number) => readonly InteractionKind[];
  /** The share of the commander's decks that play the card; null when unknown. */
  inclusion: (id: number) => number | null;
  /** `app_config.scoring.build.pairGatePlayedMin`: under it, a card is almost never played with the commander. */
  playedMin: number;
  /** The deck's complete combos (`completeComboList`). */
  combos: readonly IndexedCombo[];
  rules: BracketRules;
  cards: BracketCards;
  /** The legality check's issue codes, worked out by the caller (it holds the catalog). */
  issues: readonly string[];
  /** Whether Build placed a win route; null for a player's deck, which has no Build plan to read. */
  winRoute: boolean | null;
  /** The commander set's cards alone, for limits only they break. */
  commanderIds: readonly number[];
  openSlots: number;
}

const linesOf = (tally: DeckTally, targets: StatTargets, asked: Bracket) => {
  const report = gradeDeck(tally, targets, neutralBracket(asked));
  const lines: ChecklistLine[] = [
    ...report.stats.map(({ key, group, label, value, target, ok }) => ({ key, group, label, value, target, ok })),
    {
      key: CURVE_LINE,
      group: CURVE_LINE,
      label: CURVE_LABEL,
      value: report.curve.bars.filter((b) => b.ok).length,
      target: report.curve.bars.length,
      ok: report.curve.ok,
    },
  ];
  return { report, lines };
};

export function checkBuild(input: ChecklistInput): BuildChecklist {
  const { tally, asked, ids, rules, cards, targets } = input;
  const { report, lines } = linesOf(tally, targets, asked);
  const limitsOf = (held: ReadonlySet<number>) =>
    bracketLimitUse(
      (id) => held.has(id),
      {
        gameChangers: [...held].filter(input.isGameChanger).length,
        massLandDenial: [...held].filter((id) => cards.massLandDenial.has(id)).length,
        extraTurns: [...held].filter((id) => cards.extraTurns.has(id)).length,
      },
      asked,
      bracketLimitsOf(rules, cards),
    );
  const limits = limitsOf(ids);
  const commanderBreaks = limitsOf(new Set(input.commanderIds))
    .filter(limitOver)
    .map((u) => u.key);
  // As the app's overBracket reads a combo: above its minimum, or an extra-turn loop the bracket forbids.
  const combosOver = input.combos.filter(
    (c) =>
      comboMinBracket(c, rules) > asked ||
      (asked < rules.extraTurnLoopFromBracket &&
        [...c.results, ...c.contextualResults].some((r) => rules.extraTurnLoopResults.includes(r))),
  ).length;
  const main = [...tally.main.values()];
  const copies = (test: (id: number) => boolean) => main.filter((e) => test(e.card.id)).reduce((n, e) => n + e.quantity, 0);
  const interaction = Object.fromEntries(INTERACTION_KINDS.map((k) => [k, 0])) as Record<InteractionKind, number>;
  for (const e of main) for (const kind of input.interactionOf(e.card.id)) interaction[kind] += e.quantity;
  // The main deck holds no commander; a card whose front face is a land counts as a land, as the tally counts it.
  const nonland = main.filter((e) => !isFrontLand(e.card.typeLine));
  return {
    name: input.name,
    lines,
    bandLines: input.bandTargets ? linesOf(tally, input.bandTargets, asked).lines : null,
    limits,
    commanderBreaks,
    openSlots: input.openSlots,
    combosOver,
    issues: [...input.issues],
    winRoute: asked >= WIN_ROUTE_FROM_BRACKET ? input.winRoute : null,
    hardToCast: report.mana.hardToCast.filter((h) => !h.commander).length,
    curveCardsOff: report.curve.cardsOff,
    meanManaValue: curveMeanManaValue(tally.curve),
    targetManaValue: curveMeanManaValue(targets.curve),
    wipes: copies(input.isWipe),
    nonbasicLands: tally.lands - tally.basicLands,
    tappedLands: copies(input.isTapland),
    interaction,
    belowPlayedMin: nonland.filter((e) => (input.inclusion(e.card.id) ?? 0) < input.playedMin).length,
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// Summary

/** A build named with how far it is from a line's target. */
export interface Offender {
  name: string;
  value: number;
  target: number;
}

export interface LineSummary {
  label: string;
  group: ChecklistLine['group'];
  /** Builds that have the line (colour lines exist only in builds of that colour). */
  builds: number;
  inRange: number;
  short: number;
  over: number;
  meanValue: number;
  meanTarget: number;
  /** Mean of value minus target: below 0, builds run short of the line. */
  meanGap: number;
  /** Builds in range against the bracket group's targets, and their mean; null without them. */
  bandInRange: number | null;
  meanBandTarget: number | null;
  /** The builds furthest off the line, out of range only. */
  worst: Offender[];
}

export interface LimitSummary {
  label: string;
  /** Builds where the bracket sets this limit. */
  builds: number;
  /** Builds over it: each one is a rule the build broke. */
  over: number;
  /** The commanders of the builds over it, up to `WORST_LISTED`. */
  overBy: string[];
  /** Builds over it through their commanders alone: an ask no build can meet, not counted in `over`. */
  commanderOver: number;
  meanCount: number;
}

export interface MeasureSummary {
  mean: number;
  /** Builds with none (counts that should be above 0) or with any (counts that should be 0), as `zeroIsGood` says. */
  flagged: number;
}

export interface CellSummary {
  builds: number;
  /** Builds with every Deck stats line (curve included) in range. */
  allLinesOk: number;
  /** The same with the curve set aside, so movement on the rest shows apart from the curve. */
  allButCurveOk: number;
  /** The same against the bracket group's targets; null without them. */
  bandAllButCurveOk: number | null;
  meanLinesOff: number;
  lines: Record<string, LineSummary>;
  limits: Record<string, LimitSummary>;
  /** Builds holding any complete combo above the bracket asked. */
  combosOver: number;
  /** Builds that are not legal decks, and how many builds hit each issue. */
  illegal: number;
  issues: Record<string, number>;
  /** Builds at 3 to 5 and those with a win route; null below 3. */
  winRoute: { builds: number; with: number } | null;
  hardToCast: MeasureSummary;
  openSlots: MeasureSummary;
  curveCardsOff: number;
  /**
   * The spread of cards out of place on the curve: the quarter, half and three-quarter marks. Read on players' decks,
   * it sets how many cards the curve line forgives (`CURVE_CARDS_OFF_MAX`, T144).
   */
  curveCardsOffQuartiles: [number, number, number];
  meanManaValue: number;
  targetManaValue: number;
  wipes: MeasureSummary;
  nonbasicLands: number;
  tappedLands: MeasureSummary;
  interaction: Record<InteractionKind, MeasureSummary>;
  belowPlayedMin: MeasureSummary;
}

export interface ChecklistSummary {
  version: number;
  describe: string;
  /**
   * Players' own decks of the top commander sets, graded the same way at their own bracket: the yardstick for lines and
   * measures (how far real decks sit from the targets). Never gated or compared.
   */
  yardstick: CellSummary | null;
  /** By `cellKey(group, mode, ask)`, in the order built. */
  cells: Record<string, CellSummary>;
}

export const cellKey = (group: string, mode: string, ask: string): string => `${group} | ${mode} | ${ask}`;

const meanOf = (xs: readonly number[]) => (xs.length === 0 ? 0 : xs.reduce((a, b) => a + b, 0) / xs.length);
/** The quarter marks of a spread. */
const QUARTILES = [0.25, 0.5, 0.75] as const;
/** The value at share `q` of a sorted list, by linear interpolation between the two nearest ranks. */
const quantileOf = (sorted: readonly number[], q: number) => {
  if (sorted.length === 0) return 0;
  const at = (sorted.length - 1) * q;
  const below = Math.floor(at);
  const above = Math.min(below + 1, sorted.length - 1);
  return sorted[below]! + (sorted[above]! - sorted[below]!) * (at - below);
};
/** A count's mean, with the builds where it is 0 (`zeroIsGood` false) or above 0 (true). */
const measure = (xs: readonly number[], zeroIsGood: boolean): MeasureSummary => ({
  mean: meanOf(xs),
  flagged: xs.filter((x) => (zeroIsGood ? x > 0 : x === 0)).length,
});

function lineSummaries(builds: readonly BuildChecklist[]): Record<string, LineSummary> {
  const byKey = new Map<string, { line: ChecklistLine; band: ChecklistLine | null; name: string }[]>();
  for (const b of builds) {
    const band = new Map((b.bandLines ?? []).map((l) => [l.key, l]));
    for (const l of b.lines) byKey.set(l.key, [...(byKey.get(l.key) ?? []), { line: l, band: band.get(l.key) ?? null, name: b.name }]);
  }
  const out: Record<string, LineSummary> = {};
  for (const [key, rows] of byKey) {
    const first = rows[0]!.line;
    const banded = rows.filter((r) => r.band !== null);
    out[key] = {
      label: first.label,
      group: first.group,
      builds: rows.length,
      inRange: rows.filter((r) => r.line.ok).length,
      short: rows.filter((r) => !r.line.ok && r.line.value < r.line.target).length,
      over: rows.filter((r) => !r.line.ok && r.line.value > r.line.target).length,
      meanValue: meanOf(rows.map((r) => r.line.value)),
      meanTarget: meanOf(rows.map((r) => r.line.target)),
      meanGap: meanOf(rows.map((r) => r.line.value - r.line.target)),
      bandInRange: banded.length === 0 ? null : banded.filter((r) => r.band!.ok).length,
      meanBandTarget: banded.length === 0 ? null : meanOf(banded.map((r) => r.band!.target)),
      worst: rows
        .filter((r) => !r.line.ok)
        .sort((a, b) => Math.abs(b.line.value - b.line.target) - Math.abs(a.line.value - a.line.target) || a.name.localeCompare(b.name))
        .slice(0, WORST_LISTED)
        .map((r) => ({ name: r.name, value: r.line.value, target: r.line.target })),
    };
  }
  return out;
}

export function summariseCell(builds: readonly BuildChecklist[]): CellSummary {
  const limits: Record<string, LimitSummary> = {};
  const limitCounts = new Map<string, number[]>();
  for (const b of builds) {
    for (const u of b.limits) {
      if (u.limit === null) continue;
      const s = (limits[u.key] ??= { label: u.label, builds: 0, over: 0, overBy: [], commanderOver: 0, meanCount: 0 });
      s.builds++;
      if (limitOver(u) && b.commanderBreaks.includes(u.key)) s.commanderOver++;
      else if (limitOver(u)) {
        s.over++;
        if (s.overBy.length < WORST_LISTED) s.overBy.push(b.name);
      }
      limitCounts.set(u.key, [...(limitCounts.get(u.key) ?? []), u.count]);
    }
  }
  for (const [key, counts] of limitCounts) limits[key]!.meanCount = meanOf(counts);
  const issues: Record<string, number> = {};
  for (const b of builds) for (const code of new Set(b.issues)) issues[code] = (issues[code] ?? 0) + 1;
  const offButCurve = (lines: readonly ChecklistLine[]) => lines.filter((l) => !l.ok && l.key !== CURVE_LINE).length;
  const withBand = builds.filter((b) => b.bandLines !== null);
  const routed = builds.filter((b) => b.winRoute !== null);
  return {
    builds: builds.length,
    allLinesOk: builds.filter((b) => b.lines.every((l) => l.ok)).length,
    allButCurveOk: builds.filter((b) => offButCurve(b.lines) === 0).length,
    bandAllButCurveOk: withBand.length === 0 ? null : withBand.filter((b) => offButCurve(b.bandLines!) === 0).length,
    meanLinesOff: meanOf(builds.map((b) => b.lines.filter((l) => !l.ok).length)),
    lines: lineSummaries(builds),
    limits,
    combosOver: builds.filter((b) => b.combosOver > 0).length,
    illegal: builds.filter((b) => b.issues.length > 0).length,
    issues,
    winRoute: routed.length === 0 ? null : { builds: routed.length, with: routed.filter((b) => b.winRoute).length },
    hardToCast: measure(
      builds.map((b) => b.hardToCast),
      true,
    ),
    openSlots: measure(
      builds.map((b) => b.openSlots),
      true,
    ),
    curveCardsOff: meanOf(builds.map((b) => b.curveCardsOff)),
    curveCardsOffQuartiles: (() => {
      const sorted = builds.map((b) => b.curveCardsOff).sort((a, b) => a - b);
      return QUARTILES.map((q) => quantileOf(sorted, q)) as [number, number, number];
    })(),
    meanManaValue: meanOf(builds.map((b) => b.meanManaValue)),
    targetManaValue: meanOf(builds.map((b) => b.targetManaValue)),
    wipes: measure(
      builds.map((b) => b.wipes),
      false,
    ),
    nonbasicLands: meanOf(builds.map((b) => b.nonbasicLands)),
    tappedLands: measure(
      builds.map((b) => b.tappedLands),
      true,
    ),
    interaction: Object.fromEntries(
      INTERACTION_KINDS.map((k) => [
        k,
        measure(
          builds.map((b) => b.interaction[k]),
          false,
        ),
      ]),
    ) as Record<InteractionKind, MeasureSummary>,
    belowPlayedMin: measure(
      builds.map((b) => b.belowPlayedMin),
      true,
    ),
  };
}

/** A summary file from an earlier run; throws on one of another version. */
export function parseChecklistSummary(text: string, file: string): ChecklistSummary {
  const parsed = JSON.parse(text) as Partial<ChecklistSummary>;
  if (parsed.version !== CHECKLIST_VERSION || typeof parsed.cells !== 'object' || parsed.cells === null)
    throw new Error(`${file} is not a Build checklist summary of version ${CHECKLIST_VERSION}.`);
  return parsed as ChecklistSummary;
}

/** One way a run moved from the baseline, in builds. */
export interface Change {
  cell: string;
  what: string;
  before: string;
  after: string;
  worse: boolean;
}

/**
 * How `current` moved from `baseline`, cell by cell, in builds. Better and worse both: a line with more or fewer
 * builds in range (by `MIN_BUILDS_MOVED` or more), and from one build, more or fewer builds over a limit, holding a
 * combo above the bracket or not a legal deck. Cells and lines only one side has are skipped (another sample, colour
 * or bracket), and so is a cell whose build count changed: its counts don't compare.
 */
export function checklistChanges(current: ChecklistSummary, baseline: ChecklistSummary): Change[] {
  const out: Change[] = [];
  for (const [cell, now] of Object.entries(current.cells)) {
    const before = baseline.cells[cell];
    if (!before || before.builds !== now.builds) continue;
    const of = `of ${now.builds}`;
    /** Higher is better for `good` counts, lower for the rest. */
    const compare = (what: string, was: number, is: number, good: boolean, min: number) => {
      if (Math.abs(is - was) < min) return;
      out.push({ cell, what, before: `${was} ${of}`, after: `${is} ${of}`, worse: good ? is < was : is > was });
    };
    compare('Every line in range', before.allLinesOk, now.allLinesOk, true, MIN_BUILDS_MOVED);
    compare('Every line but the curve in range', before.allButCurveOk, now.allButCurveOk, true, MIN_BUILDS_MOVED);
    for (const [key, line] of Object.entries(now.lines)) {
      const was = before.lines[key];
      if (was && was.builds === line.builds) compare(line.label, was.inRange, line.inRange, true, MIN_BUILDS_MOVED);
    }
    for (const [key, limit] of Object.entries(now.limits))
      compare(`${limit.label} over the limit`, before.limits[key]?.over ?? 0, limit.over, false, 1);
    compare('Combos above the bracket', before.combosOver, now.combosOver, false, 1);
    compare('Not a legal deck', before.illegal, now.illegal, false, 1);
    if (now.winRoute && before.winRoute) compare('Win route placed', before.winRoute.with, now.winRoute.with, true, MIN_BUILDS_MOVED);
  }
  return out;
}

/** Whether a run broke a rule anywhere: a build over a limit, with a combo above its bracket, or not a legal deck. */
export const rulesBroken = (summary: ChecklistSummary): number =>
  Object.values(summary.cells).reduce((n, c) => n + Object.values(c.limits).reduce((m, l) => m + l.over, 0) + c.combosOver + c.illegal, 0);

// ---------------------------------------------------------------------------------------------------------------------
// Report

const one = (n: number) => n.toFixed(1);
const signed = (n: number) => `${n >= 0 ? '+' : '−'}${Math.abs(n).toFixed(1)}`;
const GROUP_ORDER: readonly ChecklistLine['group'][] = ['mana', 'roles', 'types', 'colours', CURVE_LINE];

/**
 * The checklist's full report section for one mode of one sample: Deck stats lines, the measures without a target,
 * the bracket limits and legality, and the builds furthest off. Columns are the asks; `cellOf` finds each summary.
 */
export function checklistSection(
  title: string,
  asks: readonly string[],
  cellOf: (ask: string) => CellSummary | undefined,
  yardstick: CellSummary | null = null,
): string[] {
  const cells = asks.map(cellOf);
  const head = `| Line | ${asks.join(' | ')} |`;
  const rule = `|---|${asks.map(() => '---').join('|')}|`;
  // The lines and measures tables end with players' own decks, for scale.
  const yardHead = yardstick ? `| Line | ${asks.join(' | ')} | Players' decks |` : head;
  const yardRule = yardstick ? `|---|${[...asks, ''].map(() => '---').join('|')}|` : rule;
  const lineKeys = new Map<string, LineSummary>();
  for (const c of cells) for (const [key, l] of Object.entries(c?.lines ?? {})) if (!lineKeys.has(key)) lineKeys.set(key, l);
  const ordered = [...lineKeys].sort(([, a], [, b]) => GROUP_ORDER.indexOf(a.group) - GROUP_ORDER.indexOf(b.group));
  const row = (label: string, cell: (c: CellSummary) => string) => `| ${label} | ${cells.map((c) => (c ? cell(c) : '')).join(' | ')} |`;
  const yardRow = (label: string, cell: (c: CellSummary) => string) =>
    yardstick ? `| ${label} | ${[...cells, yardstick].map((c) => (c ? cell(c) : '')).join(' | ')} |` : row(label, cell);
  const none = (m: MeasureSummary) => `${one(m.mean)}; none in ${m.flagged}`;
  const any = (m: MeasureSummary) => `${one(m.mean)}; in ${m.flagged}`;
  const lines = [
    `### ${title}: Deck stats lines`,
    '',
    'Each cell: builds in range of builds with the line, the mean gap to the target (− short, + over), and the builds ' +
      "short / over. **Bracket targets** grades the same builds against their bracket group's targets instead (see the " +
      "note above). Players' decks: the top sets' own decks, graded the same way.",
    '',
    yardHead,
    yardRule,
    yardRow('**Every line in range**', (c) => `**${c.allLinesOk} of ${c.builds}** (${one(c.meanLinesOff)} off)`),
    yardRow('**Every line but the curve**', (c) => `**${c.allButCurveOk} of ${c.builds}**`),
    yardRow('Every line but the curve, bracket targets', (c) =>
      c.bandAllButCurveOk === null ? '' : `${c.bandAllButCurveOk} of ${c.builds}`,
    ),
    ...ordered.map(([key, l]) =>
      yardRow(l.label, (c) => {
        const s = c.lines[key];
        if (!s) return '';
        const band = s.bandInRange === null ? '' : `; bracket targets ${s.bandInRange}`;
        return `${s.inRange} of ${s.builds}, ${signed(s.meanGap)} (${s.short} short / ${s.over} over${band})`;
      }),
    ),
    '',
    `### ${title}: measures without a target`,
    '',
    yardHead,
    yardRule,
    yardRow('Curve: cards out of place', (c) => one(c.curveCardsOff)),
    yardRow('Curve: cards out of place, quarter / half / three-quarter mark', (c) => c.curveCardsOffQuartiles.map(one).join(' / ')),
    yardRow('Curve: mean mana value / target', (c) => `${c.meanManaValue.toFixed(2)} / ${c.targetManaValue.toFixed(2)}`),
    yardRow('Hard-to-cast cards (builds with any)', (c) => any(c.hardToCast)),
    row('Open slots: the collection ran out (builds with any)', (c) => any(c.openSlots)),
    yardRow('Board wipes (T137)', (c) => none(c.wipes)),
    ...[...Object.entries(INTERACTION_LABEL)].map(([k, label]) => yardRow(label, (c) => none(c.interaction[k as InteractionKind]))),
    yardRow('Nonbasic lands', (c) => one(c.nonbasicLands)),
    yardRow('Tapped lands (builds with any)', (c) => any(c.tappedLands)),
    yardRow('Almost never played with the commander (builds with any)', (c) => any(c.belowPlayedMin)),
    row('Win route placed (3 to 5)', (c) => (c.winRoute ? `${c.winRoute.with} of ${c.winRoute.builds}` : '')),
    '',
    `### ${title}: rules`,
    '',
    'Each cell: builds over the limit of builds where the bracket sets it, then the mean count. Any build over, any combo ' +
      'above the bracket and any illegal deck is a rule broken.',
    '',
    head,
    rule,
  ];
  const limitKeys = new Map<string, string>();
  for (const c of cells) for (const [key, l] of Object.entries(c?.limits ?? {})) if (!limitKeys.has(key)) limitKeys.set(key, l.label);
  for (const [key, label] of limitKeys)
    lines.push(
      row(label, (c) => {
        const s = c.limits[key];
        if (!s) return 'no limit';
        const by = s.overBy.length > 0 ? `: ${s.overBy.join(', ')}` : '';
        const commanders = s.commanderOver > 0 ? `; ${s.commanderOver} through the commander alone` : '';
        return `${s.over} of ${s.builds} (${one(s.meanCount)})${by}${commanders}`;
      }),
    );
  lines.push(
    row('Complete combos above the bracket', (c) => `${c.combosOver} of ${c.builds}`),
    row('Not a legal deck', (c) =>
      c.illegal === 0
        ? `0 of ${c.builds}`
        : `**${c.illegal} of ${c.builds}** (${Object.entries(c.issues)
            .map(([code, n]) => `${code} ${n}`)
            .join(', ')})`,
    ),
  );
  const worst: string[] = [];
  for (const [key, l] of ordered) {
    for (const [i, c] of cells.entries()) {
      const offenders = c?.lines[key]?.worst ?? [];
      if (offenders.length > 0)
        worst.push(`| ${l.label} | ${asks[i]} | ${offenders.map((o) => `${o.name} (${one(o.value)} / ${one(o.target)})`).join('; ')} |`);
    }
  }
  if (worst.length > 0)
    lines.push('', `### ${title}: furthest off`, '', '| Line | Asked | Builds (value / target) |', '|---|---|---|', ...worst);
  return lines;
}

/** A sample's one-row-per-mode digest, for the samples beside the main one. */
export function digestRows(label: string, asks: readonly string[], cellOf: (ask: string) => CellSummary | undefined): string[] {
  return asks.map((ask) => {
    const c = cellOf(ask);
    if (!c) return `| ${label} | ${ask} | | | | | |`;
    const short = (key: string) => {
      const keys = Object.keys(c.lines).filter((k) => k.startsWith(key));
      const total = keys.reduce((n, k) => n + c.lines[k]!.builds, 0);
      return total === 0 ? '' : `${keys.reduce((n, k) => n + c.lines[k]!.short, 0)} of ${total}`;
    };
    const broken = Object.values(c.limits).reduce((n, l) => n + l.over, 0) + c.combosOver + c.illegal;
    return (
      `| ${label} | ${ask} | ${c.builds} | ${c.allButCurveOk} | ${c.bandAllButCurveOk ?? ''} | ${one(c.meanLinesOff)} | ` +
      `${short('sources:')} | ${broken} |`
    );
  });
}
export const DIGEST_HEAD = [
  '| Sample and mode | Asked | Builds | Every line but the curve | Same, bracket targets | Lines off (mean) | Colour lines short | Rules broken |',
  '|---|---|---|---|---|---|---|---|',
];

/** The comparison's report section. */
export function changesSection(against: string, changes: readonly Change[]): string[] {
  const lines = ['## Checklist against an earlier run', '', `Baseline: ${against}.`, ''];
  if (changes.length === 0) return [...lines, `Nothing moved by ${MIN_BUILDS_MOVED} builds or more, and no rule broke that didn't before.`];
  const worse = changes.filter((c) => c.worse);
  const table = (rows: readonly Change[]) => [
    '| Sample, mode and bracket | What | Before | After |',
    '|---|---|---|---|',
    ...rows.map((r) => `| ${r.cell} | ${r.what} | ${r.before} | ${r.after} |`),
  ];
  return [
    ...lines,
    `**Worse: ${worse.length}.**`,
    ...(worse.length > 0 ? ['', ...table(worse)] : []),
    '',
    `Better: ${changes.length - worse.length}.`,
    ...(changes.length > worse.length ? ['', ...table(changes.filter((c) => !c.worse))] : []),
  ];
}
