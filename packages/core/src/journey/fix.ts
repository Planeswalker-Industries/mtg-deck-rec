import type { Bracket, CardId, CardSummary, ComboRef, FixCard, FixPool, StatChoices, StatTargets } from '../contract';
import { categoryLimit, gameChangerLimit, powerCeiling, withinPower } from '../formats/commander/bracket';
import { COMMANDER_DECK_SIZE } from '../formats/commander/validate';
import { cardsOutsideBand, upperEdge } from '../scoring/bands';
import { withinBudget } from '../scoring/budget';
import { curveBucket, isFrontLand, statCardType } from '../scoring/curve';
import { isBasicLand } from './builder';
import {
  CURVE_CARDS_OFF_MAX,
  curveCardsOff,
  tallyShare,
  applyCard,
  cloneTally,
  toTallyCard,
  type BracketInput,
  type DeckTally,
  type TallyCard,
} from './deck-tally';
import { colourlessLandsIn, colourTarget, manaBase, manaLetters, sourceCredit, type ColourlessLands } from './mana-base';

/**
 * Fix: paired moves, one card in and one out, that bring the Deck stats lines into their bands.
 *
 * - The *distance* of a deck is, over the counted lines, the cards each line sits outside its band (for a colour row
 *   the sources it is short, for the curve per bar). An ignored line counts nothing.
 * - A move is *valid* when it lowers the distance, lowers the gap of the line it is for, and pushes no line that was
 *   in its band out of it.
 * - Lines are taken in order: not legal, bracket, lands, basic lands, colour sources, roles, card types, curve; inside
 *   a group the largest gap first.
 * - A line under its band: the in cards that help it, in the pool's order (best first), each against the out cards,
 *   weakest first. A
 *   line over it: the out cards on the line, weakest first, each against the in cards that help a short line, then
 *   the rest, best first. The first valid pair is the move.
 * - An in card the collection doesn't supply (`FixCard.buyFor`) comes in only for a line the player opened to buying,
 *   and after every card the collection supplies: buying is for what the collection can't do.
 * - With money left to spend (`spendLeftUsd`, T091), an in card the player doesn't own and that isn't a basic land
 *   comes in only while its price fits, and a plan lowers the money left by each one it brings in.
 *
 * Every move lowers the distance, so a plan ends. Pure: the scores are those the pool was fetched with.
 */

// The pool's shapes are the contract's (v35): the server sends them, and the engine reads them as sent.
export type { FixCard, FixPool, StatChoice, StatChoices } from '../contract';

/**
 * The line of a move made on the Combos step at 100: a combo's missing card in for a card out (`outsForCardIn`). Not a
 * Deck stats line: Fix's counts, its labels and Finish's leftovers leave it out, and no plan makes one.
 */
export const COMBO_LINE = 'combo';

export interface FixMove {
  /**
   * The line this move is for: 'legal', 'bracket', 'lands', 'basicLands', 'sources:U', a role id, a card type, 'curve',
   * or `COMBO_LINE` for a combo's card taken in at 100.
   */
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

/** Colour sources come in fractions (a Signet is 0.75): gaps closer than this are the same. */
const GAP_EPSILON = 1e-6;

/** Money in whole cents, so a running spend doesn't drift. */
const roundCents = (usd: number) => Math.round(usd * 100) / 100;

/** The lines the player can't choose to ignore: they are rules, not typical counts. */
const NEVER_IGNORED: ReadonlySet<string> = new Set(['legal', 'bracket']);

const LEGAL = 'legal';
const BRACKET = 'bracket';
const LANDS = 'lands';
const BASIC_LANDS = 'basicLands';
const CURVE = 'curve';
const SOURCES_PREFIX = 'sources:';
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
  /** Money left to spend; undefined without a spend budget. */
  spendLeft: number | undefined;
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

/** Whether a combo is over the line for the chosen bracket, as Deck stats reads it. */
const comboOver = (combo: ComboRef, chosen: Bracket, limits: StatTargets['bracketLimits']) =>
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
    for (const id of ids) if (tally.main.has(id)) offenders.add(id);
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
      blame([...tally.main.values()].filter((e) => (power.rates[e.card.id] ?? e.card.competitiveRate ?? 0) >= share).map((e) => e.card.id));
    }
  }
  const gameChangersOver = tally.gameChangers - gameChangerLimit(bracket.chosen, limits);
  if (gameChangersOver > 0) {
    gap += gameChangersOver;
    blame([...tally.main.values()].filter((e) => e.card.gameChanger).map((e) => e.card.id));
  }
  // Every Game Changer's category is in the limits, so a card Fix brings in counts in its category too.
  for (const category of limits.gameChangerCategories) {
    const held = category.cardIds.filter((id) => inDeck(tally, id));
    const over = held.length - categoryLimit(category.key, bracket.chosen, limits);
    if (over > 0) {
      gap += over;
      blame(held);
    }
  }
  if (bracket.chosen < limits.massLandDenialFromBracket) {
    const denial = bracket.signals.massLandDenialIds.filter((id) => inDeck(tally, id));
    gap += denial.length;
    blame(denial);
  }
  const extraTurns = bracket.signals.extraTurnIds.filter((id) => inDeck(tally, id));
  const turnLimit = limits.maxExtraTurnCards[String(bracket.chosen) as keyof typeof limits.maxExtraTurnCards] ?? Number.POSITIVE_INFINITY;
  if (extraTurns.length > turnLimit) {
    gap += extraTurns.length - turnLimit;
    blame(extraTurns);
  }
  for (const combo of bracket.combos) {
    if (combo.alsoNeeded.length > 0 || !combo.pieceIds.every((id) => inDeck(tally, id))) continue;
    if (!comboOver(combo, bracket.chosen, limits)) continue;
    gap += 1;
    blame(combo.pieceIds);
  }
  for (const [id, refs] of bracket.overBracketAdds) {
    if (!inDeck(tally, id) || !refs.some((c) => comboOver(c, bracket.chosen, limits))) continue;
    gap += 1;
    blame([id]);
  }
  return { gap, offenders };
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
  let illegal = 0;
  for (const id of work.illegal) illegal += tally.main.get(id)?.quantity ?? 0;
  for (const [id, limit] of work.copyLimits) if (!work.illegal.has(id)) illegal += Math.max(0, (tally.main.get(id)?.quantity ?? 0) - limit);
  rule(LEGAL, GROUP.legal, illegal);
  const bracket = bracketGap(tally, targets, work.bracket);
  for (const id of bracket.offenders) offenders.add(id);
  rule(BRACKET, GROUP.bracket, bracket.gap);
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
  const mana = manaBase([...work.tally.main.values()], work.tally.commanders, work.deckColours);
  const lines: Line[] = [];
  for (const need of mana.colours) {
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
    colourless: colourlessLandsIn([...work.tally.main.values()]),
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

/** Whether a copy of the card counts on a line. */
function onLine(c: Candidate, key: string, work: Work, snap: Snapshot): boolean {
  if (key === LEGAL) return breaksRule(work, c.card.id);
  if (key === BRACKET) return snap.offenders.has(c.card.id);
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

/** Deck cards that may come out now: still in the deck, not added this round, not a kept combo piece. */
const liveOuts = (work: Work): Candidate[] =>
  work.outs.filter((c) => work.tally.main.has(c.card.id) && !work.added.has(c.card.id) && !work.kept.has(c.card.id));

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

/** The in-line curve read as one line after a pair (`walkPair`): it has no key of its own in a snapshot. */
const CURVE_AS_ONE: Line = { key: CURVE, line: CURVE, group: GROUP.curve, gap: 0, over: false };

/**
 * Each counted line a pair changes, with its gap after the pair and before it, given to `see` in turn; `see` returns
 * false to stop, and the walk then returns false. The banded lines are read from the two cards alone (an in-line curve
 * as one line, `CURVE`, its gap before 0), then the legal line, then the bracket, read again only for a card its rules
 * watch. The colour rows and the pool's bracket rules (`poolRulesHold`) are left to the caller: they cost the most.
 */
function walkPair(
  work: Work,
  snap: Snapshot,
  cardIn: Candidate,
  cardOut: Candidate,
  see: (key: string, gap: number, before: number) => boolean,
): boolean {
  // An in-line curve is read as one line after the pair: its bars may shift while it stays in line.
  const curveMoves = new Map<number, number>();
  const band = (key: string, delta: number): boolean => {
    const before = snap.lines.get(key);
    if (!before?.band) return true;
    if (snap.curveInLine && key.startsWith(CURVE_PREFIX)) {
      const bar = Number(key.slice(CURVE_PREFIX.length));
      curveMoves.set(bar, (curveMoves.get(bar) ?? 0) + delta);
      return true;
    }
    return see(key, cardsOutsideBand(before.band.value + delta, before.band.target), before.gap);
  };
  for (const key of cardIn.keys) if (!cardOut.keys.includes(key) && !band(key, 1)) return false;
  for (const key of cardOut.keys) if (!cardIn.keys.includes(key) && !band(key, -1)) return false;
  if (curveMoves.size > 0) {
    const bars = work.targets.curve.map((target, bar) => ({ value: (work.tally.curve[bar] ?? 0) + (curveMoves.get(bar) ?? 0), target }));
    const off = curveCardsOff(bars);
    if (!see(CURVE, off > CURVE_CARDS_OFF_MAX ? off : 0, 0)) return false;
  }
  const legal = snap.lines.get(LEGAL);
  if (legal && breaksRule(work, cardOut.card.id) && !see(LEGAL, legal.gap - 1, legal.gap)) return false;
  const bracket = snap.lines.get(BRACKET);
  if ((cardIn.bracket || cardOut.bracket) && bracket) {
    const gap = withPair(work, cardIn.card, cardOut.card, () => bracketGap(work.tally, work.targets, work.bracket).gap);
    if (!see(BRACKET, gap, bracket.gap)) return false;
  }
  return true;
}

/** Whether the pair keeps the pool's bracket rules: the power ceiling, the extra-turn limit and no forbidden combo completed. */
function poolRulesHold(work: Work, cardIn: Candidate, cardOut: Candidate): boolean {
  const power = work.pool.power ?? work.bracket.signals.power;
  if (!power && !work.pool.forbidden && !work.pool.extraTurns) return true;
  const before = power ? tallyShare(work.tally, power.rates) : 0;
  const turns = () => work.pool.extraTurns?.filter((id) => inDeck(work.tally, id)).length ?? 0;
  const limit = Math.max(
    turns(),
    work.targets.bracketLimits.maxExtraTurnCards[String(work.bracket.chosen) as '1' | '2' | '3' | '4' | '5'] ?? Infinity,
  );
  return withPair(work, cardIn.card, cardOut.card, () => {
    if (turns() > limit || work.pool.forbidden?.some((ids) => ids.includes(cardIn.card.id) && ids.every((id) => inDeck(work.tally, id))))
      return false;
    return !power || withinPower(before, tallyShare(work.tally, power.rates), powerCeiling(work.bracket.chosen, power.cuts));
  });
}

/**
 * Whether the pair lowers the distance and the line's own gap, and pushes no line that was in its band out of it. The
 * mana base is read only for a pair the counts allow.
 */
function valid(work: Work, snap: Snapshot, line: Line, cardIn: Candidate, cardOut: Candidate): boolean {
  if (cardIn.card.id === cardOut.card.id || work.illegal.has(cardIn.card.id)) return false;
  let counts = snap.total - snap.colourTotal;
  let lineGap = line.gap;
  const counted = walkPair(work, snap, cardIn, cardOut, (key, gap, before) => {
    if (gap > GAP_EPSILON && before <= GAP_EPSILON) return false;
    counts += gap - before;
    if (key === line.key) lineGap = gap;
    return true;
  });
  if (!counted) return false;
  // The colour rows can only add to the distance: a pair the counts already rule out needs no mana base.
  if (counts >= snap.total - GAP_EPSILON) return false;
  const colourLine = line.key.startsWith(SOURCES_PREFIX);
  if (!colourLine && lineGap >= line.gap - GAP_EPSILON) return false;
  if (!poolRulesHold(work, cardIn, cardOut)) return false;
  const colours = withPair(work, cardIn.card, cardOut.card, () => colourLines(work));
  let colourTotal = 0;
  if (colourLine) lineGap = 0;
  for (const l of colours) {
    if (l.gap > GAP_EPSILON && (snap.lines.get(l.key)?.gap ?? 0) <= GAP_EPSILON) return false;
    colourTotal += l.gap;
    if (l.key === line.key) lineGap = l.gap;
  }
  return counts + colourTotal < snap.total - GAP_EPSILON && lineGap < line.gap - GAP_EPSILON;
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
  if (!line.over) return { ins: ins.filter((c) => onLine(c, line.key, work, snap)), outs, outMajor: false };
  const short = brokenLines(snap).filter((l) => !l.over);
  const helps = (c: Candidate) => short.some((l) => onLine(c, l.key, work, snap));
  return {
    ins: [...ins.filter(helps), ...ins.filter((c) => !helps(c))],
    outs: outs.filter((c) => onLine(c, line.key, work, snap)),
    outMajor: true,
  };
}

/** Whether Fix may offer a pair for a line: valid, and not passed on unless `withSkipped`. */
const pairCheck =
  (work: Work, snap: Snapshot, line: Line, withSkipped: boolean) =>
  (cardIn: Candidate, cardOut: Candidate): boolean =>
    (withSkipped || !work.skipped.has(pairKey(cardIn.card.id, cardOut.card.id))) && valid(work, snap, line, cardIn, cardOut);

/** The first valid pair for a line; with `withSkipped`, the pairs the player passed on count too. */
function moveFor(work: Work, snap: Snapshot, line: Line, withSkipped = false): Pair | null {
  const { ins, outs, outMajor } = pairOrder(work, snap, line);
  const check = pairCheck(work, snap, line, withSkipped);
  if (outMajor) {
    for (const cardOut of outs) for (const cardIn of ins) if (check(cardIn, cardOut)) return { in: cardIn, out: cardOut };
    return null;
  }
  for (const cardIn of ins) for (const cardOut of outs) if (check(cardIn, cardOut)) return { in: cardIn, out: cardOut };
  return null;
}

function start(input: FixInput): Work {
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
  return {
    pool: input.pool,
    tally: cloneTally(input.tally),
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
    spendLeft: input.spendLeftUsd,
  };
}

/** The lines outside their bands in the order Fix takes them, `focusLine` first. */
function linesInOrder(snap: Snapshot, focusLine?: string): Line[] {
  const broken = brokenLines(snap);
  return focusLine === undefined ? broken : [...broken.filter((l) => l.line === focusLine), ...broken.filter((l) => l.line !== focusLine)];
}

function nextMove(work: Work, focusLine?: string): { move: FixMove; in: Candidate; out: Candidate } | null {
  const snap = snapshot(work);
  for (const line of linesInOrder(snap, focusLine)) {
    const pair = moveFor(work, snap, line);
    if (pair) return { move: { line: line.line, in: pair.in.fix.card, out: pair.out.fix.card }, ...pair };
  }
  return null;
}

/** The next move: the first line, in order (`focusLine` first), that has a valid pair. Null when no line has one. */
export function nextFixMove(input: FixInput): FixMove | null {
  return nextMove(start(input), input.focusLine)?.move ?? null;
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
  const work = start(input);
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

/** A card to take out for a card going in (`outsForCardIn`). */
export interface OutForCardIn {
  out: CardSummary;
  /**
   * The Deck stats lines the swap moves out of their bands, or further out when already out, in the order Fix takes
   * lines (as `FixMove.line` names them); empty when it keeps every line.
   */
  lines: string[];
}

/** The lines a pair moves out of their bands or further out, in the order Fix takes lines; the same reads as `valid`. */
function linesPushed(work: Work, snap: Snapshot, cardIn: Candidate, cardOut: Candidate): string[] {
  const pushed: Line[] = [];
  const worse = (gap: number, before: number) => gap > before + GAP_EPSILON;
  const legal = snap.lines.get(LEGAL);
  if (legal && work.illegal.has(cardIn.card.id)) pushed.push(legal);
  walkPair(work, snap, cardIn, cardOut, (key, gap, before) => {
    if (worse(gap, before)) pushed.push(snap.lines.get(key) ?? CURVE_AS_ONE);
    return true;
  });
  const bracket = snap.lines.get(BRACKET);
  if (bracket && !pushed.includes(bracket) && !poolRulesHold(work, cardIn, cardOut)) pushed.push(bracket);
  for (const row of withPair(work, cardIn.card, cardOut.card, () => colourLines(work)))
    if (worse(row.gap, snap.lines.get(row.key)?.gap ?? 0)) pushed.push(snap.lines.get(row.key) ?? row);
  pushed.sort((a, b) => a.group - b.group || b.gap - a.gap);
  return [...new Set(pushed.map((l) => l.line))];
}

/**
 * The cards to take out for a card going in that the player chose (a combo's missing piece at 100), weakest first as
 * Fix takes them, at most `MAX_FIX_OUT_OPTIONS`. Never a card added this round, a protected piece, one of `pieceIds`
 * (the combo's own pieces), a commander or the card going in. When any out keeps every line (none moved out of its
 * band, none out of it made worse) the list holds only those; when none does, the outs moving the fewest lines,
 * weakest first among equals. Empty only when no deck card may come out.
 */
export function outsForCardIn(input: FixInput, cardIn: FixCard, pieceIds: readonly CardId[]): OutForCardIn[] {
  // The card going in is read as Fix reads its own in cards: through the pool.
  const work = start({ ...input, pool: { ...input.pool, ins: [cardIn] } });
  const incoming = work.ins[0]!;
  const snap = snapshot(work);
  const keep = new Set<CardId>([...pieceIds, cardIn.card.id]);
  const clean: OutForCardIn[] = [];
  const fallback: OutForCardIn[] = [];
  for (const cardOut of liveOuts(work)) {
    if (keep.has(cardOut.card.id)) continue;
    const lines = linesPushed(work, snap, incoming, cardOut);
    if (lines.length === 0) {
      clean.push({ out: cardOut.fix.card, lines });
      if (clean.length >= MAX_FIX_OUT_OPTIONS) break;
    } else if (clean.length === 0) fallback.push({ out: cardOut.fix.card, lines });
  }
  if (clean.length > 0) return clean;
  // A stable sort keeps Fix's order (weakest first) among outs moving as many lines.
  return fallback.sort((a, b) => a.lines.length - b.lines.length).slice(0, MAX_FIX_OUT_OPTIONS);
}

/**
 * The deck cards Fix may take out at all: in the deck, not added this round, not protected, never a commander. What
 * `outsForCardIn` picks from (less the combo's own pieces and the card going in), so a screen can tell before asking
 * for the list whether any card can come out.
 */
export function cardsFixMayTakeOut(input: FixInput): CardId[] {
  return liveOuts(start(input)).map((c) => c.card.id);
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

/** Every move, each found on the deck as the moves before it leave it: what "Fix the rest for me" previews. */
export function planFixes(input: FixInput): FixMove[] {
  const work = start(input);
  const moves: FixMove[] = [];
  while (moves.length < MAX_FIX_MOVES) {
    const next = nextMove(work);
    if (!next) break;
    applyCard(work.tally, next.in.card, 1);
    applyCard(work.tally, work.tally.main.get(next.out.card.id)?.card ?? next.out.card, -1);
    // Copies of a basic land are all alike: one coming in doesn't pin the rest, and one going out may come back.
    if (!isBasicLand(next.in.card)) work.added.add(next.in.card.id);
    if (!isBasicLand(next.out.card)) work.removed.add(next.out.card.id);
    if (work.spendLeft !== undefined) work.spendLeft = roundCents(work.spendLeft - costOf(next.in));
    moves.push(next.move);
  }
  return moves;
}

/**
 * The counted lines outside their bands, in the order Fix takes them, each with whether a move is left for it and, when
 * none is, why: every pair left was skipped, no card to bring in, or no card that is safe to take out.
 */
export function fixLines(input: FixInput): FixLine[] {
  const work = start(input);
  const snap = snapshot(work);
  const out = new Map<string, FixLine>();
  for (const line of brokenLines(snap)) {
    let blocked: FixBlock | null = null;
    if (!moveFor(work, snap, line)) {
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

/** A user may deselect an earlier corrective move before applying a plan. */
export function fixSelectionAllowed(input: FixInput, moves: readonly FixMove[]): boolean {
  const work = start(input);
  for (const move of moves) {
    const incoming = work.ins.find((c) => c.card.id === move.in.id);
    const outgoing = work.outs.find((c) => c.card.id === move.out.id);
    if (!incoming || !outgoing) return false;
    const snap = snapshot(work);
    const line = linesInOrder(snap).find((l) => l.line === move.line && valid(work, snap, l, incoming, outgoing));
    if (!line) return false;
    applyCard(work.tally, incoming.card, 1);
    applyCard(work.tally, outgoing.card, -1);
  }
  return true;
}
