import { describe, expect, it } from 'vitest';
import type { CardId, DeckId, DeckInput } from '../contract';
import { boughtDeck, earlierDeck, keptDeck, makeDeckId, newDeckFor, type NewDeck } from './new-deck';

const id = (n: number) => `deck-${n}` as DeckId;
const ATRAXA = 1;
const GWEN = 2;
const deck = (cards: number[], commanders = [ATRAXA]): DeckInput => ({
  commanders: commanders as CardId[],
  cards: cards.map((cardId) => ({ cardId: cardId as CardId, quantity: 1, section: 'main' })),
});
const FIRST = deck([10, 11]);
const REBUILT = deck([10, 12]);
/** The deck a save goes into, with `deck-9` for one that gets a new id. */
const target = (made: NewDeck | null, cards: DeckInput) => newDeckFor(made, cards, () => id(9)).deckId;
const answer = (n: number) => ({ deckId: id(n), name: 'Atraxa', code: `code-${n}` });

describe('the id of a deck saved from the page', () => {
  const asked = newDeckFor(null, FIRST, () => id(1));
  const bought = boughtDeck(asked, id(1), answer(1));
  const kept = keptDeck(FIRST, id(1), { name: 'Bears', code: 'code-1' });

  it('is made once, before any save has landed', () => {
    expect(asked).toMatchObject({ deckId: id(1), saved: null });
    expect(newDeckFor(asked, FIRST)).toBe(asked);
  });

  it('is a different one for each deck', () => {
    expect(makeDeckId()).not.toBe(makeDeckId());
  });

  it('stays for the same commanders after Buy, whatever the cards', () => {
    expect(target(asked, REBUILT)).toBe(id(1));
    expect(target(bought, FIRST)).toBe(id(1));
    expect(target(bought, REBUILT)).toBe(id(1));
  });

  it('is new for other commanders', () => {
    expect(target(bought, deck([10, 11], [GWEN]))).toBe(id(9));
    expect(earlierDeck(bought, deck([10, 11], [GWEN]))).toBeNull();
  });

  it('is the same for partners in either order', () => {
    const pair = newDeckFor(null, deck([10], [ATRAXA, GWEN]), () => id(1));
    expect(target(pair, deck([10], [GWEN, ATRAXA]))).toBe(id(1));
  });

  it('is new for another build once the Save sheet saved the deck, and stays for its own cards', () => {
    expect(target(kept, REBUILT)).toBe(id(9));
    expect(target(kept, deck([11, 10]))).toBe(id(1));
  });

  it('is new for another build once the deck went through sign-in to be saved', () => {
    const sent = keptDeck(FIRST, id(1), null);
    expect(target(sent, REBUILT)).toBe(id(9));
    expect(target(sent, FIRST)).toBe(id(1));
  });

  it('is the one in the answer from then on', () => {
    const moved = boughtDeck(asked, id(1), answer(5));
    expect(moved).toMatchObject({ deckId: id(5), saved: { code: 'code-5' } });
    expect(target(moved, REBUILT)).toBe(id(5));
  });

  it('ignores an answer for a deck this page has moved on from', () => {
    const gwen = newDeckFor(bought, deck([10], [GWEN]), () => id(2));
    expect(boughtDeck(gwen, id(1), answer(1))).toBe(gwen);
    expect(boughtDeck(null, id(1), answer(1))).toBeNull();
  });

  it("keeps a sheet's deck to its cards through a Buy of them", () => {
    expect(target(boughtDeck(kept, id(1), answer(1)), REBUILT)).toBe(id(9));
  });
});
