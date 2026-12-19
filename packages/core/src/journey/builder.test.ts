import { describe, expect, it } from 'vitest';
import type { CardId, DeckInput, PrintingId } from '../contract';
import {
  addCard,
  canAdd,
  companionOf,
  copiesOf,
  deckSaveRows,
  isBasicLand,
  makeCommander,
  removeCard,
  removeCompanion,
  setCompanion,
  setQuantity,
  swapCard,
} from './builder';

const card = (id: number, typeLine = 'Creature — Bear') => ({ id: id as CardId, typeLine });
const plains = card(50, 'Basic Land — Plains');
const snowForest = card(51, 'Basic Snow Land — Forest');
const LIESA = 1 as CardId;

const deck: DeckInput = {
  commanders: [LIESA],
  cards: [
    { cardId: LIESA, quantity: 1, section: 'commander' },
    { cardId: 2 as CardId, quantity: 1, section: 'main' },
    { cardId: plains.id, quantity: 10, section: 'main' },
  ],
};

describe('deckbuilder edits', () => {
  it('knows basic lands, snow ones included, and nothing else', () => {
    expect(isBasicLand(plains)).toBe(true);
    expect(isBasicLand(snowForest)).toBe(true);
    expect(isBasicLand(card(3, 'Land'))).toBe(false);
    expect(isBasicLand(card(4, 'Legendary Land'))).toBe(false);
  });

  it('adds a card once, but basic lands as often as wanted', () => {
    const once = addCard(deck, card(3));
    expect(copiesOf(once, 3 as CardId)).toBe(1);
    expect(addCard(once, card(3))).toBe(once);
    expect(canAdd(deck, card(2))).toBe(false);
    expect(canAdd(deck, card(LIESA))).toBe(false);
    expect(copiesOf(addCard(deck, plains), plains.id)).toBe(11);
  });

  it('sets quantities within the singleton rule, and 0 takes a card out', () => {
    expect(copiesOf(setQuantity(deck, plains, 7), plains.id)).toBe(7);
    expect(copiesOf(setQuantity(deck, card(2), 3), 2 as CardId)).toBe(1);
    expect(copiesOf(setQuantity(deck, card(2), 0), 2 as CardId)).toBe(0);
  });

  it('removes a commander from both places it is kept', () => {
    const next = removeCard(deck, LIESA);
    expect(next.commanders).toEqual([]);
    expect(next.cards.some((c) => c.cardId === LIESA)).toBe(false);
  });

  it('replacing the commander sends the old one to the main deck; a partner joins it', () => {
    const replaced = makeCommander(deck, card(2), 'replace');
    expect(replaced.commanders).toEqual([2]);
    expect(replaced.cards).toContainEqual({ cardId: 2, quantity: 1, section: 'commander' });
    expect(replaced.cards).toContainEqual({ cardId: LIESA, quantity: 1, section: 'main' });
    expect(replaced.cards.some((c) => c.cardId === 2 && c.section === 'main')).toBe(false);

    const paired = makeCommander(deck, card(9), 'partner');
    expect(paired.commanders).toEqual([LIESA, 9]);
    expect(makeCommander(paired, card(10), 'partner')).toBe(paired);
  });

  it('swaps one copy of a card for another, refusing a replacement already in the deck', () => {
    const swapped = swapCard(deck, card(2), card(7));
    expect(copiesOf(swapped, 2 as CardId)).toBe(0);
    expect(copiesOf(swapped, 7 as CardId)).toBe(1);
    expect(swapCard(deck, card(2), card(LIESA))).toBe(deck);
    expect(copiesOf(swapCard(deck, plains, card(8)), plains.id)).toBe(9);
  });
});

describe('the companion', () => {
  const LURRUS = 20 as CardId;
  const JEGANTHA = 21 as CardId;

  it('sets a companion beside the 100, one copy, outside the count', () => {
    const next = setCompanion(deck, card(LURRUS));
    expect(companionOf(next)).toBe(LURRUS);
    expect(next.cards.filter((c) => c.section === 'companion')).toEqual([{ cardId: LURRUS, quantity: 1, section: 'companion' }]);
    expect(next.commanders).toEqual([LIESA]);
    expect(next.cards.filter((c) => c.section === 'main')).toEqual(deck.cards.filter((c) => c.section === 'main'));
    expect(setCompanion(next, card(LURRUS))).toBe(next);
  });

  it('replaces an earlier companion', () => {
    const next = setCompanion(setCompanion(deck, card(LURRUS)), card(JEGANTHA));
    expect(next.cards.filter((c) => c.section === 'companion')).toEqual([{ cardId: JEGANTHA, quantity: 1, section: 'companion' }]);
  });

  it('moves a card out of the 99 into the companion slot', () => {
    const next = setCompanion(deck, card(2));
    expect(companionOf(next)).toBe(2);
    expect(next.cards.some((c) => c.cardId === 2 && c.section === 'main')).toBe(false);
  });

  it('never makes a commander the companion', () => {
    expect(setCompanion(deck, card(LIESA))).toBe(deck);
  });

  it('counts the companion as in the deck, so the search offers no second copy', () => {
    const next = setCompanion(deck, card(LURRUS));
    expect(copiesOf(next, LURRUS)).toBe(1);
    expect(canAdd(next, card(LURRUS))).toBe(false);
  });

  it('removes the companion and leaves the 99 alone', () => {
    const next = removeCompanion(setCompanion(deck, card(LURRUS)));
    expect(companionOf(next)).toBeUndefined();
    expect(next).toEqual(deck);
    expect(removeCompanion(deck)).toBe(deck);
  });

  it('a companion made commander leaves the companion slot', () => {
    const next = makeCommander(setCompanion(deck, card(LURRUS)), card(LURRUS), 'replace');
    expect(next.commanders).toEqual([LURRUS]);
    expect(companionOf(next)).toBeUndefined();
  });
});

describe('deckSaveRows', () => {
  it('writes a commander once, although a DeckInput keeps it in two places', () => {
    const rows = deckSaveRows(
      makeCommander({ commanders: [], cards: [{ cardId: 2 as CardId, quantity: 1, section: 'main' }] }, card(9), 'replace'),
    );
    expect(rows.filter((r) => r.section === 'commander')).toEqual([{ cardId: 9, quantity: 1, section: 'commander' }]);
    expect(rows.filter((r) => r.cardId === 2)).toEqual([{ cardId: 2, quantity: 1, section: 'main' }]);
  });

  it('keeps a commander given only in commanders', () => {
    expect(deckSaveRows({ commanders: [LIESA], cards: [] })).toEqual([{ cardId: LIESA, quantity: 1, section: 'commander' }]);
  });

  it('keeps one companion, one copy, beside the commanders and the 99', () => {
    const rows = deckSaveRows({
      commanders: [LIESA],
      cards: [
        { cardId: LIESA, quantity: 1, section: 'commander' },
        { cardId: 5 as CardId, quantity: 2, section: 'companion' },
        { cardId: 6 as CardId, quantity: 1, section: 'companion' },
        { cardId: 2 as CardId, quantity: 1, section: 'main' },
      ],
    });
    expect(rows).toEqual([
      { cardId: LIESA, quantity: 1, section: 'commander' },
      { cardId: 5, quantity: 1, section: 'companion' },
      { cardId: 2, quantity: 1, section: 'main' },
    ]);
  });

  it('adds up repeated main entries and drops other boards', () => {
    const rows = deckSaveRows({
      commanders: [],
      cards: [
        { cardId: plains.id, quantity: 4, section: 'main' },
        { cardId: plains.id, quantity: 6, section: 'main' },
        { cardId: 3 as CardId, quantity: 1, section: 'sideboard' },
        { cardId: 4 as CardId, quantity: 1, section: 'maybeboard' },
      ],
    });
    expect(rows).toEqual([{ cardId: plains.id, quantity: 10, section: 'main' }]);
  });

  it("carries the list's printings, null for a card the list names none for", () => {
    const sol = '0afa0e33-4804-4b00-b625-c2d6b61090fc' as PrintingId;
    const rows = deckSaveRows({ commanders: [LIESA], cards: [{ cardId: 2 as CardId, quantity: 1, section: 'main' }] }, [
      { cardId: 2 as CardId, printingId: sol },
    ]);
    expect(rows).toEqual([
      { cardId: LIESA, quantity: 1, section: 'commander', printingId: null },
      { cardId: 2, quantity: 1, section: 'main', printingId: sol },
    ]);
  });

  it('marks the main cards the save knows of, and leaves the rest to keep their flags', () => {
    const deck: DeckInput = {
      commanders: [LIESA],
      cards: [
        { cardId: 2 as CardId, quantity: 1, section: 'main' },
        { cardId: 3 as CardId, quantity: 1, section: 'main' },
      ],
    };
    expect(deckSaveRows(deck, undefined, { app: [2 as CardId, LIESA], player: [3 as CardId] })).toEqual([
      { cardId: LIESA, quantity: 1, section: 'commander' },
      { cardId: 2, quantity: 1, section: 'main', appPlaced: true },
      { cardId: 3, quantity: 1, section: 'main', appPlaced: false },
    ]);
    expect(deckSaveRows(deck, undefined, { app: [2 as CardId] }).find((row) => row.cardId === 3)).not.toHaveProperty('appPlaced');
    expect(deckSaveRows(deck).some((row) => 'appPlaced' in row)).toBe(false);
  });
});
