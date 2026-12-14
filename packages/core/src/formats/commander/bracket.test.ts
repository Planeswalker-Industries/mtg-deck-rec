import { describe, expect, it } from 'vitest';
import {
  bracketCardsFrom,
  bracketSignals,
  categoryLimit,
  cedhRates,
  comboMinBracket,
  competitiveShare,
  estimateBracket,
  fitsBracket,
  gameChangerLimit,
  parseBracketRules,
  powerBracket,
  powerCutsFrom,
  underBracket,
  type ComboFacts,
  type PowerCuts,
} from './bracket';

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

describe('the December 2026 limits', () => {
  // app_config.brackets as 20261214000200_bracket_rules_dec_2026.sql sets it.
  const RULES = parseBracketRules({
    massLandDenialTagIds: ['mld'],
    extraTurnTagIds: ['extra-turn'],
    massLandDenialFromBracket: 5,
    maxExtraTurnCards: { '1': 0, '2': 1, '3': 1 },
    extraTurnLoopResults: ['Infinite turns'],
    extraTurnLoopFromBracket: 4,
    gameChangerLimits: { '1': 0, '2': 0, '3': 3, '4': 6 },
    categoryLimits: { permanent_fast_mana: { '1': 0, '2': 0, '3': 0, '4': 3 } },
    twoCardComboFromBracket: 4,
  });
  const FAST_MANA = [101, 102, 103, 104];
  const TUTORS = [111, 112, 113, 114, 115, 116, 117];
  const DISRUPTION = 121;
  /** Ramp that is no Game Changer. */
  const ACCELERATION = 131;
  const LAND = 141;
  const MASS_LAND_DENIAL = 151;
  const EXTRA_TURNS = [161, 162];
  const categories = new Map<number, string>([
    ...FAST_MANA.map((id) => [id, 'permanent_fast_mana'] as const),
    ...TUTORS.map((id) => [id, 'tutors'] as const),
    [DISRUPTION, 'disruption'],
    [LAND, 'resource_advantage'],
  ]);
  const cards = { massLandDenial: new Set([MASS_LAND_DENIAL]), extraTurns: new Set(EXTRA_TURNS), gameChangerCategories: categories };
  const combo = (pieces: number[], minBracket: number, overrides: Partial<ComboFacts> = {}): ComboFacts => ({
    variantId: pieces.join('-'),
    pieces,
    minBracket,
    results: ['Infinite colorless mana'],
    contextualResults: [],
    templateNames: [],
    missing: null,
    ...overrides,
  });
  const signals = (ids: number[], combos: ComboFacts[] = []) => bracketSignals(ids, (id) => categories.has(id), cards, combos, RULES);
  const estimate = (ids: number[], combos: ComboFacts[] = []) => estimateBracket(signals(ids, combos), RULES);

  it('takes no Permanent Fast Mana slot for acceleration outside the category', () => {
    expect(signals([ACCELERATION, DISRUPTION, ...TUTORS.slice(0, 2)]).gameChangerCategoryIds).toEqual({
      disruption: [DISRUPTION],
      tutors: TUTORS.slice(0, 2),
    });
    expect(estimate([ACCELERATION, DISRUPTION, ...TUTORS.slice(0, 2)])).toBe(3);
  });

  it('fits 3 with three Game Changers and 4 with a fourth', () => {
    expect(estimate(TUTORS.slice(0, 3))).toBe(3);
    expect(estimate(TUTORS.slice(0, 4))).toBe(4);
  });

  it('needs 4 for one Permanent Fast Mana, and fits 4 with six Game Changers three of them fast mana', () => {
    expect(estimate([FAST_MANA[0]!])).toBe(4);
    const six = [...FAST_MANA.slice(0, 3), ...TUTORS.slice(0, 3)];
    expect(estimate(six)).toBe(4);
    expect(fitsBracket(signals(six), 4, RULES)).toBe(true);
  });

  it('reaches 5 by the rules: a fourth fast mana, a seventh Game Changer or mass land denial', () => {
    expect(estimate(FAST_MANA)).toBe(5);
    expect(estimate(TUTORS)).toBe(5);
    expect(estimate([MASS_LAND_DENIAL])).toBe(5);
  });

  it('counts each Game Changer once in the total and once in its category, commanders and lands included', () => {
    // The commander (fast mana here) leads the ids the estimate reads and appears again in the list; the land is a Game Changer.
    const commander = FAST_MANA[0]!;
    const s = signals([commander, LAND, commander, TUTORS[0]!]);
    expect(s.gameChangerCount).toBe(3);
    expect(s.gameChangerCategoryIds).toEqual({ permanent_fast_mana: [FAST_MANA[0]], resource_advantage: [LAND], tutors: [TUTORS[0]] });
  });

  it('never lowers the estimate for a missing power reading', () => {
    const s = signals([MASS_LAND_DENIAL]);
    expect(estimateBracket({ ...s, powerBracket: null }, RULES)).toBe(5);
    expect(estimateBracket({ ...s, powerBracket: 2 }, RULES)).toBe(5);
  });

  it('allows one extra-turn card at 2 and needs 4 for two', () => {
    expect(estimate([EXTRA_TURNS[0]!])).toBe(2);
    expect(estimate(EXTRA_TURNS)).toBe(4);
  });

  it("needs 4 for a two-card combo, and keeps Spellbook's label for three cards or more", () => {
    expect(estimate([1, 2], [combo([1, 2], 2)])).toBe(4);
    expect(estimate([1, 2, 3], [combo([1, 2, 3], 4)])).toBe(4);
    expect(estimate([1, 2, 3], [combo([1, 2, 3], 2)])).toBe(2);
  });

  it('counts template pieces toward the two pieces of a combo', () => {
    expect(comboMinBracket({ pieces: [1], templateNames: ['a creature'], minBracket: 2 }, RULES)).toBe(4);
    expect(comboMinBracket({ pieces: [1, 2], templateNames: ['a creature'], minBracket: 2 }, RULES)).toBe(2);
  });

  it('reads a bracket the limits leave out as no limit, and 0 as none allowed', () => {
    expect(gameChangerLimit(5, RULES)).toBe(Number.POSITIVE_INFINITY);
    expect(gameChangerLimit(2, RULES)).toBe(0);
    expect(categoryLimit('permanent_fast_mana', 3, RULES)).toBe(0);
    expect(categoryLimit('permanent_fast_mana', 5, RULES)).toBe(Number.POSITIVE_INFINITY);
    expect(categoryLimit('tutors', 3, RULES)).toBe(Number.POSITIVE_INFINITY);
    expect(fitsBracket(signals(TUTORS), 5, RULES)).toBe(true);
  });
});
