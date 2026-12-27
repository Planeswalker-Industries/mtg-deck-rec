import { describe, expect, it } from 'vitest';
import type { CorpusEvidence } from '../contract';
import { clearlyLessPlayed, swapDeal } from './swap-lead';

const DECKS = 600;
/** A commander's own rate: `decksWith` of `DECKS` decks. */
const rate = (decksWith: number, over: Partial<CorpusEvidence> = {}): CorpusEvidence => ({
  scope: 'commander',
  decksWith,
  commanderDeckCount: DECKS,
  inclusionRate: decksWith / DECKS,
  synergy: 0,
  limited: false,
  ...over,
});
const card = (name: string, corpus: CorpusEvidence | null) => ({ name, corpus });
const names = (dealt: { name: string }[] | null) => dealt?.map((c) => c.name) ?? null;

// The card going out is in 48 of 600 decks, 8%: five points under that is 18 decks.
const target = rate(48);

describe('clearlyLessPlayed', () => {
  it('holds a card five points or more under the one going out', () => {
    expect(clearlyLessPlayed(target, rate(0))).toBe(true);
    expect(clearlyLessPlayed(target, rate(18))).toBe(true);
    expect(clearlyLessPlayed(target, rate(19))).toBe(false);
    expect(clearlyLessPlayed(target, rate(400))).toBe(false);
  });

  it('holds nothing without the commander’s own rate on both sides', () => {
    expect(clearlyLessPlayed(null, rate(0))).toBe(false);
    expect(clearlyLessPlayed(target, null)).toBe(false);
    expect(clearlyLessPlayed(target, rate(0, { limited: true }))).toBe(false);
    expect(clearlyLessPlayed(rate(48, { limited: true }), rate(0))).toBe(false);
    expect(clearlyLessPlayed(target, rate(0, { scope: 'colors' }))).toBe(false);
  });

  it('reads a new card over no fewer decks than the card going out', () => {
    // In 3 of the 20 decks that could have run it, 15%, it is still in only 3 of the 600 that the old card had.
    expect(clearlyLessPlayed(target, rate(3, { commanderDeckCount: 20, inclusionRate: 0.15 }))).toBe(false);
    // The other way round, the old card is read over the larger count: 48 of 600 against none.
    expect(clearlyLessPlayed(target, rate(0, { commanderDeckCount: 20 }))).toBe(true);
  });
});

describe('swapDeal', () => {
  const unplayed = card('unplayed', rate(0));
  const close = card('close', rate(30));
  const staple = card('staple', rate(400));

  it('leads with the first that is not clearly less played, the rest as ranked', () => {
    expect(names(swapDeal(target, [unplayed, close, staple]))).toEqual(['close', 'unplayed', 'staple']);
    expect(names(swapDeal(target, [staple, unplayed]))).toEqual(['staple', 'unplayed']);
  });

  it('deals nothing where every replacement is clearly less played, or there is none', () => {
    expect(swapDeal(target, [unplayed, card('rare', rate(10))])).toBeNull();
    expect(swapDeal(target, [])).toBeNull();
  });

  it('leaves the list as ranked where the card going out has no rate to compare', () => {
    expect(names(swapDeal(null, [unplayed, staple]))).toEqual(['unplayed', 'staple']);
  });
});
