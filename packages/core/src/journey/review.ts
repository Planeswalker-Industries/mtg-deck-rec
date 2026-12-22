import type { DeckInput, DeckIssue } from '../contract';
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
 * The rules the whole deck breaks with no one card to blame, in the validator's words: more than one companion. The other
 * deck-wide issues are told elsewhere (the deck's size by the live count, Game Changers by the bracket, the commanders
 * by the commander pick). `deck` is the round's deck as it stands, which may no longer break what the analysed one did.
 */
export function deckLegalityProblems(
  issues: readonly Pick<DeckIssue, 'code' | 'cardId' | 'message'>[],
  deck: Pick<DeckInput, 'cards'> | null,
): string[] {
  const companions = deck?.cards.filter((c) => c.section === 'companion').reduce((n, c) => n + c.quantity, 0) ?? 0;
  if (companions <= 1) return [];
  return issues.filter((i) => i.code === 'INVALID_COMPANION' && i.cardId === undefined).map((i) => i.message);
}

/**
 * `illegalCards` is how many of the deck's cards aren't legal in it, `missingCards` how many it is short of its size and
 * `problems` what the deck as a whole breaks (`deckLegalityProblems`): a deck that isn't full can't be played, so any of
 * them is a legality issue. A null report is a deck with no targets. With every line ignored only the bracket is left,
 * which says nothing about the deck's balance: not assessed, unless it is off.
 */
export function reviewVerdict(
  report: DeckStatsReport | null,
  illegalCards: number,
  missingCards = 0,
  problems: readonly string[] = [],
): ReviewVerdict {
  const states = report ? [...report.stats.map((s) => s.state), report.curve.state] : [];
  const ignored = states.filter((state) => state === 'ignored').length;
  const passed = report?.okCount ?? 0;
  const counted = report?.total ?? 0;
  const areas = counted - passed;
  const kind = (): VerdictKind => {
    if (illegalCards > 0 || missingCards > 0 || problems.length > 0) return 'illegal';
    if (report?.bracket.state === 'over') return 'over-bracket';
    if (areas > 0) return 'areas';
    return ignored === states.length ? 'unassessed' : 'balanced';
  };
  return { kind: kind(), areas, passed, counted, ignored };
}

export type IssueKind = 'short' | 'illegal' | 'legality' | 'over-bracket' | 'below' | 'curve' | 'under-bracket' | 'above';

/**
 * The part of "To review" an issue is listed in, in this order: what legality and the bracket limit ask for; the mana,
 * the roles and the curve the deck is short on; then card types and differences the player can take or leave.
 */
export const ISSUE_GROUPS = ['rules', 'essentials', 'optional'] as const;
export type IssueGroup = (typeof ISSUE_GROUPS)[number];

export interface ReviewIssue {
  kind: IssueKind;
  group: IssueGroup;
  /** A stat line's key, `CURVE_LINE`, `BRACKET_LINE`, `SHORT_ISSUE`, `ILLEGAL_ISSUE` or one from `LEGALITY_ISSUE`. */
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
/** What starts the key of a rule the whole deck breaks; its label is the validator's message. */
export const LEGALITY_ISSUE = 'legality';
const shortLabel = (missing: number) => `${missing} ${missing === 1 ? 'card' : 'cards'} short of ${COMMANDER_DECK_SIZE}`;

/** How much of its target a short line lacks, so 1 of 4 ranks above 30 of 36. */
const shortfallShare = (line: StatLine) => (line.target - line.value) / line.target;

/** A colour row is a minimum, so it is never above. */
const isAbove = (line: StatLine) => line.group !== 'colours' && line.value > line.target;

const lineIssue = (kind: 'below' | 'above', line: StatLine): ReviewIssue => ({
  kind,
  group: kind === 'above' || line.group === 'types' ? 'optional' : 'essentials',
  key: line.key,
  label: line.label,
  value: line.value,
  target: line.target,
  range: ringRange(line.target, line.group === 'colours'),
  optional: kind === 'above',
});

/**
 * What Review lists, in order: cards the deck is short, illegal cards, rules the whole deck breaks, over the bracket,
 * lines below their range (largest shortfall share first), the curve, under the bracket, lines above their range. Ignored
 * lines are left out. Casting cautions are listed apart.
 */
export function reviewIssues(
  report: DeckStatsReport | null,
  illegalCards: number,
  missingCards = 0,
  problems: readonly string[] = [],
): ReviewIssue[] {
  const issues: ReviewIssue[] = [];
  if (missingCards > 0) {
    const [key, label] = [SHORT_ISSUE, shortLabel(missingCards)];
    issues.push({ kind: 'short', group: 'rules', key, label, value: missingCards, target: COMMANDER_DECK_SIZE, optional: false });
  }
  if (illegalCards > 0) {
    const [key, label] = [ILLEGAL_ISSUE, ILLEGAL_LABEL];
    issues.push({ kind: 'illegal', group: 'rules', key, label, value: illegalCards, optional: false });
  }
  issues.push(
    ...problems.map((label, i): ReviewIssue => ({
      kind: 'legality',
      group: 'rules',
      key: `${LEGALITY_ISSUE}-${i}`,
      label,
      optional: false,
    })),
  );
  if (!report) return issues;
  const { bracket, curve } = report;
  const bracketIssue = (kind: 'over-bracket' | 'under-bracket'): ReviewIssue => ({
    kind,
    group: kind === 'over-bracket' ? 'rules' : 'optional',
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
      group: 'essentials',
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

/** `reviewIssues` by part, each in the order given; a part with nothing in it is left out. */
export function issueGroups(issues: readonly ReviewIssue[]): { group: IssueGroup; issues: ReviewIssue[] }[] {
  return ISSUE_GROUPS.map((group) => ({ group, issues: issues.filter((issue) => issue.group === group) })).filter(
    (part) => part.issues.length > 0,
  );
}
