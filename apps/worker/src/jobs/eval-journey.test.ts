import { describe, expect, it } from 'vitest';
import type { Interval } from '@mtg/core/scoring';
import type { EvalDeck } from './eval-holdout';
import { journeySample, leadGrade, pickStandIn, positionOf, rerank, stepVerdict, swapGrade, type Listed } from './eval-journey';

const FLOOR = 0.5;
const interval = (mean: number, low: number, high: number): Interval => ({ mean, low, high, halfWidth: (high - low) / 2 });

describe('pickStandIn', () => {
  const subs = [
    { cardId: 1, similarity: 0.9 },
    { cardId: 2, similarity: 0.8 },
    { cardId: 3, similarity: 0.4 },
  ];

  it('takes the closest substitute the deck may take', () => {
    expect(pickStandIn(subs, () => true, FLOOR)).toEqual({ cardId: 1, similarity: 0.9 });
    expect(pickStandIn(subs, (id) => id !== 1, FLOOR)).toEqual({ cardId: 2, similarity: 0.8 });
  });

  it('never goes below the tags floor', () => {
    expect(pickStandIn(subs, (id) => id === 3, FLOOR)).toBeNull();
    expect(pickStandIn([], () => true, FLOOR)).toBeNull();
  });
});

describe('rerank', () => {
  const listed: Listed[] = [
    { id: 10, rung: 'tags' },
    { id: 11, rung: 'tags' },
    { id: 20, rung: 'role' },
    { id: 21, rung: 'role' },
  ];

  it('orders each rung by the score and keeps the rungs in ladder order', () => {
    const score = new Map([
      [10, 0.1],
      [11, 0.9],
      [20, 0.2],
      [21, 5],
    ]);
    expect(rerank(listed, (id) => score.get(id)!)).toEqual([11, 10, 21, 20]);
  });

  it("keeps today's order on a tie", () => {
    expect(rerank(listed, () => 0)).toEqual([10, 11, 20, 21]);
  });
});

describe('swap grades', () => {
  it('finds the answer and counts hits at 1 and 3', () => {
    expect(positionOf([4, 5, 6], 6)).toBe(3);
    expect(positionOf([4, 5, 6], 9)).toBeNull();
    expect(swapGrade(1)).toEqual({ hits: [1, 1], position: 1 });
    expect(swapGrade(3)).toEqual({ hits: [0, 1], position: 3 });
    expect(swapGrade(4)).toEqual({ hits: [0, 0], position: 4 });
  });
});

describe('stepVerdict', () => {
  it('goes only when the gain is clear of 0 and no guard got worse', () => {
    expect(stepVerdict(interval(0.02, 0.01, 0.03), [{ name: 'g', worse: false }]).go).toBe(true);
    expect(stepVerdict(interval(0.02, -0.01, 0.05), []).go).toBe(false);
    const worse = stepVerdict(interval(0.02, 0.01, 0.03), [{ name: 'hit@3', worse: true }]);
    expect(worse).toEqual({ go: false, reasons: ['hit@3 got worse'] });
  });
});

describe('journeySample', () => {
  const decks = Array.from({ length: 30 }, (_, i) => ({ id: `archidekt:${i}`, key: i < 10 ? 'thin' : 'deep' }) as EvalDeck);
  const baseDecks = (key: string) => (key === 'thin' ? 5 : 40);

  it('draws from every held-out deck today, and from commanders over a floor when one is named', () => {
    expect(journeySample(decks, baseDecks, 3, 5).eligible).toHaveLength(30);
    const floored = journeySample(decks, baseDecks, 3, 5, 20);
    expect(floored.eligible).toHaveLength(20);
    expect(floored.graded.every((d) => d.key === 'deep')).toBe(true);
    expect(journeySample(decks, baseDecks, 3, 5).graded).toEqual(journeySample(decks, baseDecks, 3, 5).graded);
  });
});

describe('leadGrade', () => {
  const rate = (decksWith: number) => ({
    scope: 'commander' as const,
    decksWith,
    commanderDeckCount: 600,
    inclusionRate: decksWith / 600,
    synergy: 0,
    limited: false,
  });
  // The card going out is in 8% of the commander's decks.
  const target = rate(48);
  const shown = [
    { id: 1, corpus: rate(0) },
    { id: 2, corpus: rate(200) },
    { id: 3, corpus: rate(0) },
  ];

  it('reads the list the way the app deals it', () => {
    expect(leadGrade(shown, target, 2)).toEqual({ dealt: true, moved: true, hits: [1, 1], plainHits: [0, 1], listed: true });
    expect(leadGrade(shown, target, 1)).toEqual({ dealt: true, moved: true, hits: [0, 1], plainHits: [1, 1], listed: true });
  });

  it('counts a card dealt nothing as a miss', () => {
    const unplayed = shown.filter((c) => c.id !== 2);
    expect(leadGrade(unplayed, target, 1)).toEqual({ dealt: false, moved: false, hits: [0, 0], plainHits: [1, 1], listed: true });
  });
});
