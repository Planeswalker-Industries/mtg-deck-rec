import { COMMANDER_DECK_SIZE } from '../formats/commander/validate';
import { BRACKET_LABEL, CURVE_LABEL, shownCardsOff } from './change';
import { BRACKET_LINE, CURVE_CARDS_OFF_MAX, CURVE_LINE, type DeckStatsReport, type StatLine } from './deck-tally';
import { ringRange } from './stat-ring';

/** Review's headline, the first that applies in this order. */
export type VerdictKind = 'illegal' | 'over-bracket' | 'areas' | 'unassessed' | 'balanced';

export interface ReviewVerdict {
  kind: VerdictKind;
  /** Checks that are off: `counted - passed`. */
  areas: number;
  passed: number;
  /** The checks the score counts: every line not ignored, and the bracket. The same numbers as Deck stats' score. */
  counted: number;
  /** Lines the player chose to ignore: in neither `passed` nor `counted`. */
  ignored: number;
}

/**
 * `illegalCards` is how many of the deck's cards aren't legal in it, `missingCards` how many it is short of its size:
 * a deck that isn't full can't be played, so either is a legality issue. A null report is a deck with no targets. With
 * every line ignored only the bracket is left, which says nothing about the deck's balance: not assessed, unless it is
 * off.
 */
export function reviewVerdict(report: DeckStatsReport | null, illegalCards: number, missingCards = 0): ReviewVerdict {
  const states = report ? [...report.stats.map((s) => s.state), report.curve.state] : [];
  const ignored = states.filter((state) => state === 'ignored').length;
  const passed = report?.okCount ?? 0;
  const counted = report?.total ?? 0;
  const areas = counted - passed;
  const kind = (): VerdictKind => {
    if (illegalCards > 0 || missingCards > 0) return 'illegal';
    if (report?.bracket.state === 'over') return 'over-bracket';
    if (areas > 0) return 'areas';
    return ignored === states.length ? 'unassessed' : 'balanced';
  };
  return { kind: kind(), areas, passed, counted, ignored };
}

export type IssueKind = 'short' | 'illegal' | 'over-bracket' | 'below' | 'curve' | 'under-bracket' | 'above';

export interface ReviewIssue {
  kind: IssueKind;
  /** A stat line's key, `CURVE_LINE`, `BRACKET_LINE`, `SHORT_ISSUE` or `ILLEGAL_ISSUE`. */
  key: string;
  label: string;
  /** A line's count; the curve's cards out of place; the bracket's estimate; the number of illegal or missing cards. */
  value?: number;
  /** A line's target, the bracket asked, or the size a short deck should be. */
  target?: number;
  range?: { low: number; high: number | null };
  /** Above range, curve and under bracket: worth a look, not required. */
  optional: boolean;
}

/** The short deck's key: like the legality issue's, it belongs to no stat line. */
export const SHORT_ISSUE = 'short';
/** The legality issue's key: it belongs to no stat line. */
export const ILLEGAL_ISSUE = 'illegal';
const ILLEGAL_LABEL = 'Cards not legal here';
const shortLabel = (missing: number) => `${missing} ${missing === 1 ? 'card' : 'cards'} short of ${COMMANDER_DECK_SIZE}`;

/** How much of its target a short line lacks, so 1 of 4 ranks above 30 of 36. */
const shortfallShare = (line: StatLine) => (line.target - line.value) / line.target;

/** A colour row is a minimum, so it is never above. */
const isAbove = (line: StatLine) => line.group !== 'colours' && line.value > line.target;

const lineIssue = (kind: 'below' | 'above', line: StatLine): ReviewIssue => ({
  kind,
  key: line.key,
  label: line.label,
  value: line.value,
  target: line.target,
  range: ringRange(line.target, line.group === 'colours'),
  optional: kind === 'above',
});

/**
 * What Review lists, in order: cards the deck is short, illegal cards, over the bracket, lines below their range (largest shortfall share first),
 * the curve, under the bracket, lines above their range. Ignored lines are left out. Casting cautions are listed apart.
 */
export function reviewIssues(report: DeckStatsReport | null, illegalCards: number, missingCards = 0): ReviewIssue[] {
  const issues: ReviewIssue[] = [];
  if (missingCards > 0) {
    const [key, label] = [SHORT_ISSUE, shortLabel(missingCards)];
    issues.push({ kind: 'short', key, label, value: missingCards, target: COMMANDER_DECK_SIZE, optional: false });
  }
  if (illegalCards > 0) {
    issues.push({ kind: 'illegal', key: ILLEGAL_ISSUE, label: ILLEGAL_LABEL, value: illegalCards, optional: false });
  }
  if (!report) return issues;
  const { bracket, curve } = report;
  const bracketIssue = (kind: 'over-bracket' | 'under-bracket'): ReviewIssue => ({
    kind,
    key: BRACKET_LINE,
    label: BRACKET_LABEL,
    value: bracket.estimate,
    target: bracket.chosen,
    optional: kind === 'under-bracket',
  });
  const off = report.stats.filter((s) => s.state === 'off');
  if (bracket.state === 'over') issues.push(bracketIssue('over-bracket'));
  issues.push(
    ...off
      .filter((s) => !isAbove(s))
      .sort((a, b) => shortfallShare(b) - shortfallShare(a))
      .map((s) => lineIssue('below', s)),
  );
  if (curve.state === 'off') {
    issues.push({
      kind: 'curve',
      key: CURVE_LINE,
      label: CURVE_LABEL,
      value: shownCardsOff(curve),
      range: { low: 0, high: CURVE_CARDS_OFF_MAX },
      optional: true,
    });
  }
  if (bracket.state === 'under') issues.push(bracketIssue('under-bracket'));
  issues.push(...off.filter(isAbove).map((s) => lineIssue('above', s)));
  return issues;
}
