import type { Bracket, CardId, CardSummary, ComboRef, FixCard, FixPool, StatChoices, StatTargets } from '../contract';
import { categoryLimit, gameChangerLimit, powerCeiling, withinPower } from '../formats/commander/bracket';
import { COMMANDER_DECK_SIZE } from '../formats/commander/validate';
import { cardsOutsideBand, upperEdge } from '../scoring/bands';
import { withinBudget } from '../scoring/budget';
import { curveBucket, isFrontLand, statCardType } from '../scoring/curve';
import { isBasicLand } from './builder';
import {
  BRACKET_LINE,
  CURVE_CARDS_OFF_MAX,
  CURVE_LINE,
  curveCardsOff,
  gradeDeck,
  SOURCES_PREFIX,
  tallyShare,
  applyCard,
  buildTally,
  cloneTally,
  countedMain,
  holdsCounted,
  stateFlips,
  toTallyCard,
  underAsked,
  type BracketInput,
  type DeckStatsReport,
  type DeckTally,
  type TallyCard,
} from './deck-tally';
import { colourlessLandsIn, colourNeedsOf, colourTarget, manaLetters, sourceCredit, type ColourlessLands } from './mana-base';

/**
 * Fix: paired moves, one card in and one out, that bring the Deck stats lines into their bands.
 *
 * - The *distance* of a deck is, over the counted lines, the cards each line sits outside its band (for a colour row
 *   the sources it is short, for the curve per bar). An ignored line counts nothing.
 * - A move is *valid* when it lowers the distance, lowers the gap of the line it is for, and pushes no line that was
 *   in its band out of it. The bracket is such a line both ways: a deck over its limits is out of it, and so is one that
 *   read at the bracket asked and no longer does.
 * - A card that can't be in the deck (banned, off color, a copy too many) counts toward no line and no bracket
 *   (`countableCopies`), so taking it out costs nothing. A move for it need only bring a legal card in that breaks no
 *   passing line; the ones that also bring a failing check back are tried first. Where none can, it may be taken out
 *   with nothing in its place (`legalTakeOut`).
 * - **A move made one at a time never costs anything** (owner, 2026-12-26): no pair offered or browsed to leaves a
 *   passing check failing or drops the deck below its bracket, graded as Review grades it. A line with no such pair has
 *   no trade offered.
 * - **Preview fixes** (`planFixes`) alone chains moves through a setback: where no move is valid for a line, a *detour*
 *   may take it, one move that lowers the line's gap and puts something else off, then at most `MAX_DETOUR_RESTORES`
 *   valid moves that bring back what it put off, each taking out the next weakest card. A detour is taken only when the
 *   deck passes more checks after it than before. Rules, budgets, the collection, ignored lines and kept cards hold in a
 *   detour as everywhere else.
 * - A plan is cut back to where it passes the most checks (and breaks the fewest rules), and is empty when that is no
 *   better than the deck as it stands: Deck stats' score never falls, however far a move lowers the distance.
 * - A line under its band: the in cards that help it, in the pool's order (best first), each against the out cards,
 *   weakest first. A
 *   line over it: the out cards on the line, weakest first, each against the in cards that help a short line, then
 *   the rest, best first. The first valid pair is the move.
 * - An in card the collection doesn't supply (`FixCard.buyFor`) comes in only for a line the player opened to buying,
 *   and after every card the collection supplies: buying is for what the collection can't do.
 * - With money left to spend (`spendLeftUsd`, T091), an in card the player doesn't own and that isn't a basic land
 *   comes in only while its price fits, and a plan lowers the money left by each one it brings in.
 *
 * A plan ends: each pass of it adds at least one move and it stops at `MAX_FIX_MOVES`; looking for detours is bounded
 * by `MAX_DETOUR_CHECKS`. Pure: the scores are those the pool was fetched with.
 */

// The pool's shapes are the contract's (v35): the server sends them, and the engine reads them as sent.
export type { FixCard, FixPool, StatChoice, StatChoices } from '../contract';

export interface FixMove {
  /** The line this move is for: 'legal', 'bracket', 'lands', 'basicLands', 'sources:U', a role id, a card type, 'curve'. */
  line: string;
  in: CardSummary;
  out: CardSummary;
  /** Made by Auto-Fix's batch, not chosen one by one: its in card is the app's (T135). */
  auto?: true;
}

/** A pair the player passed on. */
export interface FixPair {
  inId: CardId;
  outId: CardId;
}

export interface FixInput {
  /** The deck as it stands. Never mutated. */
  tally: DeckTally;
  targets: StatTargets;
  bracket: BracketInput;
  pool: FixPool;
  /** Pairs the player skipped: not offered again this round. Either card may come back in another pair. */
  skipped: readonly FixPair[];
  choices: StatChoices;
  /** Cards added this round: never taken out. */
  addedIds: readonly CardId[];
  /** Pieces of the complete combos the bracket allows (`comboPiecesToKeep`): never taken out. */
  protectedIds: readonly CardId[];
  /** Main-deck cards no deck under these commanders may hold (not legal, outside their colours): the first line. */
  illegalIds: readonly CardId[];
  /**
   * Cards the deck holds more copies of than they allow, with the copies allowed (Deck stats' SINGLETON_VIOLATION):
   * the copies past the limit count on the first line too, and taking one out is a move for it.
   */
  copyLimits?: ReadonlyMap<CardId, number> | undefined;
  /** A line `nextFixMove` tries before the others (Deck stats' "Fix" on that line). Plans keep their own order. */
  focusLine?: string | undefined;
  /** Money left to spend this round (T091); absent without a spend budget. An unpriced card to buy never fits it. */
  spendLeftUsd?: number | undefined;
}

/** Why a line that is out of its band has no move left. */
export type FixBlock = 'skipped' | 'noCardIn' | 'noCardOut';

/** A counted line outside its band. */
export interface FixLine {
  line: string;
  /** Cards outside the band (sources short for a colour row, the bars together for the curve). */
  gap: number;
  /** Null while a valid move is left for it. */
  blocked: FixBlock | null;
}

/** A card brought in never goes out again, so a plan holds at most one move per main-deck slot. */
export const MAX_FIX_MOVES = COMMANDER_DECK_SIZE - 1;

/** Moves that may bring back what a detour's first move put off: a move can put off a line or two, seldom more. */
export const MAX_DETOUR_RESTORES = 3;
/**
 * First moves tried for one line's detour, each with another card going out or putting something else off: enough to
 * get past a card that can't be replaced.
 */
export const MAX_DETOUR_TRIES = 8;
/** Pairs checked for one line's detour, so an early line with none doesn't use up what the later ones need. */
export const MAX_DETOUR_LINE_CHECKS = 250;
/**
 * Pairs checked looking for detours in one plan or list. At about 0.3 ms a check this adds at most about half a second
 * on a desktop, a couple on a phone.
 */
export const MAX_DETOUR_CHECKS = 1200;

/** Colour sources come in fractions (a Signet is 0.75): gaps closer than this are the same. */
const GAP_EPSILON = 1e-6;

/** Money in whole cents, so a running spend doesn't drift. */
const roundCents = (usd: number) => Math.round(usd * 100) / 100;

/** The lines the player can't choose to ignore: they are rules, not typical counts. */
const NEVER_IGNORED: ReadonlySet<string> = new Set(['legal', 'bracket']);

/** The line a correction works on for cards that may not be in the deck. */
export const LEGAL_LINE = 'legal';
const BRACKET = BRACKET_LINE;
const LANDS = 'lands';
const BASIC_LANDS = 'basicLands';
const CURVE = CURVE_LINE;
const CURVE_PREFIX = 'curve:';

/** The order lines are fixed in. */
const GROUP = { legal: 0, bracket: 1, lands: 2, basicLands: 3, colours: 4, roles: 5, types: 6, curve: 7 } as const;

/** One measured line. `key` is per curve bar ('curve:3'); `line` is what the player sees ('curve'). */
interface Line {
  key: string;
  line: string;
  group: number;
  gap: number;
  /** Above the band (or a rule broken): the out card comes from the line. */
  over: boolean;
  /** A line with a band: its count and target, so a pair's effect is read without counting the deck again. */
  band?: { value: number; target: number };
}

interface Candidate {
  fix: FixCard;
  card: TallyCard;
  /** The banded lines one copy counts on. */
  keys: string[];
  /** Whether the bracket rules watch the card: only then is the bracket read again for a pair. */
  bracket: boolean;
}

/** The deck being fixed and what stays the same from move to move. */
interface Work {
  pool: FixPool;
  tally: DeckTally;
  targets: StatTargets;
  bracket: BracketInput;
  choices: StatChoices;
  deckColours: string;
  /** In cards, in the order they are tried: as the pool lists them, the cards to buy after the rest. */
  ins: Candidate[];
  /** Deck cards, weakest first. */
  outs: Candidate[];
  skipped: Set<string>;
  added: Set<CardId>;
  removed: Set<CardId>;
  kept: Set<CardId>;
  illegal: Set<CardId>;
  copyLimits: ReadonlyMap<CardId, number>;
  /** Cards every deck runs (`BracketLimits.everyDeckIds`): only one that breaks a rule, or a copy too many, goes out. */
  everyDeck: Set<CardId>;
  /** Money left to spend; undefined without a spend budget. */
  spendLeft: number | undefined;
  /** Whether dropping below the bracket asked counts as off: the deck as given isn't under it. */
  floorHeld: boolean;
  /** For a move made one at a time: the deck as graded now, which no pair offered may leave worse in any check. */
  now: DeckStatsReport | null;
  /** Pairs left to check looking for detours, shared by every copy of this deck. */
  detourBudget: { checks: number };
}

/** The deck measured once: what a pair is compared against. */
interface Snapshot {
  lines: Map<string, Line>;
  /** The distance: every line's gap. */
  total: number;
  /** The colour rows' share of it. */
  colourTotal: number;
  /** Each colour row's hardest card's mana value, for reading a card's credit toward it. */
  needs: Map<string, number>;
  offenders: Set<CardId>;
  colourless: ColourlessLands;
  /**
   * Whether the curve line is in line (few cards out of place, `CURVE_CARDS_OFF_MAX`, T144). Then its bars count as no
   * gap, and a move may shift them so long as the line stays in line; otherwise each bar off its band is a gap.
   */
  curveInLine: boolean;
}

const pairKey = (inId: CardId, outId: CardId) => `${inId}>${outId}`;
/** 1 for an in card the collection doesn't supply, which sorts after those it does. */
const bought = (c: Candidate) => (c.fix.buyFor === undefined ? 0 : 1);
const byName = (a: Candidate, b: Candidate) => a.fix.card.name.localeCompare(b.fix.card.name) || a.fix.card.id - b.fix.card.id;

const inDeck = (tally: DeckTally, id: CardId) => tally.main.has(id) || tally.commanderIds.has(id);
/** Whether taking a copy of the card out moves the counts: not where it is one that never counted. */
const countsWhenTaken = (tally: DeckTally, id: CardId) => {
  const held = tally.main.get(id)?.quantity ?? 0;
  return held > 0 && held <= (tally.allowed.get(id) ?? held);
};

/** Whether a combo is over the line for the chosen bracket, as Deck stats reads it. */
export const comboOver = (combo: ComboRef, chosen: Bracket, limits: StatTargets['bracketLimits']) =>
  combo.minBracket > chosen ||
  (chosen < limits.extraTurnLoopFromBracket && combo.results.some((r) => limits.extraTurnLoopResults.includes(r)));

/**
 * The pieces of the deck's complete combos the chosen bracket allows: Fix never takes one out. A combo over the bracket
 * is not kept: its pieces are what the bracket line takes out.
 */
export function comboPiecesToKeep(bracket: BracketInput, limits: StatTargets['bracketLimits']): CardId[] {
  const allowed = bracket.combos.filter((c) => c.alsoNeeded.length === 0 && !comboOver(c, bracket.chosen, limits));
  return [...new Set(allowed.flatMap((c) => c.pieceIds))];
}

/**
 * How far the deck is over its bracket, in cards to take out, and the main-deck cards that count against it: Game
 * Changers over the limit in all or in a category, mass land denial below the bracket that allows it, extra-turn cards over the limit, and a
 * piece of each complete combo above the bracket. 0 exactly when Deck stats' bracket line is in line.
 */
function bracketGap(tally: DeckTally, targets: StatTargets, bracket: BracketInput): { gap: number; offenders: Set<CardId> } {
  const limits = targets.bracketLimits;
  const offenders = new Set<CardId>();
  const blame = (ids: readonly CardId[]) => {
    for (const id of ids) if (tally.main.has(id) && holdsCounted(tally, id)) offenders.add(id);
  };
  let gap = 0;
  const power = bracket.signals.power;
  if (power) {
    const share = tallyShare(tally, power.rates);
    const ceiling = powerCeiling(bracket.chosen, power.cuts);
    if (share >= ceiling) {
      // The boundary itself is already over. Strict reductions are useful
      // even when several moves are needed to get below it.
      gap += 1 + share - ceiling;
      blame(
        countedMain(tally)
          .filter((e) => (power.rates[e.card.id] ?? e.card.competitiveRate ?? 0) >= share)
          .map((e) => e.card.id),
      );
    }
  }
  const gameChangersOver = tally.gameChangers - gameChangerLimit(bracket.chosen, limits);
  if (gameChangersOver > 0) {
    gap += gameChangersOver;
    blame(
      countedMain(tally)
        .filter((e) => e.card.gameChanger)
        .map((e) => e.card.id),
    );
  }
  // Every Game Changer's category is in the limits, so a card Fix brings in counts in its category too.
  for (const category of limits.gameChangerCategories) {
    const held = category.cardIds.filter((id) => holdsCounted(tally, id));
    const over = held.length - categoryLimit(category.key, bracket.chosen, limits);
    if (over > 0) {
      gap += over;
      blame(held);
    }
  }
  if (bracket.chosen < limits.massLandDenialFromBracket) {
    const denial = bracket.signals.massLandDenialIds.filter((id) => holdsCounted(tally, id));
    gap += denial.length;
    blame(denial);
  }
  const extraTurns = bracket.signals.extraTurnIds.filter((id) => holdsCounted(tally, id));
  const turnLimit = limits.maxExtraTurnCards[String(bracket.chosen) as keyof typeof limits.maxExtraTurnCards] ?? Number.POSITIVE_INFINITY;
  if (extraTurns.length > turnLimit) {
    gap += extraTurns.length - turnLimit;
    blame(extraTurns);
  }
  for (const combo of bracket.combos) {
    if (combo.alsoNeeded.length > 0 || !combo.pieceIds.every((id) => holdsCounted(tally, id))) continue;
    if (!comboOver(combo, bracket.chosen, limits)) continue;
    gap += 1;
    blame(combo.pieceIds);
  }
  for (const [id, refs] of bracket.overBracketAdds) {
    if (!holdsCounted(tally, id) || !refs.some((c) => comboOver(c, bracket.chosen, limits))) continue;
    gap += 1;
    blame([id]);
  }
  return { gap, offenders };
}

/**
 * How far below the bracket asked the deck reads, where that counts (`Work.floorHeld`): one card, and the share of the
 * power reading it is short of, so a move that raises the reading counts as progress. 0 when Deck stats' bracket check
 * doesn't fail for being under.
 */
function floorGap(work: Work, tally: DeckTally): number {
  if (!work.floorHeld || !underAsked(tally, work.targets, work.bracket)) return 0;
  const power = work.bracket.signals.power;
  const floor = power?.cuts[work.bracket.chosen as keyof typeof power.cuts];
  return 1 + (power && floor != null ? Math.max(0, floor - tallyShare(tally, power.rates)) : 0);
}

/** Cards the deck holds that may not be in it, and copies past their limit: the legal line's gap. */
function ruleBreaks(work: Work): number {
  const { tally } = work;
  let breaks = 0;
  for (const id of work.illegal) breaks += tally.main.get(id)?.quantity ?? 0;
  for (const [id, limit] of work.copyLimits) if (!work.illegal.has(id)) breaks += Math.max(0, (tally.main.get(id)?.quantity ?? 0) - limit);
  return breaks;
}

/** Whether a copy of the card counts on the legal line: the card isn't allowed, or the deck holds too many copies. */
const breaksRule = (work: Work, id: CardId): boolean => {
  if (work.illegal.has(id)) return true;
  const limit = work.copyLimits.get(id);
  return limit !== undefined && (work.tally.main.get(id)?.quantity ?? 0) > limit;
};

const ignored = (work: Work, line: string) => work.choices[line] === 'ignore' && !NEVER_IGNORED.has(line);

/** Whether the deck's curve line is in line, as Deck stats grades it. */
const curveInLine = (tally: DeckTally, targets: StatTargets) =>
  curveCardsOff(targets.curve.map((target, bar) => ({ value: tally.curve[bar] ?? 0, target }))) <= CURVE_CARDS_OFF_MAX;

/** The lines that are plain counts: every one but the colour rows. */
function countLines(work: Work, offenders: Set<CardId>, curveOk: boolean): Line[] {
  const { tally, targets } = work;
  const lines: Line[] = [];
  const rule = (line: string, group: number, gap: number) => {
    if (!ignored(work, line)) lines.push({ key: line, line, group, gap, over: true });
  };
  const band = (key: string, line: string, group: number, value: number, target: number, inLine = false) => {
    if (!ignored(work, line))
      lines.push({ key, line, group, gap: inLine ? 0 : cardsOutsideBand(value, target), over: value > target, band: { value, target } });
  };
  rule(LEGAL_LINE, GROUP.legal, ruleBreaks(work));
  const bracket = bracketGap(tally, targets, work.bracket);
  for (const id of bracket.offenders) offenders.add(id);
  const under = bracket.gap > 0 ? 0 : floorGap(work, tally);
  lines.push({ key: BRACKET, line: BRACKET, group: GROUP.bracket, gap: bracket.gap + under, over: under === 0 });
  band(LANDS, LANDS, GROUP.lands, tally.lands, targets.lands);
  band(BASIC_LANDS, BASIC_LANDS, GROUP.basicLands, tally.basicLands, targets.basicLands);
  for (const r of targets.roles) band(r.roleId, r.roleId, GROUP.roles, tally.roles.get(r.roleId) ?? 0, r.target);
  for (const t of targets.types) band(t.cardType, t.cardType, GROUP.types, tally.types.get(t.cardType) ?? 0, t.target);
  targets.curve.forEach((target, bar) => band(`${CURVE_PREFIX}${bar}`, CURVE, GROUP.curve, tally.curve[bar] ?? 0, target, curveOk));
  return lines;
}

/** The colour rows: a minimum, so only the sources a colour is short count. */
function colourLines(work: Work, needs?: Map<string, number>): Line[] {
  const cap = work.targets.colourSourceCap ?? null;
  const lines: Line[] = [];
  for (const need of colourNeedsOf(countedMain(work.tally), work.tally.commanders, work.deckColours)) {
    const line = `${SOURCES_PREFIX}${need.colour}`;
    needs?.set(need.colour, need.manaValue);
    if (ignored(work, line)) continue;
    lines.push({ key: line, line, group: GROUP.colours, gap: Math.max(0, colourTarget(need.needed, cap) - need.sources), over: false });
  }
  return lines;
}

function snapshot(work: Work): Snapshot {
  const offenders = new Set<CardId>();
  const needs = new Map<string, number>();
  const curveOk = curveInLine(work.tally, work.targets);
  const counts = countLines(work, offenders, curveOk);
  const colours = colourLines(work, needs);
  const colourTotal = colours.reduce((sum, l) => sum + l.gap, 0);
  return {
    lines: new Map([...counts, ...colours].map((l) => [l.key, l])),
    total: counts.reduce((sum, l) => sum + l.gap, 0) + colourTotal,
    colourTotal,
    needs,
    offenders,
    colourless: colourlessLandsIn(countedMain(work.tally)),
    curveInLine: curveOk,
  };
}

/** The banded lines one copy of a card counts on: its roles, and lands or its curve bar and card type. */
function bandKeys(card: TallyCard): string[] {
  const keys = [...new Set(card.roles)];
  if (isFrontLand(card.typeLine)) {
    keys.push(LANDS);
    if (isBasicLand(card)) keys.push(BASIC_LANDS);
    return keys;
  }
  keys.push(`${CURVE_PREFIX}${curveBucket(card.manaValue)}`);
  const type = statCardType(card.typeLine);
  if (type) keys.push(type);
  return keys;
}

/** A card's share of the power reading, as `tallyShare` counts it. */
const rateOf = (work: Work, card: TallyCard) => work.bracket.signals.power?.rates[card.id] ?? card.competitiveRate ?? 0;

/** Whether a copy of the card counts on a line. */
function onLine(c: Candidate, key: string, work: Work, snap: Snapshot): boolean {
  if (key === LEGAL_LINE) return breaksRule(work, c.card.id);
  if (key === BRACKET) {
    if (snap.lines.get(BRACKET)?.over !== false) return snap.offenders.has(c.card.id);
    // Under the bracket: a Game Changer, or a card that raises the power reading.
    const power = work.bracket.signals.power;
    return c.card.gameChanger || (!!power && rateOf(work, c.card) > tallyShare(work.tally, power.rates));
  }
  if (key.startsWith(SOURCES_PREFIX)) {
    const colour = key.slice(SOURCES_PREFIX.length);
    const manaValue = snap.needs.get(colour);
    return manaValue !== undefined && sourceCredit(c.card, colour, manaValue, work.deckColours, snap.colourless) > 0;
  }
  return c.keys.includes(key);
}

/** The lines outside their bands, in the order they are fixed. */
const brokenLines = (snap: Snapshot): Line[] =>
  [...snap.lines.values()].filter((l) => l.gap > GAP_EPSILON).sort((a, b) => a.group - b.group || b.gap - a.gap);

/**
 * In cards that may go in now for a line: not in the deck and not taken out by this plan (a basic land always may),
 * and, for a card the collection doesn't supply, only a line the player opened to buying that it helps.
 */
const liveIns = (work: Work, line: Line): Candidate[] =>
  work.ins.filter(
    (c) =>
      (isBasicLand(c.card) || (!inDeck(work.tally, c.card.id) && !work.removed.has(c.card.id))) &&
      (c.fix.buyFor === undefined || c.fix.buyFor.includes(line.line)) &&
      affordable(work, c),
  );

/** Whether the money left pays for a card: always for an owned card, a basic land, or without a spend budget. */
const affordable = (work: Work, c: Candidate): boolean =>
  withinBudget(c.fix.card, c.fix.owned !== null, isBasicLand(c.card), work.spendLeft ?? null);

/** What bringing a card in costs: its price when the player doesn't own it and it isn't a basic land. */
const costOf = (c: Candidate): number => (c.fix.owned !== null || isBasicLand(c.card) ? 0 : (c.fix.card.price?.usd ?? 0));

/** Deck cards that may come out now: still in the deck, not added this round, not a kept combo piece or a card every deck runs. */
const liveOuts = (work: Work): Candidate[] =>
  work.outs.filter(
    ({ card: { id } }) =>
      work.tally.main.has(id) && !work.added.has(id) && ((!work.kept.has(id) && !work.everyDeck.has(id)) || breaksRule(work, id)),
  );

/** Runs `read` on the deck with one copy of `cardIn` in and one of `cardOut` out, and puts the deck back. */
function withPair<T>(work: Work, cardIn: TallyCard, cardOut: TallyCard, read: () => T): T {
  const { tally } = work;
  // The deck's own copy of the out card goes back as it was.
  const held = tally.main.get(cardOut.id)?.card ?? cardOut;
  applyCard(tally, cardIn, 1);
  applyCard(tally, held, -1);
  try {
    return read();
  } finally {
    applyCard(tally, held, 1);
    applyCard(tally, cardIn, -1);
  }
}

/** What a move may put off: nothing, or any line but the rules and the bracket's limits (a detour's first move). */
type Loosened = 'none' | 'detour';

/**
 * Whether the pair lowers the distance and the line's own gap, and pushes no line that was in its band out of it
 * (`loose` says what it may put off). Taking out a card that breaks a rule need not lower the distance: the card coming
 * in only has to break nothing. The banded lines are read from the two cards alone; the bracket is read again only for a
 * card its rules watch, and the mana base only for a pair the counts allow.
 */
function valid(work: Work, snap: Snapshot, line: Line, cardIn: Candidate, cardOut: Candidate, loose: Loosened = 'none'): boolean {
  if (cardIn.card.id === cardOut.card.id || work.illegal.has(cardIn.card.id)) return false;
  const rule = line.key === LEGAL_LINE;
  /** The lines the card going out leaves; none for a card that counted toward none. */
  const lost = countsWhenTaken(work.tally, cardOut.card.id) ? cardOut.keys : [];
  let counts = snap.total - snap.colourTotal;
  let lineGap = line.gap;
  const move = (key: string, gap: number, mayPutOff = loose === 'detour'): boolean => {
    const before = snap.lines.get(key);
    if (!before) return true;
    if (gap > GAP_EPSILON && before.gap <= GAP_EPSILON && !mayPutOff) return false;
    counts += gap - before.gap;
    if (key === line.key) lineGap = gap;
    return true;
  };
  // An in-line curve is read as one line after the pair: its bars may shift while it stays in line.
  const curveMoves = new Map<number, number>();
  const band = (key: string, delta: number): boolean => {
    const before = snap.lines.get(key)?.band;
    if (before && snap.curveInLine && key.startsWith(CURVE_PREFIX)) {
      const bar = Number(key.slice(CURVE_PREFIX.length));
      curveMoves.set(bar, (curveMoves.get(bar) ?? 0) + delta);
      return true;
    }
    return !before || move(key, cardsOutsideBand(before.value + delta, before.target));
  };
  for (const key of cardIn.keys) if (!lost.includes(key) && !band(key, 1)) return false;
  for (const key of lost) if (!cardIn.keys.includes(key) && !band(key, -1)) return false;
  if (curveMoves.size > 0) {
    const bars = work.targets.curve.map((target, bar) => ({ value: (work.tally.curve[bar] ?? 0) + (curveMoves.get(bar) ?? 0), target }));
    if (curveCardsOff(bars) > CURVE_CARDS_OFF_MAX && loose !== 'detour') return false;
  }
  if (breaksRule(work, cardOut.card.id) && !move(LEGAL_LINE, (snap.lines.get(LEGAL_LINE)?.gap ?? 1) - 1)) return false;
  if (cardIn.bracket || cardOut.bracket) {
    const [over, under] = withPair(work, cardIn.card, cardOut.card, () => {
      const gap = bracketGap(work.tally, work.targets, work.bracket).gap;
      // A detour takes a deck over its limits to under them first, and its next moves bring it back up.
      return [gap, gap > 0 || loose === 'detour' ? 0 : floorGap(work, work.tally)];
    });
    // A limit is a rule of the bracket: not even a detour's first move goes over one.
    if (!move(BRACKET, over + under, over === 0 && loose === 'detour')) return false;
  }
  // The colour rows can only add to the distance: a pair the counts already rule out needs no mana base.
  if (counts >= snap.total - GAP_EPSILON && loose !== 'detour' && !rule) return false;
  const colourLine = line.key.startsWith(SOURCES_PREFIX);
  if (!colourLine && lineGap >= line.gap - GAP_EPSILON) return false;

  const power = work.pool.power ?? work.bracket.signals.power;
  if (power || work.pool.forbidden || work.pool.extraTurns) {
    const before = power ? tallyShare(work.tally, power.rates) : 0;
    const turns = () => work.pool.extraTurns?.filter((id) => inDeck(work.tally, id)).length ?? 0;
    const limit = Math.max(
      turns(),
      work.targets.bracketLimits.maxExtraTurnCards[String(work.bracket.chosen) as '1' | '2' | '3' | '4' | '5'] ?? Infinity,
    );
    if (
      !withPair(work, cardIn.card, cardOut.card, () => {
        if (
          turns() > limit ||
          work.pool.forbidden?.some((ids) => ids.includes(cardIn.card.id) && ids.every((id) => inDeck(work.tally, id)))
        )
          return false;
        return !power || withinPower(before, tallyShare(work.tally, power.rates), powerCeiling(work.bracket.chosen, power.cuts));
      })
    )
      return false;
  }
  // A detour's first move may put a colour off, and the deck is measured after it anyway: no mana base to read here.
  if (loose === 'detour' && !colourLine) return true;
  const colours = withPair(work, cardIn.card, cardOut.card, () => colourLines(work));
  let colourTotal = 0;
  if (colourLine) lineGap = 0;
  for (const l of colours) {
    if (l.gap > GAP_EPSILON && (snap.lines.get(l.key)?.gap ?? 0) <= GAP_EPSILON && loose !== 'detour') return false;
    colourTotal += l.gap;
    if (l.key === line.key) lineGap = l.gap;
  }
  return (loose === 'detour' || rule || counts + colourTotal < snap.total - GAP_EPSILON) && lineGap < line.gap - GAP_EPSILON;
}

interface Pair {
  in: Candidate;
  out: Candidate;
}

/**
 * The cards a line's pairs are made from, in the order Fix tries them. A line under its band: the in cards on it, each
 * against every out card (`outMajor` false). A line over it: the out cards on it, each against the in cards that help
 * a short line, then the rest.
 */
function pairOrder(work: Work, snap: Snapshot, line: Line): { ins: Candidate[]; outs: Candidate[]; outMajor: boolean } {
  const ins = liveIns(work, line);
  const outs = liveOuts(work);
  if (!line.over) {
    const helping = ins.filter((c) => onLine(c, line.key, work, snap));
    // Under the bracket, only the strongest cards raise the reading enough to matter: Game Changers, then by rate.
    if (line.key === BRACKET)
      helping.sort((a, b) => Number(b.card.gameChanger) - Number(a.card.gameChanger) || rateOf(work, b.card) - rateOf(work, a.card));
    return { ins: helping, outs, outMajor: false };
  }
  const short = brokenLines(snap).filter((l) => !l.over);
  const helps = (c: Candidate) => short.some((l) => onLine(c, l.key, work, snap));
  const ordered = [...ins.filter(helps), ...ins.filter((c) => !helps(c))];
  return {
    ins: line.key === LEGAL_LINE ? restoringFirst(work, snap, ordered) : ordered,
    outs: outs.filter((c) => onLine(c, line.key, work, snap)),
    outMajor: true,
  };
}

/** How many failing checks one more copy of a card would bring to passing. */
function checksRestored(work: Work, snap: Snapshot, c: Candidate, under: boolean): number {
  const failing = brokenLines(snap);
  applyCard(work.tally, c.card, 1);
  try {
    let restored = under && !underAsked(work.tally, work.targets, work.bracket) ? 1 : 0;
    for (const l of failing) {
      if (l.band && l.line !== CURVE && c.keys.includes(l.key) && cardsOutsideBand(l.band.value + 1, l.band.target) === 0) restored += 1;
    }
    if (!snap.curveInLine && !isFrontLand(c.card.typeLine) && curveInLine(work.tally, work.targets)) restored += 1;
    const makesMana = !!(c.card.producedMana || c.card.findsMana);
    if (makesMana && failing.some((l) => l.key.startsWith(SOURCES_PREFIX))) {
      const after = colourLines(work);
      restored += failing.filter((l) => after.some((a) => a.key === l.key && a.gap <= GAP_EPSILON)).length;
    }
    return restored;
  } finally {
    applyCard(work.tally, c.card, -1);
  }
}

/** The cards that bring a failing check back ahead of the rest, the most checks first; otherwise in the order given. */
function restoringFirst(work: Work, snap: Snapshot, ins: readonly Candidate[]): Candidate[] {
  const under = underAsked(work.tally, work.targets, work.bracket);
  return ins
    .map((c) => ({ c, restored: checksRestored(work, snap, c, under) }))
    .sort((a, b) => b.restored - a.restored)
    .map(({ c }) => c);
}

/** Whether a pair leaves every check that passes now passing, and the deck at its bracket, graded as Review grades it. */
function costsNothing(work: Work, now: DeckStatsReport, cardIn: TallyCard, cardOut: TallyCard): boolean {
  const after = withPair(work, cardIn, cardOut, () => gradeDeck(work.tally, work.targets, work.bracket, work.tally, work.choices));
  return !(after.bracket.under && !now.bracket.under) && [...stateFlips(now, after).values()].every((state) => state === 'ok');
}

/** Whether Fix may offer a pair for a line: valid, not passed on unless `withSkipped`, and one at a time, costing nothing. */
const pairCheck =
  (work: Work, snap: Snapshot, line: Line, withSkipped: boolean, loose: Loosened = 'none') =>
  (cardIn: Candidate, cardOut: Candidate): boolean =>
    (withSkipped || !work.skipped.has(pairKey(cardIn.card.id, cardOut.card.id))) &&
    valid(work, snap, line, cardIn, cardOut, loose) &&
    (work.now === null || costsNothing(work, work.now, cardIn.card, cardOut.card));

/** A line's pairs, in the order Fix tries them. */
function* pairsOf(work: Work, snap: Snapshot, line: Line): Generator<Pair> {
  const { ins, outs, outMajor } = pairOrder(work, snap, line);
  if (outMajor) for (const out of outs) for (const cardIn of ins) yield { in: cardIn, out };
  else for (const cardIn of ins) for (const out of outs) yield { in: cardIn, out };
}

/** The first valid pair for a line; with `withSkipped`, the pairs the player passed on count too. `budget` caps the pairs checked. */
function moveFor(work: Work, snap: Snapshot, line: Line, withSkipped = false, budget?: { checks: number }): Pair | null {
  const check = pairCheck(work, snap, line, withSkipped);
  for (const pair of pairsOf(work, snap, line)) {
    if (budget && budget.checks-- <= 0) return null;
    if (check(pair.in, pair.out)) return pair;
  }
  return null;
}

/** Makes a move on the deck being fixed. */
function commit(work: Work, pair: Pair): void {
  applyCard(work.tally, pair.in.card, 1);
  applyCard(work.tally, work.tally.main.get(pair.out.card.id)?.card ?? pair.out.card, -1);
  // Copies of a basic land are all alike: one coming in doesn't pin the rest, and one going out may come back.
  if (!isBasicLand(pair.in.card)) work.added.add(pair.in.card.id);
  if (!isBasicLand(pair.out.card)) work.removed.add(pair.out.card.id);
  if (work.spendLeft !== undefined) work.spendLeft = roundCents(work.spendLeft - costOf(pair.in));
}

/** A copy of the deck being fixed, for trying moves on. The detour budget stays shared. */
const fork = (work: Work): Work => ({ ...work, tally: cloneTally(work.tally), added: new Set(work.added), removed: new Set(work.removed) });

/** How a deck stands: the rules it breaks, and the checks Deck stats and Review count as passed. */
interface Standing {
  breaks: number;
  passed: number;
}

const standing = (work: Work): Standing => ({
  breaks: ruleBreaks(work),
  passed: gradeDeck(work.tally, work.targets, work.bracket, work.tally, work.choices).okCount,
});

/** Never a check fewer than `floor`, and then fewer rules broken than `b`, or as many and more checks. */
const better = (a: Standing, b: Standing, floor = b.passed) =>
  a.passed >= floor && (a.breaks < b.breaks || (a.breaks === b.breaks && a.passed > b.passed));

interface Step {
  line: string;
  pair: Pair;
}

/** The lines outside their bands `after` that weren't `before`, by key. */
const putOffKeys = (before: Snapshot, after: Snapshot): string[] =>
  brokenLines(after)
    .filter((l) => {
      const was = before.lines.get(l.key);
      return (was?.gap ?? 0) <= GAP_EPSILON || (l.key === BRACKET && was?.over === true && !l.over);
    })
    .map((l) => l.key);

/**
 * The moves that take a line no valid move is left for: one that lowers its gap and puts something else off, then the
 * valid moves that bring that back (`MAX_DETOUR_RESTORES`). Null unless the deck passes more checks after them than
 * before. `work` is left as it was.
 */
function detour(work: Work, snap: Snapshot, line: Line): Step[] | null {
  const before = standing(work);
  const check = pairCheck(work, snap, line, false, 'detour');
  /** A card going out with what its move put off, once tried: the same again would be brought back no differently. */
  const tried = new Set<string>();
  let checks = 0;
  for (const pair of pairsOf(work, snap, line)) {
    if (tried.size >= MAX_DETOUR_TRIES || checks >= MAX_DETOUR_LINE_CHECKS || work.detourBudget.checks <= 0) return null;
    checks += 1;
    work.detourBudget.checks -= 1;
    if (!check(pair.in, pair.out)) continue;
    const trial = fork(work);
    commit(trial, pair);
    const signature = `${pair.out.card.id}:${putOffKeys(snap, snapshot(trial)).join()}`;
    if (tried.has(signature)) continue;
    tried.add(signature);
    const steps: Step[] = [{ line: line.line, pair }];
    while (steps.length <= MAX_DETOUR_RESTORES) {
      const after = snapshot(trial);
      const lostKeys = new Set(putOffKeys(snap, after));
      let restore: Step | null = null;
      for (const lost of brokenLines(after).filter((l) => lostKeys.has(l.key))) {
        const found = moveFor(trial, after, lost, false, trial.detourBudget);
        if (!found) continue;
        restore = { line: lost.line, pair: found };
        break;
      }
      if (!restore) break;
      commit(trial, restore.pair);
      steps.push(restore);
    }
    if (better(standing(trial), before)) return steps;
  }
  return null;
}

function start(input: FixInput, oneAtATime = false): Work {
  const power = input.pool.power ?? input.bracket.signals.power;
  const bracket = power ? { ...input.bracket, signals: { ...input.bracket.signals, power } } : input.bracket;
  // The cards the bracket rules watch: Game Changers, mass land denial, extra turns and combo pieces.
  const watched = new Set<CardId>([
    ...bracket.signals.massLandDenialIds,
    ...bracket.signals.extraTurnIds,
    ...bracket.combos.flatMap((c) => c.pieceIds),
    ...bracket.overBracketAdds.keys(),
  ]);
  const candidate = (fix: FixCard): Candidate => {
    const card = toTallyCard(fix.card, fix.roles);
    return { fix, card, keys: bandKeys(card), bracket: !!power || card.gameChanger || watched.has(card.id) };
  };
  const once = (cards: readonly FixCard[]) => [...new Map(cards.map((c) => [c.card.id, c])).values()].map(candidate);
  // The cards that may not be in the deck count toward nothing, whether or not the tally was built knowing them.
  const allowed = new Map(input.tally.allowed);
  for (const id of input.illegalIds) allowed.set(id, 0);
  for (const [id, limit] of input.copyLimits ?? []) allowed.set(id, Math.min(limit, allowed.get(id) ?? limit));
  const tally = buildTally([...input.tally.main.values()], input.tally.commanders, allowed);
  return {
    floorHeld: !underAsked(tally, input.targets, bracket),
    now: oneAtATime ? gradeDeck(tally, input.targets, bracket, tally, input.choices) : null,
    detourBudget: { checks: MAX_DETOUR_CHECKS },
    pool: input.pool,
    tally,
    targets: input.targets,
    bracket,
    choices: input.choices,
    deckColours: manaLetters(input.tally.commanders.flatMap((c) => [...(c.colorIdentity ?? '')])),
    // What the collection supplies first, then what would be bought; each as the pool lists them. The pool comes best
    // first, and in Owned first with an owned card ahead of an unowned one that scores a little higher (`fixPool`).
    ins: once(input.pool.ins).sort((a, b) => bought(a) - bought(b)),
    outs: once(input.pool.deck).sort((a, b) => a.fix.score - b.fix.score || byName(a, b)),
    skipped: new Set(input.skipped.map((p) => pairKey(p.inId, p.outId))),
    added: new Set(input.addedIds),
    removed: new Set(),
    kept: new Set(input.protectedIds),
    illegal: new Set(input.illegalIds),
    copyLimits: input.copyLimits ?? new Map(),
    everyDeck: new Set(input.targets.bracketLimits.everyDeckIds),
    spendLeft: input.spendLeftUsd,
  };
}

/** The lines outside their bands in the order Fix takes them, `focusLine` first. */
function linesInOrder(snap: Snapshot, focusLine?: string): Line[] {
  const broken = brokenLines(snap);
  return focusLine === undefined ? broken : [...broken.filter((l) => l.line === focusLine), ...broken.filter((l) => l.line !== focusLine)];
}

const toMove = ({ line, pair }: Step): FixMove => ({ line, in: pair.in.fix.card, out: pair.out.fix.card });

/** The first line, in order (`focusLine` first), that has a valid pair. */
function nextStep(work: Work, snap: Snapshot, focusLine?: string): Step | null {
  for (const line of linesInOrder(snap, focusLine)) {
    const pair = moveFor(work, snap, line);
    if (pair) return { line: line.line, pair };
  }
  return null;
}

/** The first detour, lines in the order Fix takes them. */
function nextDetour(work: Work, snap: Snapshot): Step[] | null {
  for (const line of brokenLines(snap)) {
    const steps = detour(work, snap, line);
    if (steps) return steps;
  }
  return null;
}

/** The next move made one at a time: the first line, in order (`focusLine` first), with a pair that costs nothing. */
export function nextFixMove(input: FixInput): FixMove | null {
  const work = start(input, true);
  const step = nextStep(work, snapshot(work), input.focusLine);
  return step ? toMove(step) : null;
}

/**
 * The card a correction for illegal cards takes out with nothing in its place: one that breaks a rule, where no card can
 * take its place without costing a check, a basic land included, and every pair that could was passed on. Null where one
 * can, or no such card is in the main deck.
 */
export function legalTakeOut(input: FixInput): CardSummary | null {
  const work = start(input, true);
  const snap = snapshot(work);
  const line = snap.lines.get(LEGAL_LINE);
  if (!line || line.gap <= GAP_EPSILON || moveFor(work, snap, line)) return null;
  return liveOuts(work).find((c) => breaksRule(work, c.card.id))?.fix.card ?? null;
}

/**
 * The pairs Fix lets the player browse for one line, found as they are asked for and kept, so going back costs
 * nothing. Each pair found runs a simulated move (`valid`, about 0.3 ms), so the screen asks for a couple ahead of the
 * one on screen rather than for all of them.
 */
export interface FixBrowser {
  /** The line the pairs are for, as `nextFixMove` names it. */
  readonly line: string;
  /** The card to take out at `outIndex`; 0 is `nextFixMove`'s. Null past the last one. */
  out(outIndex: number): CardSummary | null;
  /** The card to bring in at `inIndex` for the card to take out at `outIndex`; (0, 0) is `nextFixMove`'s. Null past the last one. */
  in(outIndex: number, inIndex: number): CardSummary | null;
}

/** Cards to take out Fix lists for one line: more than a player browses before choosing. */
export const MAX_FIX_OUT_OPTIONS = 10;
/** Cards to bring in it lists for each card going out, for the same reason. */
export const MAX_FIX_IN_OPTIONS = 10;
/**
 * Pairs one step may check before its list counts as ended. On the test decks a step takes under 2 ms; at about
 * 0.3 ms a check, this keeps one that finds nothing (cards no in fits) near a frame.
 */
export const MAX_FIX_STEP_CHECKS = 64;

/** A card to take out, the ins found for it so far, and where the search for the next one goes on. */
interface OutSlot {
  out: Candidate;
  ins: Candidate[];
  /** Index into the line's ins the next search starts at; past the end, or `ended`, nothing more is looked for. */
  from: number;
  ended: boolean;
}

/**
 * The first line, in order (`focusLine` first), that has a valid pair, as a browser over its pairs. Its first card to
 * take out is `nextFixMove`'s, then the rest in the order Fix tries them (weakest first); each one's ins in the order
 * Fix tries them (best first). Null when no line has a pair.
 */
export function fixBrowser(input: FixInput): FixBrowser | null {
  const work = start(input, true);
  const snap = snapshot(work);
  for (const line of linesInOrder(snap, input.focusLine)) {
    const first = moveFor(work, snap, line);
    if (!first) continue;
    const { ins, outs, outMajor } = pairOrder(work, snap, line);
    const check = pairCheck(work, snap, line, false);
    // No in ahead of the first pair's fits its out (over the band it is the out's first valid in; under it, an earlier
    // in fits no out at all), so its search goes on after it.
    const slots: OutSlot[] = [{ out: first.out, ins: [first.in], from: ins.indexOf(first.in) + 1, ended: false }];
    // The search for more outs skips what the first pair already ruled out: over the band, every out ahead of its out
    // has no in; under it, every in ahead of its in fits no out. Rechecking those would spend the step's checks.
    let nextOut = outMajor ? outs.indexOf(first.out) + 1 : 0;
    const firstIn = outMajor ? 0 : ins.indexOf(first.in);
    let outsEnded = false;

    /** Finds the next in for a slot, within one step's checks; marks the slot ended when there is none. */
    const findIn = (slot: OutSlot): void => {
      for (let checks = 0; slot.from < ins.length && checks < MAX_FIX_STEP_CHECKS; checks += 1) {
        const cardIn = ins[slot.from++]!;
        if (check(cardIn, slot.out)) {
          slot.ins.push(cardIn);
          return;
        }
      }
      slot.ended = true;
    };
    /** Finds the next card to take out that has an in, within one step's checks; marks the list ended when there is none. */
    const findOut = (): void => {
      let checks = 0;
      while (nextOut < outs.length && checks < MAX_FIX_STEP_CHECKS) {
        const cardOut = outs[nextOut++]!;
        if (cardOut === first.out) continue;
        for (let from = firstIn; from < ins.length && checks < MAX_FIX_STEP_CHECKS; from += 1) {
          checks += 1;
          if (check(ins[from]!, cardOut)) {
            slots.push({ out: cardOut, ins: [ins[from]!], from: from + 1, ended: false });
            return;
          }
        }
      }
      outsEnded = true;
    };
    const slotAt = (outIndex: number): OutSlot | undefined => {
      while (slots.length <= outIndex && slots.length < MAX_FIX_OUT_OPTIONS && !outsEnded) findOut();
      return slots[outIndex];
    };

    return {
      line: line.line,
      out: (outIndex) => slotAt(outIndex)?.out.fix.card ?? null,
      in: (outIndex, inIndex) => {
        const slot = slotAt(outIndex);
        if (!slot) return null;
        while (slot.ins.length <= inIndex && slot.ins.length < MAX_FIX_IN_OPTIONS && !slot.ended) findIn(slot);
        return slot.ins[inIndex]?.fix.card ?? null;
      },
    };
  }
  return null;
}

/**
 * Whether one more copy of a card would leave a line above its band: lands and basic lands, its roles, and for a
 * nonland its card type and curve bar. Add deals no such card, so it never breaks a line that was in line. A line the
 * player ignores doesn't count.
 */
export function addBreaksBand(tally: DeckTally, targets: StatTargets, card: TallyCard, choices: StatChoices = {}): boolean {
  const roleTargets = new Map(targets.roles.map((r) => [r.roleId, r.target]));
  const typeTargets = new Map(targets.types.map((t) => [t.cardType, t.target]));
  const over = (line: string, held: number, target: number | undefined) =>
    target !== undefined && choices[line] !== 'ignore' && held + 1 > upperEdge(target);
  return bandKeys(card).some((key) => {
    if (key === LANDS) return over(LANDS, tally.lands, targets.lands);
    if (key === BASIC_LANDS) return over(BASIC_LANDS, tally.basicLands, targets.basicLands);
    if (key.startsWith(CURVE_PREFIX)) {
      const bar = Number(key.slice(CURVE_PREFIX.length));
      return over(CURVE, tally.curve[bar] ?? 0, targets.curve[bar]);
    }
    const role = roleTargets.get(key);
    if (role !== undefined) return over(key, tally.roles.get(key) ?? 0, role);
    return over(key, tally.types.get(key) ?? 0, typeTargets.get(key));
  });
}

/**
 * Every move, each found on the deck as the moves before it leave it, cut back to where the deck stands best: what
 * "Preview fixes" shows. Empty when no set of moves leaves the deck better than it is (`better`).
 */
export function planFixes(input: FixInput): FixMove[] {
  const work = start(input);
  const now = standing(work);
  let best = { at: 0, ...now };
  const moves: FixMove[] = [];
  const take = (step: Step) => {
    commit(work, step.pair);
    moves.push(toMove(step));
    const after = standing(work);
    // Rules come first: the fewest broken, at whatever count the deck passes now or above.
    if (better(after, best, now.passed)) best = { at: moves.length, ...after };
  };
  while (moves.length < MAX_FIX_MOVES) {
    const snap = snapshot(work);
    const step = nextStep(work, snap);
    if (step) {
      take(step);
      continue;
    }
    const steps = nextDetour(work, snap);
    if (!steps || moves.length + steps.length > MAX_FIX_MOVES) break;
    for (const s of steps) take(s);
  }
  return moves.slice(0, best.at);
}

/**
 * The counted lines outside their bands, in the order Fix takes them, each with whether a move is left for it and, when
 * none is, why: every pair left was skipped, no card to bring in, or no card that is safe to take out.
 */
export function fixLines(input: FixInput): FixLine[] {
  const work = start(input, true);
  const snap = snapshot(work);
  const out = new Map<string, FixLine>();
  for (const line of brokenLines(snap)) {
    let blocked: FixBlock | null = null;
    // A card that breaks a rule can at least be taken out (`legalTakeOut`).
    const takeOut = line.key === LEGAL_LINE && liveOuts(work).some((c) => breaksRule(work, c.card.id));
    if (!takeOut && !moveFor(work, snap, line)) {
      if (moveFor(work, snap, line, true)) blocked = 'skipped';
      else if (line.over) blocked = liveOuts(work).some((c) => onLine(c, line.key, work, snap)) ? 'noCardIn' : 'noCardOut';
      else blocked = liveIns(work, line).some((c) => onLine(c, line.key, work, snap)) ? 'noCardOut' : 'noCardIn';
    }
    const known = out.get(line.line);
    // The curve's bars read as one line: open while any bar has a move left.
    if (!known) out.set(line.line, { line: line.line, gap: line.gap, blocked });
    else
      out.set(line.line, {
        line: line.line,
        gap: known.gap + line.gap,
        blocked: known.blocked === null || blocked === null ? null : known.blocked,
      });
  }
  return [...out.values()];
}

/**
 * Whether a plan's moves, or the ones the player left selected, may be applied: each still can be made (its cards are
 * there to trade, the money and the collection's rules hold), and together they leave the deck passing at least the
 * checks it passes now, with no rule broken or bracket limit gone over that wasn't.
 */
export function fixSelectionAllowed(input: FixInput, moves: readonly FixMove[]): boolean {
  const work = start(input);
  const now = standing(work);
  const overNow = bracketGap(work.tally, work.targets, work.bracket).gap;
  const underNow = underAsked(work.tally, work.targets, work.bracket);
  for (const move of moves) {
    const incoming = work.ins.find((c) => c.card.id === move.in.id);
    const outgoing = liveOuts(work).find((c) => c.card.id === move.out.id);
    if (!incoming || !outgoing || work.illegal.has(incoming.card.id)) return false;
    const taken = !isBasicLand(incoming.card) && (inDeck(work.tally, incoming.card.id) || work.removed.has(incoming.card.id));
    const unbought = incoming.fix.buyFor !== undefined && !incoming.fix.buyFor.includes(move.line);
    if (taken || unbought || !affordable(work, incoming)) return false;
    commit(work, { in: incoming, out: outgoing });
    if (work.pool.forbidden?.some((ids) => ids.includes(incoming.card.id) && ids.every((id) => inDeck(work.tally, id)))) return false;
  }
  const after = standing(work);
  // Leaving out the move that brought the bracket back would leave the deck under it.
  if (!underNow && underAsked(work.tally, work.targets, work.bracket)) return false;
  return after.passed >= now.passed && after.breaks <= now.breaks && bracketGap(work.tally, work.targets, work.bracket).gap <= overNow;
}
