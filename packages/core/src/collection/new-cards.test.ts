import { describe, expect, it } from 'vitest';
import type { AddResult, AddSuggestion, CardId, CardSummary, CorpusEvidence, SavedDeckSummary } from '../contract';
import {
  coverageDeck,
  decksToOffer,
  freeCardIds,
  gameChangerRoom,
  NEW_CARD_DECKS_SHOWN,
  newCardAdds,
  newCardOwnership,
  unjudgedCount,
  withNewCards,
} from './new-cards';

const batch = (...ids: number[]) =>
  withNewCards(
    null,
    ids.map((id) => ({ cardId: id as CardId, quantity: 1 })),
    'e1',
  );

const rate = (over: Partial<CorpusEvidence> = {}): CorpusEvidence => ({
  scope: 'commander',
  decksWith: 1,
  commanderDeckCount: 100,
  inclusionRate: 0.01,
  synergy: 0,
  limited: false,
  ...over,
});

const add = (id: number, over: Partial<AddSuggestion> = {}, typeLine = 'Artifact') =>
  ({ card: { id: id as CardId, typeLine } as CardSummary, owned: { quantity: 1 }, corpus: rate(), ...over }) as AddSuggestion;

describe('decksToOffer', () => {
  const deck = (name: string, isBuilt: boolean, updatedAt: string) => ({ name, isBuilt, updatedAt }) as SavedDeckSummary;

  it('lists built decks first, then the newest, up to the limit', () => {
    const decks = [
      deck('old', false, '2026-01-01'),
      deck('new', false, '2026-03-01'),
      deck('built', true, '2025-01-01'),
      ...Array.from({ length: NEW_CARD_DECKS_SHOWN }, (_, i) => deck(`filler ${i}`, false, '2026-02-01')),
    ];
    const offered = decksToOffer(decks).map((d) => d.name);
    expect(offered.slice(0, 2)).toEqual(['built', 'new']);
    expect(offered).toHaveLength(NEW_CARD_DECKS_SHOWN);
    expect(offered).not.toContain('old');
  });
});

describe('the new cards', () => {
  it('adds a second part to the batch and names it as a session collection', () => {
    const both = withNewCards(batch(1, 2), [{ cardId: 2 as CardId, quantity: 3 }], 'e2');
    expect(newCardOwnership(both)).toEqual({ kind: 'session', catalogEpoch: 'e2', ownedCardIds: [1, 2], quantities: [1, 4] });
  });
});

describe('newCardAdds', () => {
  const answer = (...suggestions: AddSuggestion[]) => ({ groups: [{ category: 'artifact', suggestions }] }) as unknown as AddResult;

  it('keeps the new cards the deck lacks, under their own names', () => {
    const twin = { quantity: 1, standsInFor: { id: 9 as CardId, name: 'Twin' } };
    const adds = newCardAdds(answer(add(10), add(11), add(12, { owned: null }), add(13, { owned: twin }), add(99)), batch(10, 11, 12, 13), [
      11 as CardId,
    ]);
    expect(adds.map((s) => s.card.id)).toEqual([10]);
    expect(coverageDeck(adds)).toEqual({ commanders: [], cards: [{ cardId: 10, quantity: 1, section: 'main' }] });
  });

  it('counts the cards with too little play data, lands aside', () => {
    const adds = [
      add(1),
      add(2, { corpus: null }),
      add(3, { corpus: rate({ limited: true }) }),
      add(4, { corpus: rate({ scope: 'colors' }) }),
      add(5, { corpus: null }, 'Land'),
    ];
    expect(unjudgedCount(adds)).toBe(3);
  });
});

describe('freeCardIds', () => {
  it('counts only a card with a free copy of its own', () => {
    const covered = (cardId: number, status: string) => ({ cardId, quantity: 1, allocations: [{ status, quantity: 1 }] });
    const coverage = { cards: [covered(10, 'owned'), covered(11, 'conflict'), covered(12, 'stand-in')] };
    expect([...freeCardIds(coverage as unknown as Parameters<typeof freeCardIds>[0])]).toEqual([10]);
  });
});

describe('gameChangerRoom', () => {
  const limits = {
    gameChangerLimits: { '2': 0, '3': 3 },
    categoryLimits: { tutor: { '3': 1 } },
    gameChangerCategories: [{ key: 'tutor', name: 'Tutors', cardIds: [1 as CardId] }],
  };
  const deck = (count: number, tutors: number[] = []) => ({
    gameChangerCount: count,
    gameChangerCategoryIds: { tutor: tutors as CardId[] },
  });

  it('says no at the count limit or the category limit', () => {
    expect(gameChangerRoom(3, deck(2), limits)(1)).toBe(true);
    expect(gameChangerRoom(3, deck(3), limits)(2)).toBe(false);
    expect(gameChangerRoom(3, deck(1, [7]), limits)(1)).toBe(false);
    expect(gameChangerRoom(3, deck(1, [7]), limits)(2)).toBe(true);
    expect(gameChangerRoom(2, deck(0), limits)(2)).toBe(false);
    expect(gameChangerRoom(4, deck(9), limits)(1)).toBe(true);
  });
});
