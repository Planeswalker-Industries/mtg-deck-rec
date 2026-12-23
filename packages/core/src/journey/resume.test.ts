import { describe, expect, it } from 'vitest';
import type { CardId, DeckInput } from '../contract';
import { startJourney, type JourneyState } from './journey';
import { resumedRound, type StoredRound } from './resume';

const COMMANDER = 1 as CardId;

const deck = (ids: number[], companion?: number): DeckInput => ({
  commanders: [COMMANDER],
  cards: [
    ...ids.map((id) => ({ cardId: id as CardId, quantity: 1, section: 'main' as const })),
    ...(companion === undefined ? [] : [{ cardId: companion as CardId, quantity: 1, section: 'companion' as const }]),
  ],
});

const onSwap = (base: DeckInput): JourneyState => ({
  ...startJourney(base),
  phase: 'replace',
  reached: 'replace',
  keptInReplace: [2 as CardId],
});

const stored = (overrides: Partial<StoredRound> = {}): StoredRound => ({ state: onSwap(deck([2, 3])), ...overrides });

describe('resumedRound', () => {
  it('carries on with the round of the same list, in any order', () => {
    expect(resumedRound(stored(), { base: deck([3, 2]) })).toMatchObject({ phase: 'replace', keptInReplace: [2] });
  });

  it('drops a round made from another list', () => {
    expect(resumedRound(stored(), { base: deck([2, 4]) })).toBeNull();
  });

  it('gives a saved deck only its own round', () => {
    const mine = stored({ accountCode: 'deckAAAA' });
    expect(resumedRound(mine, { base: deck([2, 3]), accountCode: 'deckAAAA' })).not.toBeNull();
    expect(resumedRound(mine, { base: deck([2, 3]), accountCode: 'deckBBBB' })).toBeNull();
    // Kept before rounds named their deck, or made on a deck only the browser held.
    expect(resumedRound(stored(), { base: deck([2, 3]), accountCode: 'deckAAAA' })).toBeNull();
  });

  it('takes any round of the list for a deck that is not a saved one', () => {
    expect(resumedRound(stored({ accountCode: 'deckAAAA' }), { base: deck([2, 3]) })).not.toBeNull();
  });

  it('lands on Review when the bracket changed since a round went past it, keeping its choices', () => {
    for (const phase of ['replace', 'review'] as const) {
      const round = stored({ bracket: 4 });
      round.state = { ...round.state, phase };
      expect(resumedRound(round, { base: deck([2, 3]), bracket: 2 })).toMatchObject({
        phase: 'fix',
        reached: 'replace',
        keptInReplace: [2],
      });
      expect(resumedRound(round, { base: deck([2, 3]), bracket: 4 })).toMatchObject({ phase });
    }
  });

  it('leaves the step alone when either bracket is unknown', () => {
    expect(resumedRound(stored(), { base: deck([2, 3]), bracket: 2 })).toMatchObject({ phase: 'replace' });
    expect(resumedRound(stored({ bracket: 4 }), { base: deck([2, 3]) })).toMatchObject({ phase: 'replace' });
  });

  it('goes on from the deck as it is now, companion included', () => {
    const round = stored({ state: onSwap(deck([2, 3], 7)) });
    const now = deck([2, 3], 8);
    expect(resumedRound(round, { base: now })?.base).toEqual(now);
  });
});
