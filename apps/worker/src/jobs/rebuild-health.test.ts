import { describe, expect, it } from 'vitest';
import type { BracketLimitUse } from '@mtg/core/commander';
import type { BasicColour } from '@mtg/core/scoring';
import { HEALTH_CHECKS, type CheckValues, type PairShare } from './deck-health';
import type { ScoreResult } from './health-score';
import {
  answerOf,
  basicsOf,
  brokenRules,
  builtDeck,
  healthReport,
  readMode,
  type BuildHealth,
  type HealthArm,
  type HealthMode,
  type HealthRow,
  type Reading,
} from './rebuild-health';

const ARMS: readonly [HealthArm, HealthArm] = [
  { id: 'blend', name: 'the blend' },
  { id: 'learned', name: 'the learned row' },
];
const EVAL = { bootstrapResamples: 200, seed: 7 };

const reading = (over: Partial<Reading> = {}): Reading => ({
  ...(Object.fromEntries(HEALTH_CHECKS.map((check) => [check.key, 0])) as CheckValues),
  score: 0,
  ...over,
});
const build = (over: Partial<Reading> = {}, guards: Partial<BuildHealth> = {}): BuildHealth => ({
  reading: reading(over),
  brokenRules: 0,
  reach: 0,
  ...guards,
});
const row = (group: string, blend: BuildHealth, learned: BuildHealth, rest: Partial<HealthRow> = {}): HealthRow => ({
  group,
  arms: { blend, learned },
  own: null,
  shared: 0.5,
  again: null,
  ...rest,
});
const mode = (rows: HealthRow[], over: Partial<HealthMode> = {}): HealthMode => ({
  title: 'Build from a collection: the binder pass',
  words: 'from a binder',
  over: 'commanders',
  fromCollection: true,
  rows,
  recovery: null,
  ...over,
});
const measureOf = (rows: HealthRow[], label: string) => {
  const found = readMode(mode(rows), ARMS, EVAL).measures.find((m) => m.measure.label === label);
  if (!found) throw new Error(`no measure ${label}`);
  return found;
};

describe('a build as the checks read it', () => {
  const basics = new Map<BasicColour, { summary: { id: number } }>([
    ['W', { summary: { id: 901 } }],
    ['U', { summary: { id: 902 } }],
  ]);

  it('keeps the basics the build chose, by colour', () => {
    const entries = [
      { id: 902, quantity: 9 },
      { id: 901, quantity: 4 },
      { id: 902, quantity: 1 },
    ];
    expect([...basicsOf(entries, basics)]).toEqual([
      ['U', 10],
      ['W', 4],
    ]);
  });

  it('refuses a basic entry that is not a basic land, so no land goes missing from the library', () => {
    expect(() => basicsOf([{ id: 5, quantity: 2 }], basics)).toThrow(/not a basic land/);
  });

  it("reads the build's own cards and basics, not a split by mana symbols", () => {
    const commanders = [1];
    const deck = builtDeck(commanders, { nonbasic: new Set([10, 11]), basicEntries: [{ id: 901, quantity: 30 }] }, basics);
    expect(deck).toEqual({ commanderIds: [1], cardIds: [10, 11], basics: new Map([['W', 30]]) });
    expect(deck.commanderIds).not.toBe(commanders);
  });
});

describe('broken rules', () => {
  const use = (key: string, count: number, limit: number | null) => ({ key, label: key, count, limit }) as unknown as BracketLimitUse;

  it("counts limits over, the commanders' own aside, with combos above the bracket and each kind of illegality once", () => {
    expect(
      brokenRules({
        limits: [use('gameChangers', 4, 3), use('extraTurns', 1, 0), use('massLandDenial', 0, 0), use('tutors', 9, null)],
        commanderBreaks: ['extraTurns'],
        combosOver: 2,
        issues: ['NOT_OWNED', 'NOT_OWNED', 'WRONG_DECK_SIZE'],
      }),
    ).toBe(1 + 2 + 2);
  });

  it('is 0 for a build inside every limit', () => {
    expect(brokenRules({ limits: [use('gameChangers', 3, 3)], commanderBreaks: [], combosOver: 0, issues: [] })).toBe(0);
  });
});

describe('the share of pairs where the first scorer reads better', () => {
  it('counts each commander once, however many of its decks were built', () => {
    const better = () => row('a', build({ score: 2 }), build({ score: 1 }));
    const rows = [better(), better(), better(), row('b', build({ score: 1 }), build({ score: 2 }))];
    const score = measureOf(rows, 'Health score');
    expect(score.arms.mean).toBe(0.5);
    expect(score.arms.commanders).toBe(2);
  });

  it('counts a tie as half and reads a lower-is-better check the right way round', () => {
    const rows = [
      row('a', build({ commanderTurn: 4, playBy2: 0.5 }), build({ commanderTurn: 5, playBy2: 0.5 })),
      row('b', build({ commanderTurn: 4, playBy2: 0.5 }), build({ commanderTurn: 5, playBy2: 0.5 })),
    ];
    expect(measureOf(rows, 'Commander turn').arms.mean).toBe(1);
    expect(measureOf(rows, 'A play by turn 2').arms.mean).toBe(0.5);
  });

  it("reads each scorer's build against the player's deck, leaving out a pool without one", () => {
    const rows = [
      row('a', build({ score: 3 }), build({ score: 1 }), { own: reading({ score: 2 }) }),
      row('b', build({ score: 3 }), build({ score: 1 })),
    ];
    const score = measureOf(rows, 'Health score');
    expect(score.overOwn.map((share) => [share.mean, share.commanders])).toEqual([
      [1, 1],
      [0, 1],
    ]);
    expect(measureOf([rows[1]!], 'Health score').overOwn[0].commanders).toBe(0);
  });

  it('gives the means over commanders, and none for players without a deck', () => {
    const rows = [
      row('a', build({ theme: 1 }), build({ theme: 2 })),
      row('a', build({ theme: 3 }), build({ theme: 2 })),
      row('b', build({ theme: 6 }), build({ theme: 4 })),
    ];
    expect(measureOf(rows, 'Shared theme').means).toEqual([4, 3, null]);
  });

  it('says how often an answer stood a second reading of the same build', () => {
    const rows = [
      row('a', build({ score: 2 }), build({ score: 1 }), { again: reading({ score: 3 }) }),
      row('b', build({ score: 2 }), build({ score: 1 }), { again: reading({ score: 0 }) }),
      row('c', build({ score: 2 }), build({ score: 1 })),
    ];
    expect(measureOf(rows, 'Health score').stood).toBe(0.5);
    expect(measureOf([rows[2]!], 'Health score').stood).toBeNull();
  });
});

describe('the answer', () => {
  const share = (low: number, high: number, commanders = 10): PairShare => ({
    mean: (low + high) / 2,
    low,
    high,
    halfWidth: (high - low) / 2,
    commanders,
  });

  it('names a scorer only when the interval lies clear of an even split', () => {
    expect(answerOf(share(0.52, 0.6))).toBe('first');
    expect(answerOf(share(0.4, 0.48))).toBe('second');
    expect(answerOf(share(0.47, 0.53))).toBe('none');
    expect(answerOf(share(0.5, 0.56))).toBe('none');
    expect(answerOf(share(0.6, 0.7, 0))).toBe('none');
  });
});

describe('the health report', () => {
  const trust = {
    upgrades: { mean: 0.67, low: 0.62, high: 0.72, halfWidth: 0.05, commanders: 71 },
    anyDamage: { mean: 0.98, low: 0.97, high: 0.99, halfWidth: 0.01, commanders: 71 },
  } as ScoreResult;
  const groups = ['a', 'b', 'c', 'd'];
  // From a binder the blend's builds score better for every commander; from real collections it is two against two.
  const binder = mode(
    groups.map((group) =>
      row(group, build({ score: 1.234567, playBy2: 0.61 }, { brokenRules: 1, reach: -1 }), build({ score: 0.345678, playBy2: 0.52 }), {
        own: reading({ score: 0.789012, playBy2: 0.55 }),
      }),
    ),
    {
      recovery: { blend: { recovery: '46.9% (46.0%–47.8%)', distinctive: '21.6%' }, learned: { recovery: '42.6%', distinctive: '17.1%' } },
    },
  );
  const real = mode(
    groups.map((group, i) => row(group, build({ score: i % 2 }), build({ score: 1 - (i % 2) }))),
    { title: 'Build from a collection: real collections', words: 'from real collections', over: 'collections' },
  );
  const report = (modes: HealthMode[], withTrust: ScoreResult | null = trust) =>
    healthReport({
      arms: ARMS,
      modes,
      score: { checks: ['playBy2', 'theme'], fittedOn: 'a test fit' },
      rowName: 'health-score-test.json',
      trust: withTrust,
      eval: EVAL,
    });

  it('opens with a plain answer per mode and what it means for T129', () => {
    const { answer } = report([binder, real]);
    const text = answer.join('\n');
    expect(text).toContain('**From a binder: the blend builds the better-working deck.**');
    expect(text).toContain("the blend's builds read better on A play by turn 2 (100%)");
    expect(text).toContain('**From real collections: no clear difference.**');
    expect(text).toContain('the interval holds 50%');
    expect(text).toContain('it does from a binder, and not from real collections');
    expect(text).toContain('The owner decides T129.');
  });

  it("says the scorer doesn't move the score when no collection mode shows a difference", () => {
    const text = report([real]).answer.join('\n');
    expect(text).toContain("it doesn't: from real collections, the two scorers' builds score alike");
  });

  it("puts the score's final-half figures beside the answers, or says there are none", () => {
    expect(report([binder]).answer.join('\n')).toContain('in 67% (62%–72%) of pairs (bar 60%)');
    expect(report([binder]).answer.join('\n')).toContain('in 98% (97%–99%) (bar 90%)');
    expect(report([binder], null).answer.join('\n')).toContain('never judged on the final half');
  });

  it("never writes a score's value: with the checks' means it would give the weights away", () => {
    const { answer, section } = report([binder, real]);
    const text = [...answer, ...section].join('\n');
    for (const value of ['1.23', '0.35', '0.34', '0.79']) expect(text).not.toContain(value);
    // The checks' own levels are shown.
    expect(text).toContain('| A play by turn 2 * | higher | 0.61 | 0.52 | 0.55 |');
  });

  it("reads a mode's own pair where it names one (T131's grade rows), and leaves T129 out when asked", () => {
    const H: HealthArm = { id: 'h', name: 'the H row' };
    // The H row's builds against the learned row's: better for every commander.
    const allCards = mode(
      groups.map((group) => ({
        group,
        arms: { h: build({ score: 1 }), learned: build({ score: 0 }) },
        own: null,
        shared: 0.8,
        again: null,
      })),
      {
        title: 'Build from all cards: the H row against the learned row',
        words: 'from all cards, the H row',
        fromCollection: false,
        arms: [H, ARMS[1]],
      },
    );
    const { answer, section, results } = healthReport({
      arms: [
        { id: 'grade', name: 'the grade row' },
        { id: 'live', name: "the mode's live scorer" },
      ],
      modes: [allCards],
      score: { checks: ['playBy2'], fittedOn: 'a test fit' },
      rowName: 'health-score-test.json',
      trust,
      eval: EVAL,
      heading: 'the grade rows',
      t129: false,
    });
    expect(results[0]?.answer).toBe('first');
    expect(answer.join('\n')).toContain('**From all cards, the H row: the H row builds the better-working deck.**');
    expect(answer.join('\n')).not.toContain('T129');
    expect(section).toContain('## Deck health: the grade rows on the checks');
    expect(section.join('\n')).toContain("The learned row's build holds 80% of the nonland cards in the H row's");
    expect(section.join('\n')).toContain("| The H row's build reads better than the learned row's |");
  });

  it('shows the guards per scorer, and recovery only where there is an answer key', () => {
    const lines = report([binder, real]).section;
    expect(lines).toContain('| The blend | 46.9% (46.0%–47.8%) | 21.6% | 1.00 | 100% | 0% | 100% | 0% |');
    expect(lines).toContain('| The learned row | 42.6% | 17.1% | 0.00 | 0% | 100% | 0% | 0% |');
    expect(lines).toContain('| The blend | 0.00 | 0% | 100% | 0% | 0% |');
    const realTable = lines.slice(lines.findIndex((line) => line.startsWith('### Build from a collection: real collections')));
    expect(realTable.join('\n')).not.toContain("Players' decks");
    expect(realTable[0]).toContain('(4 paired builds, 4 collections)');
  });
});
