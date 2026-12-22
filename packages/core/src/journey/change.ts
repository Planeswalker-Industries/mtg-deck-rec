import {
  towardTarget,
  BRACKET_LINE,
  CURVE_CARDS_OFF_MAX,
  CURVE_LINE,
  type DeckStatsReport,
  type StatGroup,
  type StatLine,
} from './deck-tally';
import { ringRange } from './stat-ring';

/**
 * What a stat's change means, which picks its colour and words. neutral: nothing to say (inside the range, or ignored).
 * closer and further: off before and after (a deck that drops under the bracket asked is `further` too). restored: back in
 * line. below and above: out of the range on that side. violation: the deck no longer fits its bracket.
 */
export type ChangeMeaning = 'neutral' | 'closer' | 'restored' | 'below' | 'above' | 'further' | 'violation';

export interface StatChange {
  /** A stat line's key, `CURVE_LINE` or `BRACKET_LINE`. */
  key: string;
  group: StatGroup | 'curve' | 'bracket';
  label: string;
  /** A line's count; the curve's cards out of place; the bracket's estimate. */
  from: number;
  to: number;
  /** Set when the line's requirement moves too (colour rows). */
  target?: { from: number; to: number };
  /** The range the line is in line at afterwards; null for the bracket, which has limits instead. */
  range: { low: number; high: number | null } | null;
  meaning: ChangeMeaning;
}

/** The curve and the bracket have no stat line to take a label from. */
export const CURVE_LABEL = 'Mana curve';
export const BRACKET_LABEL = 'Bracket';

/** The curve's cards out of place in whole cards, rounded up as Deck stats shows them. */
export const shownCardsOff = (curve: DeckStatsReport['curve']): number => Math.ceil(curve.cardsOff);

function lineMeaning(before: StatLine, after: StatLine): ChangeMeaning {
  if (before.state === 'ignored' || after.state === 'ignored') return 'neutral';
  if (after.ok) return before.ok ? 'neutral' : 'restored';
  const minimum = after.group === 'colours';
  const side: ChangeMeaning = !minimum && after.value > after.target ? 'above' : 'below';
  if (before.ok) return side;
  // Off on one side and now off on the other reads as that side, however near it is.
  if (!minimum && before.value > before.target !== after.value > after.target) return side;
  if (towardTarget(before.value, before.target, after.value - before.value, minimum, after.target)) return 'closer';
  // Further off if going back would bring it closer.
  return towardTarget(after.value, after.target, before.value - after.value, minimum, before.target) ? 'further' : 'neutral';
}

/** One line before and after, judged; null when nothing about it moves. The chips by a card read it too (`lineMoves`). */
export function lineChange(before: StatLine, after: StatLine): StatChange | null {
  if (before.value === after.value && before.target === after.target && before.ok === after.ok) return null;
  return {
    key: after.key,
    group: after.group,
    label: after.label,
    from: before.value,
    to: after.value,
    ...(before.target === after.target ? {} : { target: { from: before.target, to: after.target } }),
    range: ringRange(after.target, after.group === 'colours'),
    meaning: lineMeaning(before, after),
  };
}

/**
 * A colour row is only there while some card needs the colour. Where it is missing it asks for nothing, so a swap that
 * brings in a short row, or takes one away, is still listed.
 */
const unasked = (line: StatLine): StatLine => ({ ...line, target: 0, ok: true, state: line.state === 'ignored' ? 'ignored' : 'ok' });

function curveChange(before: DeckStatsReport['curve'], after: DeckStatsReport['curve']): StatChange | null {
  const [from, to] = [shownCardsOff(before), shownCardsOff(after)];
  if (from === to && before.ok === after.ok) return null;
  const meaning = (): ChangeMeaning => {
    if (before.state === 'ignored' || after.state === 'ignored') return 'neutral';
    if (after.ok) return before.ok ? 'neutral' : 'restored';
    // More cards out of place than the line forgives: over its limit.
    if (before.ok) return 'above';
    return to < from ? 'closer' : 'further';
  };
  return {
    key: CURVE_LINE,
    group: 'curve',
    label: CURVE_LABEL,
    from,
    to,
    range: { low: 0, high: CURVE_CARDS_OFF_MAX },
    meaning: meaning(),
  };
}

function bracketChange(before: DeckStatsReport['bracket'], after: DeckStatsReport['bracket']): StatChange | null {
  if (before.estimate === after.estimate && before.state === after.state) return null;
  const meaning = (): ChangeMeaning => {
    if (after.state === 'over') {
      if (before.state !== 'over') return 'violation';
      return after.estimate < before.estimate ? 'closer' : 'further';
    }
    if (before.state === 'over') return 'restored';
    if (after.state === 'ok') return before.state === 'ok' ? 'neutral' : 'restored';
    // Under the bracket asked is worth a look, not a fault: a step away, never a shortfall.
    if (before.state === 'ok') return 'further';
    return after.estimate > before.estimate ? 'closer' : 'further';
  };
  return {
    key: BRACKET_LINE,
    group: 'bracket',
    label: BRACKET_LABEL,
    from: before.estimate,
    to: after.estimate,
    range: null,
    meaning: meaning(),
  };
}

/**
 * The lines that move between two grades of a deck, in the report's order, then the curve and the bracket. Whether a
 * line is in line comes from its own `ok`, so a colour row is judged on its exact sources, not the floored count shown.
 * `start` is never read: a preview's report (`reportWithMoves`) has none worth reading.
 */
export function statChanges(before: DeckStatsReport, after: DeckStatsReport): StatChange[] {
  const was = new Map(before.stats.map((s) => [s.key, s]));
  const kept = new Set(after.stats.map((s) => s.key));
  return [
    ...after.stats.map((s) => lineChange(was.get(s.key) ?? unasked(s), s)),
    ...before.stats.filter((s) => !kept.has(s.key)).map((s) => lineChange(s, unasked(s))),
    curveChange(before.curve, after.curve),
    bracketChange(before.bracket, after.bracket),
  ].filter((change) => change !== null);
}
