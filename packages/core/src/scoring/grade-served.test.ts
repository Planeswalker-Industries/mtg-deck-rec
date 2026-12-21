import { describe, expect, it } from 'vitest';
import {
  gradeInputsReader,
  gradeStampMatches,
  mergeGradePayloads,
  parseGradeGlobals,
  parseGradePayload,
  type GradePayload,
} from './grade-served';
import { gradeLogit, priceInputs } from './grade';

const RED = 8;
const ALPHA = 20;
const globals = parseGradeGlobals({
  state: { stamp: 'abc', minDecks: 50 },
  globals: { creatureTypes: [['goblin', 1.5]], minDecks: 50 },
  tags: [
    [0, 1, 0.1],
    [3, 2, 0.01],
  ],
})!;

/** One red commander, a goblin; card 10 does job 3 at 2 mana, card 11 does nothing, and one similar key. */
const payload: GradePayload = parseGradePayload({
  state: { stamp: 'abc', minDecks: 50 },
  identity: RED,
  cards: [
    [10, 2, RED, 'Creature — Goblin', ['Haste'], 1.5, [3], 1, ['goblin'], [0, 3], 300, 1000, [40]],
    [11, 4, RED, 'Sorcery', [], null, [], 0, [], [], 10, 40, [0]],
  ],
  commanders: [[1, 'Legendary Creature — Goblin', 'goblins you control have haste', [3]]],
  jobs: [[3, 3, [[2, 0.6]]]],
  set: {
    tagSlots: 500,
    similarTagSlots: 800,
    similar: [[7, 0.5, 100, RED]],
    tags: [
      [0, 50, 60],
      [3, 20, 30],
    ],
  },
});

describe('gradeInputsReader', () => {
  const read = gradeInputsReader(payload, globals, ALPHA);

  it('reads the job, efficiency and price columns from the served facts', () => {
    const g = read(10);
    expect(g.efficiencyBest).toBe(1);
    expect(g.efficiencyMean).toBe(1);
    expect(g.jobShare).toBeCloseTo(0.3 / 0.6);
    expect(g.jobsAtOnce).toBeCloseTo(Math.log(2));
    expect(g.noJob).toBe(0);
    expect(g.logPrice).toBeCloseTo(priceInputs(1.5).logPrice);
  });

  it('reads the commander fit and similar commanders', () => {
    const g = read(10);
    expect(g.commanderTribe).toBe(1.5);
    expect(g.namesCommanderTribe).toBe(1);
    expect(g.commanderKeywords).toBeCloseTo(Math.log(2));
    expect(g.untagged).toBe(0);
    expect(g.similarRateLogit).toBeCloseTo(gradeLogit((40 + ALPHA * 0.3) / (100 + ALPHA)));
  });

  it('gives a card under minDecks a baseline of 0, and a card it lacks the no-data reading', () => {
    expect(read(11).similarRateLogit).toBeCloseTo(gradeLogit(0));
    const none = read(99);
    expect([none.noJob, none.noPrice, none.untagged, none.commanderTagProfile]).toEqual([1, 1, 1, 0]);
  });

  it('refuses a payload from another precompute pass', () => {
    const stale = { ...payload, state: { stamp: 'old', minDecks: 50 } };
    expect(gradeStampMatches(stale, globals)).toBe(false);
    expect(() => gradeInputsReader(stale, globals, ALPHA)).toThrow();
    expect(parseGradeGlobals({ state: null, globals: null, tags: [] })).toBeNull();
  });

  it("merges a tournament request's two reads", () => {
    const extra: GradePayload = { ...payload, cards: [payload.cards[1]!], jobs: [], set: { ...payload.set!, tags: [[5, 1, 2]] } };
    const merged = mergeGradePayloads({ ...payload, cards: [payload.cards[0]!] }, extra);
    expect(merged.cards.map((c) => c[0])).toEqual([10, 11]);
    expect(merged.set?.tags.map((t) => t[0])).toEqual([0, 3, 5]);
    expect(merged.jobs).toEqual(payload.jobs);
  });

  it("keeps a shared job's play at both reads' mana values, so the pool's cards read as they did alone", () => {
    // The extras' card does job 3 at 5 mana: its read carries job 3's play at 5 only.
    const extraCard: GradePayload['cards'][number] = [12, 5, RED, 'Sorcery', [], 2, [3], 1, [], [3], 50, 100, [5]];
    const extra: GradePayload = { ...payload, cards: [extraCard], jobs: [[3, 3, [[5, 0.4]]]] };
    const merged = mergeGradePayloads(payload, extra);
    expect(merged.jobs).toEqual([
      [
        3,
        3,
        [
          [2, 0.6],
          [5, 0.4],
        ],
      ],
    ]);
    const mergedRead = gradeInputsReader(merged, globals, ALPHA);
    expect(mergedRead(10).jobShare).toBeCloseTo(read(10).jobShare);
    expect(mergedRead(12).jobShare).toBeCloseTo(gradeInputsReader(extra, globals, ALPHA)(12).jobShare);
  });
});
