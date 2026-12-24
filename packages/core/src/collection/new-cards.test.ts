import { describe, expect, it } from 'vitest';
import type { CardId, CardSummary, CorpusEvidence, CutSuggestion, SavedDeckSummary, SwapResult, SwapSuggestion } from '../contract';
import {
  decksToOffer,
  freeCardIds,
  suggestedNewCards,
  NEW_CARD_DECKS_SHOWN,
  NEW_CARD_SWAPS_SHOWN,
  newCardOwnership,
  pickNewCardSwaps,
  withNewCards,
} from './new-cards';

const card = (id: number, over: Partial<CardSummary> = {}) =>
  ({ id: id as CardId, name: `Card ${id}`, typeLine: 'Artifact', gameChanger: false, ...over }) as CardSummary;

const rate = (inclusionRate: number, over: Partial<CorpusEvidence> = {}): CorpusEvidence => ({
  scope: 'commander',
  decksWith: 1,
  commanderDeckCount: 100,
  inclusionRate,
  synergy: 0,
  limited: false,
  ...over,
});

const cut = (id: number, over: Partial<CutSuggestion> = {}) =>
  ({ card: card(id), reasons: ['LOW_SYNERGY'], severity: 'suggested', corpus: null, ...over }) as CutSuggestion;

const suggest = (id: number, over: Partial<SwapSuggestion> = {}) =>
  ({ card: card(id), match: 'tags', functionalTwin: false, corpus: null, ...over }) as SwapSuggestion;

const result = (...suggestions: SwapSuggestion[]) => ({ suggestions }) as SwapResult;

const batch = (...ids: number[]) =>
  withNewCards(
    null,
    ids.map((id) => ({ cardId: id as CardId, quantity: 1 })),
    'e1',
  );

const picked = (checked: Parameters<typeof pickNewCardSwaps>[0], newIds: number[], deck: number[] = [], free = newIds) =>
  pickNewCardSwaps(checked, batch(...newIds), deck as CardId[], new Set(free as CardId[])).map((p) => [p.out.id, p.in.card.id]);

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

describe('pickNewCardSwaps', () => {
  it('suggests only new cards the deck lacks, each for one target', () => {
    const checked = [
      { cut: cut(1), result: result(suggest(99), suggest(10), suggest(11)) },
      { cut: cut(2), result: result(suggest(11), suggest(12)) },
    ];
    expect(picked(checked, [10, 11, 12], [10])).toEqual([
      [1, 11],
      [2, 12],
    ]);
  });

  it('leaves out a new card with no free copy and takes the next', () => {
    const checked = [{ cut: cut(1), result: result(suggest(10), suggest(11)) }];
    expect(picked(checked, [10, 11], [], [11])).toEqual([[1, 11]]);
  });

  it('asks about each suggested new card once, and counts only its own free copy', () => {
    const deck = suggestedNewCards([result(suggest(10), suggest(99)), result(suggest(10), suggest(11))], batch(10, 11));
    expect(deck.cards.map((c) => c.cardId)).toEqual([10, 11]);
    const covered = (cardId: number, status: 'owned' | 'conflict' | 'stand-in') => ({
      cardId: cardId as CardId,
      quantity: 1,
      allocations: [{ status, quantity: 1, sourceCardId: cardId as CardId, decks: [] }],
    });
    const coverage = { cards: [covered(10, 'owned'), covered(11, 'conflict'), covered(12, 'stand-in')] };
    expect([...freeCardIds(coverage as unknown as Parameters<typeof freeCardIds>[0])]).toEqual([10]);
  });

  it('leaves out looser matches with nothing to show for them, twins and basic lands', () => {
    const options = result(
      suggest(10, { match: 'role' }),
      suggest(11, { match: 'slot' }),
      suggest(12, { functionalTwin: true }),
      suggest(13, { card: card(13, { typeLine: 'Basic Land — Forest' }) }),
    );
    expect(picked([{ cut: cut(1), result: options }], [10, 11, 12, 13])).toEqual([]);
  });

  it('leaves out a card played less than the one it replaces, unless that one has to go', () => {
    const options = result(suggest(10, { corpus: rate(0.1) }));
    expect(picked([{ cut: cut(1, { corpus: rate(0.4) }), result: options }], [10])).toEqual([]);
    expect(picked([{ cut: cut(1, { corpus: rate(0.4), severity: 'mandatory' }), result: options }], [10])).toEqual([[1, 10]]);
  });

  it('takes a looser match that is played more, ahead of a tag match the rates say nothing about', () => {
    const played = { corpus: rate(0.1) };
    const checked = [
      { cut: cut(1, played), result: result(suggest(10)) },
      { cut: cut(2, played), result: result(suggest(11)) },
      { cut: cut(3, played), result: result(suggest(12)) },
      { cut: cut(4, played), result: result(suggest(13, { match: 'slot', corpus: rate(0.8) })) },
    ];
    expect(picked(checked, [10, 11, 12, 13])).toEqual([
      [1, 10],
      [2, 11],
      [4, 13],
    ]);
  });

  it('makes no judgement on rates it cannot compare', () => {
    const options = result(suggest(10, { corpus: rate(0.1, { limited: true }) }));
    const [swap] = pickNewCardSwaps([{ cut: cut(1, { corpus: rate(0.4) }), result: options }], batch(10), [], new Set([10 as CardId]));
    expect(swap?.in.card.id).toBe(10);
    expect(swap?.playedMore).toBe(false);
  });

  it('says a card is played more only when the rates compare and the gap is worth a mark', () => {
    const played = (incoming: number) =>
      pickNewCardSwaps(
        [{ cut: cut(1, { corpus: rate(0.1) }), result: result(suggest(10, { corpus: rate(incoming) })) }],
        batch(10),
        [],
        new Set([10 as CardId]),
      )[0]?.playedMore;
    expect(played(0.4)).toBe(true);
    expect(played(0.12)).toBe(false);
  });

  it('adds at most one Game Changer that takes no Game Changer out', () => {
    const changer = (id: number) => suggest(id, { card: card(id, { gameChanger: true }) });
    const checked = [
      { cut: cut(1), result: result(changer(10)) },
      { cut: cut(2), result: result(changer(11), suggest(12)) },
      { cut: cut(3, { card: card(3, { gameChanger: true }) }), result: result(changer(13)) },
    ];
    expect(picked(checked, [10, 11, 12, 13])).toEqual([
      [1, 10],
      [2, 12],
      [3, 13],
    ]);
  });

  it('shows no more than the limit', () => {
    const checked = [1, 2, 3, 4, 5].map((id) => ({ cut: cut(id), result: result(suggest(id + 10)) }));
    expect(picked(checked, [11, 12, 13, 14, 15])).toHaveLength(NEW_CARD_SWAPS_SHOWN);
  });
});
