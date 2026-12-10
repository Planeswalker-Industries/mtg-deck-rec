import { describe, expect, it } from 'vitest';
import type { Interval } from '@mtg/core/scoring';
import { pickStandIn, positionOf, rerank, stepVerdict, swapGrade, type Listed } from './eval-journey';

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
