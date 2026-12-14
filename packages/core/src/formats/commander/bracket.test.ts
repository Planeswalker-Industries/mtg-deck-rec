import { describe, expect, it } from 'vitest';
import { bracketCardsFrom, cedhRates, competitiveShare, powerBracket, powerCutsFrom, underBracket, type PowerCuts } from './bracket';

// Colour identity masks: W = 1, U = 2, R = 8 (WUBRG bit order).
const W = 1;
const U = 2;
const R = 8;
const WUR = W | U | R;

const SOL_RING = 1;
const RHYSTIC_STUDY = 2;
const LIGHTNING_BOLT = 3;
const SWORDS = 4;
const IDENTITY = new Map([
  [SOL_RING, 0],
  [RHYSTIC_STUDY, U],
  [LIGHTNING_BOLT, R],
  [SWORDS, W],
]);
const identityOf = (id: number) => IDENTITY.get(id);

describe('cedhRates', () => {
  const decks = [
    { identity: WUR, cardIds: [SOL_RING, RHYSTIC_STUDY, LIGHTNING_BOLT] },
    { identity: U, cardIds: [SOL_RING, RHYSTIC_STUDY] },
    { identity: R, cardIds: [SOL_RING] },
    { identity: W, cardIds: [SWORDS] },
  ];
  const rates = cedhRates(decks, identityOf);

  it('counts a card over the decks whose colours cover it', () => {
    expect(rates.get(SOL_RING)).toBeCloseTo(3 / 4);
    // Both decks with blue (WUR and U).
    expect(rates.get(RHYSTIC_STUDY)).toBeCloseTo(2 / 2);
    // One of the two decks with red (WUR and R).
    expect(rates.get(LIGHTNING_BOLT)).toBeCloseTo(1 / 2);
    expect(rates.get(SWORDS)).toBeCloseTo(1 / 2);
  });

  it('counts a card listed twice in a deck once', () => {
    expect(cedhRates([{ identity: U, cardIds: [RHYSTIC_STUDY, RHYSTIC_STUDY] }], identityOf).get(RHYSTIC_STUDY)).toBe(1);
  });

  it('leaves out a card whose identity is unknown', () => {
    expect(cedhRates([{ identity: U, cardIds: [99] }], identityOf).has(99)).toBe(false);
  });
});

describe('competitiveShare', () => {
  const rate = new Map([
    [SOL_RING, 0.9],
    [RHYSTIC_STUDY, 0.5],
  ]);
  const cedhRate = (id: number) => rate.get(id) ?? 0;

  it('is the mean cEDH rate of the cards, a card with no rate at 0', () => {
    expect(competitiveShare([SOL_RING, RHYSTIC_STUDY, LIGHTNING_BOLT], cedhRate)).toBeCloseTo(1.4 / 3);
  });

  it('is 0 for no cards', () => {
    expect(competitiveShare([], cedhRate)).toBe(0);
  });
});

describe('powerCutsFrom', () => {
  it('takes the median share of each group, null for a group without decks', () => {
    expect(powerCutsFrom({ 2: [0.1, 0.3, 0.2], 3: [0.25, 0.5], 4: [], 5: [0.6] })).toEqual({ 2: 0.2, 3: 0.375, 4: null, 5: 0.6 });
  });
});

describe('powerBracket', () => {
  const cuts: PowerCuts = { 2: 0.1, 3: 0.15, 4: 0.2, 5: 0.4 };

  it('is the highest group whose cut the share reaches', () => {
    expect(powerBracket(0.12, cuts)).toBe(2);
    expect(powerBracket(0.15, cuts)).toBe(3);
    expect(powerBracket(0.3, cuts)).toBe(4);
    expect(powerBracket(0.45, cuts)).toBe(5);
  });

  it('is the lowest group under every cut', () => {
    expect(powerBracket(0.01, cuts)).toBe(2);
  });

  it('skips a group without a cut, and reads past one whose cut sits lower than the group below', () => {
    expect(powerBracket(0.3, { ...cuts, 4: null })).toBe(3);
    expect(powerBracket(0.12, { 2: 0.1, 3: 0.2, 4: 0.11, 5: 0.4 })).toBe(4);
  });
});

describe('underBracket', () => {
  it('reads under only with a power reading: the rules alone set no floor', () => {
    expect(underBracket(3, 4, { powerBracket: 3 })).toBe(true);
    expect(underBracket(3, 4, { powerBracket: null })).toBe(false);
    expect(underBracket(4, 4, { powerBracket: 4 })).toBe(false);
  });
});

describe('bracketCardsFrom', () => {
  it('maps each Game Changer to its category', () => {
    const cards = bracketCardsFrom({
      massLandDenial: [SWORDS],
      gameChangerCategories: [
        { card_id: SOL_RING, category_key: 'permanent_fast_mana' },
        { card_id: RHYSTIC_STUDY, category_key: 'resource_advantage' },
      ],
    });
    expect(cards.gameChangerCategories?.get(SOL_RING)).toBe('permanent_fast_mana');
    expect(cards.gameChangerCategories?.get(RHYSTIC_STUDY)).toBe('resource_advantage');
    expect(cards.gameChangerCategories?.has(LIGHTNING_BOLT)).toBe(false);
    expect(cards.massLandDenial.has(SWORDS)).toBe(true);
  });

  it('reads a row without categories as none', () => {
    expect(bracketCardsFrom({}).gameChangerCategories?.size).toBe(0);
  });
});
