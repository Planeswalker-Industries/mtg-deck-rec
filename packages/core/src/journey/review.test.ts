import { describe, expect, it } from 'vitest';
import type { Bracket, CardId, DeckInput, DeckIssue } from '../contract';
import { CURVE_CARDS_OFF_MAX, withinTolerance, type DeckStatsReport, type StatLine } from './deck-tally';
import { deckLegalityProblems, issueGroups, reviewIssues, reviewVerdict } from './review';

/** A stat line graded as `gradeDeck` would, unless `over` says otherwise. */
const line = (key: string, value: number, target: number, over: Partial<StatLine> = {}): StatLine => {
  const ok = over.ok ?? (over.group === 'colours' ? value >= target : withinTolerance(value, target));
  return { key, group: 'roles', label: key, value, target, ok, state: ok ? 'ok' : 'off', start: value, ...over };
};
const ignored = (key: string, value: number, target: number) => line(key, value, target, { state: 'ignored' });

interface Grade {
  stats?: StatLine[];
  cardsOff?: number;
  curveIgnored?: boolean;
  bracket?: 'under' | 'ok' | 'over';
  estimate?: Bracket;
}
/** A report scored as `gradeDeck` scores it: the lines not ignored, and the bracket. */
const report = ({ stats = [], cardsOff = 0, curveIgnored = false, bracket = 'ok', estimate = 3 }: Grade = {}): DeckStatsReport => {
  const curveOk = cardsOff <= CURVE_CARDS_OFF_MAX;
  const curveState = curveIgnored ? 'ignored' : curveOk ? 'ok' : 'off';
  const counted = [...stats.map((s) => s.state), curveState].filter((state) => state !== 'ignored');
  return {
    label: 'Typical decks',
    tournamentTargets: false,
    stats,
    curve: { ok: curveOk, state: curveState, bars: [], cardsOff },
    bracket: { state: bracket, ok: bracket !== 'over', under: bracket === 'under', estimate, chosen: 3, combos: [], limits: [] },
    okCount: counted.filter((state) => state === 'ok').length + (bracket === 'ok' ? 1 : 0),
    total: counted.length + 1,
    level: 'ok',
    mana: { hardToCast: [], byTurn: [], deck: { main: [], commanders: [], deckColours: '' } },
  };
};

describe('reviewVerdict', () => {
  const fine = [line('lands', 36, 36), line('ramp', 10, 10)];

  it('is balanced when every counted check passes', () => {
    expect(reviewVerdict(report({ stats: fine }), 0)).toEqual({ kind: 'balanced', areas: 0, passed: 4, counted: 4, ignored: 0 });
  });

  it('counts the areas that are off', () => {
    const graded = report({ stats: [line('lands', 36, 36), line('ramp', 2, 10)], cardsOff: 20 });
    expect(reviewVerdict(graded, 0)).toMatchObject({ kind: 'areas', areas: 2, passed: 2, counted: 4 });
  });

  it('keeps ignored lines out of passed and counted', () => {
    // One ignored line would pass and one would not: neither counts.
    const graded = report({ stats: [ignored('lands', 36, 36), ignored('ramp', 2, 10), line('draw', 10, 10)], curveIgnored: true });
    expect(reviewVerdict(graded, 0)).toEqual({ kind: 'balanced', areas: 0, passed: 2, counted: 2, ignored: 3 });
  });

  it('is not assessed with every line ignored, or no targets', () => {
    const graded = report({ stats: [ignored('lands', 36, 36), ignored('ramp', 2, 10)], curveIgnored: true });
    expect(reviewVerdict(graded, 0)).toMatchObject({ kind: 'unassessed', ignored: 3 });
    expect(reviewVerdict(null, 0)).toEqual({ kind: 'unassessed', areas: 0, passed: 0, counted: 0, ignored: 0 });
  });

  it('still reports a bracket the deck is under with every line ignored', () => {
    const graded = report({ stats: [ignored('lands', 36, 36)], curveIgnored: true, bracket: 'under' });
    expect(reviewVerdict(graded, 0)).toMatchObject({ kind: 'areas', areas: 1 });
  });

  it('never calls a deck short of its size balanced', () => {
    expect(reviewVerdict(report({ stats: fine }), 0, 1)).toMatchObject({ kind: 'illegal', areas: 0, passed: 4, counted: 4 });
    expect(reviewVerdict(report({ stats: fine, bracket: 'over' }), 0, 3).kind).toBe('illegal');
    expect(reviewVerdict(null, 0, 3).kind).toBe('illegal');
    expect(reviewVerdict(report({ stats: fine }), 0, 0).kind).toBe('balanced');
  });

  it('puts illegal cards before the bracket, and the bracket before the rest', () => {
    const over = report({ stats: [line('ramp', 2, 10)], bracket: 'over' });
    expect(reviewVerdict(over, 1).kind).toBe('illegal');
    expect(reviewVerdict(over, 0)).toMatchObject({ kind: 'over-bracket', areas: 2 });
    expect(reviewVerdict(report({ stats: fine }), 1).kind).toBe('illegal');
    expect(reviewVerdict(null, 1).kind).toBe('illegal');
    expect(reviewVerdict(report({ stats: fine, bracket: 'over' }), 0).kind).toBe('over-bracket');
    const nothingCounted = report({ stats: [ignored('lands', 36, 36)], curveIgnored: true, bracket: 'over' });
    expect(reviewVerdict(nothingCounted, 0).kind).toBe('over-bracket');
  });
});

describe('reviewIssues', () => {
  const stats = [
    line('draw', 14, 10),
    line('lands', 28, 36),
    line('ramp', 2, 10),
    line('removal', 10, 10),
    line('sources:B', 12, 30, { group: 'colours' }),
    ignored('protection', 0, 8),
  ];
  const offCurve = CURVE_CARDS_OFF_MAX + 2;

  it('lists legality, bracket, shortfalls by share, then the curve and what is above', () => {
    const issues = reviewIssues(report({ stats, cardsOff: offCurve, bracket: 'over', estimate: 4 }), 2);
    // Ramp lacks 0.8 of its target, black sources 0.6, lands 0.22.
    expect(issues.map((i) => [i.kind, i.key, i.optional])).toEqual([
      ['illegal', 'illegal', false],
      ['over-bracket', 'bracket', false],
      ['below', 'ramp', false],
      ['below', 'sources:B', false],
      ['below', 'lands', false],
      ['curve', 'curve', true],
      ['above', 'draw', true],
    ]);
  });

  it('puts under the bracket after the curve and before what is above', () => {
    const issues = reviewIssues(report({ stats, cardsOff: offCurve, bracket: 'under', estimate: 2 }), 0);
    expect(issues.map((i) => i.kind)).toEqual(['below', 'below', 'below', 'curve', 'under-bracket', 'above']);
    expect(issues[4]).toEqual({
      kind: 'under-bracket',
      group: 'optional',
      key: 'bracket',
      label: 'Bracket',
      value: 2,
      target: 3,
      optional: true,
    });
  });

  it('gives each line its count, target and pass range', () => {
    const [ramp, black] = reviewIssues(report({ stats: [line('ramp', 2, 10), line('sources:B', 29, 30, { group: 'colours' })] }), 0);
    expect(ramp).toEqual({
      kind: 'below',
      group: 'essentials',
      key: 'ramp',
      label: 'ramp',
      value: 2,
      target: 10,
      range: { low: 8, high: 12 },
      optional: false,
    });
    expect(black).toMatchObject({ kind: 'below', range: { low: 30, high: null } });
  });

  it('leaves out ignored lines, an ignored curve included', () => {
    const graded = report({ stats: [ignored('ramp', 2, 10), ignored('draw', 20, 10)], cardsOff: offCurve, curveIgnored: true });
    expect(reviewIssues(graded, 0)).toEqual([]);
  });

  it('lists a short deck first', () => {
    expect(reviewIssues(null, 0, 1)).toEqual([
      { kind: 'short', group: 'rules', key: 'short', label: '1 card short of 100', value: 1, target: 100, optional: false },
    ]);
    const issues = reviewIssues(report({ stats, bracket: 'over', estimate: 4 }), 2, 3);
    expect(issues.slice(0, 3).map((i) => i.kind)).toEqual(['short', 'illegal', 'over-bracket']);
    expect(issues[0]?.label).toBe('3 cards short of 100');
  });

  it('has only the legality issue without targets', () => {
    expect(reviewIssues(null, 0)).toEqual([]);
    expect(reviewIssues(null, 1)).toEqual([
      { kind: 'illegal', group: 'rules', key: 'illegal', label: 'Cards not legal here', value: 1, optional: false },
    ]);
  });
});

describe('issueGroups', () => {
  const grouped = (...args: Parameters<typeof reviewIssues>) =>
    issueGroups(reviewIssues(...args)).map((part) => [part.group, part.issues.map((i) => i.key)]);
  const offCurve = CURVE_CARDS_OFF_MAX + 2;
  const short = [
    line('creature', 2, 30, { group: 'types' }),
    line('lands', 28, 36, { group: 'mana' }),
    line('basicLands', 5, 20, { group: 'mana' }),
    line('ramp', 2, 10),
    line('sources:B', 12, 30, { group: 'colours' }),
  ];
  const above = [line('draw', 20, 10), line('instant', 20, 10, { group: 'types' })];

  it('splits legality and bracket, then mana, roles and curve, then card types and what is above', () => {
    expect(grouped(report({ stats: [...short, ...above], cardsOff: offCurve, bracket: 'over' }), 1, 1, ['One companion.'])).toEqual([
      ['rules', ['short', 'illegal', 'legality-0', 'bracket']],
      // By shortfall share, as the flat list has them.
      ['essentials', ['ramp', 'basicLands', 'sources:B', 'lands', 'curve']],
      ['optional', ['creature', 'draw', 'instant']],
    ]);
  });

  it('counts being under the bracket as optional', () => {
    expect(grouped(report({ bracket: 'under' }), 0)).toEqual([['optional', ['bracket']]]);
  });

  it('leaves out a part with nothing in it', () => {
    expect(grouped(report({ stats: [line('ramp', 2, 10)] }), 0)).toEqual([['essentials', ['ramp']]]);
    expect(grouped(report({ stats: above }), 1)).toEqual([
      ['rules', ['illegal']],
      ['optional', ['draw', 'instant']],
    ]);
    expect(grouped(report(), 0)).toEqual([]);
  });
});

describe('rules the whole deck breaks', () => {
  const message = 'A deck can have only one companion.';
  const tooMany: DeckIssue = { code: 'INVALID_COMPANION', message };
  const deck = (...copies: number[]): DeckInput => ({
    commanders: [1 as CardId],
    cards: copies.map((quantity, i) => ({ cardId: (10 + i) as CardId, quantity, section: 'companion' })),
  });
  const passing = report({ stats: [line('lands', 36, 36)] });

  it('never calls a deck with two companions balanced, and lists why', () => {
    const problems = deckLegalityProblems([tooMany], deck(1, 1));
    expect(problems).toEqual([message]);
    expect(reviewVerdict(passing, 0)).toMatchObject({ kind: 'balanced' });
    expect(reviewVerdict(passing, 0, 0, problems)).toMatchObject({ kind: 'illegal', passed: 3, counted: 3 });
    expect(reviewVerdict(null, 0, 0, problems).kind).toBe('illegal');
    expect(reviewIssues(passing, 0, 0, problems)).toEqual([
      { kind: 'legality', group: 'rules', key: 'legality-0', label: message, optional: false },
    ]);
  });

  it('lists it after the cards that are not legal and before the bracket', () => {
    const issues = reviewIssues(report({ bracket: 'over' }), 1, 1, [message]);
    expect(issues.map((i) => i.kind)).toEqual(['short', 'illegal', 'legality', 'over-bracket']);
  });

  it('asks the deck as it stands, and two copies of one companion count', () => {
    expect(deckLegalityProblems([tooMany], deck(2))).toEqual([message]);
    expect(deckLegalityProblems([tooMany], deck(1))).toEqual([]);
    expect(deckLegalityProblems([tooMany], deck())).toEqual([]);
    expect(deckLegalityProblems([tooMany], null)).toEqual([]);
  });

  it('leaves what is told elsewhere to its own place', () => {
    const others: DeckIssue[] = [
      { code: 'INVALID_COMPANION', message: "Sol Ring isn't a companion.", cardId: 10 as CardId },
      { code: 'WRONG_DECK_SIZE', message: 'Deck has 101 cards; Commander decks have 100.' },
      { code: 'OVER_BRACKET_GC_LIMIT', message: '4 Game Changers is over the limit for bracket 3.' },
      { code: 'MISSING_COMMANDER', message: 'Pick a commander.' },
      { code: 'INVALID_PARTNER_PAIR', message: "These two can't be commanders together." },
    ];
    expect(deckLegalityProblems(others, deck(1, 1))).toEqual([]);
  });
});
