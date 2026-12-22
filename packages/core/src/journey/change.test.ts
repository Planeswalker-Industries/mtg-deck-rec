import { describe, expect, it } from 'vitest';
import type { Bracket, CardId, StatTargets } from '../contract';
import { statChanges, type ChangeMeaning } from './change';
import {
  buildTally,
  CURVE_CARDS_OFF_MAX,
  CURVE_LINE,
  gradeDeck,
  reportWithMoves,
  withinTolerance,
  type DeckStatsReport,
  type StatLine,
  type TallyCard,
} from './deck-tally';

/** A stat line graded as `gradeDeck` would, unless `over` says otherwise. */
const line = (key: string, value: number, target: number, over: Partial<StatLine> = {}): StatLine => {
  const ok = over.ok ?? (over.group === 'colours' ? value >= target : withinTolerance(value, target));
  return { key, group: 'roles', label: key, value, target, ok, state: ok ? 'ok' : 'off', start: value, ...over };
};
const sources = (value: number, target: number, over: Partial<StatLine> = {}) =>
  line('sources:B', value, target, { group: 'colours', ...over });

interface Grade {
  stats?: StatLine[];
  cardsOff?: number;
  curveIgnored?: boolean;
  estimate?: Bracket;
  bracket?: 'under' | 'ok' | 'over';
}
/** A report with only what `statChanges` reads set with care. */
const report = ({ stats = [], cardsOff = 0, curveIgnored = false, estimate = 3, bracket = 'ok' }: Grade = {}): DeckStatsReport => {
  const curveOk = cardsOff <= CURVE_CARDS_OFF_MAX;
  return {
    label: 'Typical decks',
    tournamentTargets: false,
    stats,
    curve: { ok: curveOk, state: curveIgnored ? 'ignored' : curveOk ? 'ok' : 'off', bars: [], cardsOff },
    bracket: { state: bracket, ok: bracket !== 'over', under: bracket === 'under', estimate, chosen: 3, combos: [], limits: [] },
    okCount: 0,
    total: 0,
    level: 'ok',
    mana: { hardToCast: [], byTurn: [], deck: { main: [], commanders: [], deckColours: '' } },
  };
};
const meaningOf = (before: StatLine, after: StatLine): ChangeMeaning | undefined =>
  statChanges(report({ stats: [before] }), report({ stats: [after] }))[0]?.meaning;

describe('statChanges', () => {
  it('lists only what moves', () => {
    const before = report({ stats: [line('ramp', 10, 10), line('draw', 10, 10)] });
    const after = report({ stats: [line('ramp', 11, 10), line('draw', 10, 10)] });
    expect(statChanges(before, after)).toEqual([
      { key: 'ramp', group: 'roles', label: 'ramp', from: 10, to: 11, range: { low: 8, high: 12 }, meaning: 'neutral' },
    ]);
    expect(statChanges(before, before)).toEqual([]);
  });

  // Target 10: in line from 8 to 12.
  it.each<[string, number, number, ChangeMeaning]>([
    ['moving inside the range', 9, 12, 'neutral'],
    ['falling out below', 8, 7, 'below'],
    ['rising out above', 12, 13, 'above'],
    ['nearer while still short', 5, 6, 'closer'],
    ['nearer while still over', 15, 14, 'closer'],
    ['back in from below', 7, 8, 'restored'],
    ['back in from above', 13, 12, 'restored'],
    ['further short', 6, 5, 'further'],
    ['further over', 13, 14, 'further'],
    ['jumping from short to over', 7, 14, 'above'],
  ])('reads %s', (_, from, to, meaning) => {
    expect(meaningOf(line('ramp', from, 10), line('ramp', to, 10))).toBe(meaning);
  });

  it('says nothing about an ignored line', () => {
    const ignored = (value: number) => line('ramp', value, 10, { state: 'ignored' });
    expect(meaningOf(ignored(8), ignored(7))).toBe('neutral');
    expect(meaningOf(ignored(5), ignored(6))).toBe('neutral');
  });

  it('takes a colour row’s verdict from the line, not the floored count', () => {
    // 29 shown for both, but only the second has the 29.5 sources its capped target asks for.
    const before = sources(29, 29.5, { ok: false });
    const after = sources(29, 29.5, { ok: true });
    expect(meaningOf(before, after)).toBe('restored');
    expect(meaningOf(after, before)).toBe('below');
  });

  it('reads a colour row as a minimum: more is never above', () => {
    expect(meaningOf(sources(30, 30), sources(45, 30))).toBe('neutral');
    expect(meaningOf(sources(20, 30), sources(21, 30))).toBe('closer');
    expect(meaningOf(sources(21, 30), sources(20, 30))).toBe('further');
    expect(meaningOf(sources(30, 30), sources(29, 30))).toBe('below');
  });

  it('gives a colour row’s requirement when it moves, with no top to the range', () => {
    const [change] = statChanges(report({ stats: [sources(30, 30)] }), report({ stats: [sources(30, 33)] }));
    expect(change).toMatchObject({ from: 30, to: 30, target: { from: 30, to: 33 }, range: { low: 33, high: null }, meaning: 'below' });
    // Off both times and the gap the same: one more source, one more needed.
    expect(meaningOf(sources(20, 30), sources(21, 31))).toBe('neutral');
  });

  it('lists a colour row a swap brings in or takes away', () => {
    const none = report();
    const short = report({ stats: [sources(3, 14)] });
    expect(statChanges(none, short)).toMatchObject([{ key: 'sources:B', target: { from: 0, to: 14 }, meaning: 'below' }]);
    expect(statChanges(short, none)).toMatchObject([{ key: 'sources:B', target: { from: 14, to: 0 }, meaning: 'restored' }]);
  });

  it.each<[string, number, number, ChangeMeaning]>([
    ['inside its limit', 2, 5, 'neutral'],
    ['past its limit', 9, 10, 'above'],
    ['back inside it', 10, 9, 'restored'],
    ['nearer while still off', 14, 12, 'closer'],
    ['further off', 12, 14, 'further'],
  ])('reads the curve %s', (_, from, to, meaning) => {
    expect(statChanges(report({ cardsOff: from }), report({ cardsOff: to }))).toEqual([
      { key: CURVE_LINE, group: 'curve', label: 'Mana curve', from, to, range: { low: 0, high: CURVE_CARDS_OFF_MAX }, meaning },
    ]);
  });

  it('counts the curve in whole cards and says nothing about it when ignored', () => {
    expect(statChanges(report({ cardsOff: 2.2 }), report({ cardsOff: 2.8 }))).toEqual([]);
    const [change] = statChanges(report({ cardsOff: 9, curveIgnored: true }), report({ cardsOff: 12, curveIgnored: true }));
    expect(change?.meaning).toBe('neutral');
  });

  it.each<[Grade, Grade, ChangeMeaning]>([
    [{ estimate: 3 }, { estimate: 4, bracket: 'over' }, 'violation'],
    [{ estimate: 3 }, { estimate: 3, bracket: 'over' }, 'violation'],
    [{ estimate: 4, bracket: 'over' }, { estimate: 3 }, 'restored'],
    [{ estimate: 4, bracket: 'over' }, { estimate: 5, bracket: 'over' }, 'further'],
    [{ estimate: 5, bracket: 'over' }, { estimate: 4, bracket: 'over' }, 'closer'],
    [{ estimate: 2 }, { estimate: 3 }, 'neutral'],
    [{ estimate: 3 }, { estimate: 2, bracket: 'under' }, 'further'],
    [{ estimate: 2, bracket: 'under' }, { estimate: 3 }, 'restored'],
    [{ estimate: 1, bracket: 'under' }, { estimate: 2, bracket: 'under' }, 'closer'],
    [{ estimate: 2, bracket: 'under' }, { estimate: 1, bracket: 'under' }, 'further'],
    [{ estimate: 2, bracket: 'under' }, { estimate: 4, bracket: 'over' }, 'violation'],
  ])('reads the bracket from %o to %o as %s', (from, to, meaning) => {
    expect(statChanges(report(from), report(to))).toEqual([
      { key: 'bracket', group: 'bracket', label: 'Bracket', from: from.estimate, to: to.estimate, range: null, meaning },
    ]);
  });

  it('reads a preview of a swap on a graded deck', () => {
    const RAMP = 'ramp-role';
    const targets: StatTargets = {
      source: 'typical',
      label: 'Typical decks',
      lands: 2,
      basicLands: 2,
      roles: [{ roleId: RAMP, label: 'Ramp', target: 3 }],
      curve: [0, 0, 3],
      types: [],
      colourSourceCap: null,
      bracketLimits: {
        massLandDenialFromBracket: 4,
        maxExtraTurnCards: {},
        extraTurnLoopResults: [],
        extraTurnLoopFromBracket: 4,
        gameChangerLimits: { '3': 3 },
        categoryLimits: {},
        twoCardComboFromBracket: 1,
        gameChangerCategories: [],
      },
    };
    const card = (id: number, roles: string[]): TallyCard => ({
      id: id as CardId,
      typeLine: 'Artifact',
      manaValue: 2,
      gameChanger: false,
      roles,
    });
    const tally = buildTally(
      [1, 2].map((id) => ({ card: card(id, [RAMP]), quantity: 1 })),
      [],
    );
    const bracket = {
      chosen: 3 as const,
      signals: {
        gameChangerCount: 0,
        gameChangerCategoryIds: {},
        massLandDenialIds: [],
        extraTurnIds: [],
        comboBracket: null,
        extraTurnLoop: false,
        powerBracket: null,
        competitiveShare: null,
        liftIds: [],
      },
      combos: [],
      overBracketAdds: new Map(),
    };
    const before = gradeDeck(tally, targets, bracket);
    // One Ramp card for a card that isn't: 2 of 3 to 1 of 3, out of the range.
    const after = reportWithMoves(tally, targets, bracket, {}, [{ in: card(3, []), out: card(1, [RAMP]) }]);
    expect(statChanges(before, after)).toEqual([
      { key: RAMP, group: 'roles', label: 'Ramp', from: 2, to: 1, range: { low: 2, high: 4 }, meaning: 'below' },
    ]);
  });
});
