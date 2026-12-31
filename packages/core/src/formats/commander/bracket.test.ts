import { describe, expect, it } from 'vitest';
import {
  bracketCardsFrom,
  bracketLimitsOf,
  bracketLimitUse,
  bracketSignals,
  categoryLimit,
  changeGuard,
  cedhRates,
  comboIndex,
  comboMinBracket,
  competitiveShare,
  deckBracket,
  estimateBracket,
  fitsBracket,
  forCommanders,
  gameChangerLimit,
  liftCards,
  limitUseText,
  parseBracketRules,
  powerBracket,
  powerCutsFrom,
  underBracket,
  type BracketRules,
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

describe('liftCards with an aim', () => {
  // Hosted's bracket 3 window in December 2026, about one Rhystic Study wide, and a deck of 60 spells under it.
  const TARGET = 0.0575;
  const CEILING = 0.0654;
  const SPELLS = Array<number>(60).fill(0.03);
  const STRONG = [101, 102, 103, 104, 105, 106, 107, 108, 109, 110];
  const MILD = [201, 202, 203, 204, 205];
  const catalog = new Map(
    [...STRONG, ...MILD].map((id) => [
      id,
      { rate: STRONG.includes(id) ? 0.87 : 0.3, identity: 1, gameChanger: false, legal: true, land: false },
    ]),
  );
  const rateOf = (id: number) => catalog.get(id)?.rate ?? 0;
  /** The share once the lifts replace the weakest spells, as the aim reads it. */
  const projected = (lifts: readonly number[]) =>
    competitiveShare([...SPELLS.slice(lifts.length).map((_, i) => i), ...lifts], (id) => (id < 100 ? 0.03 : rateOf(id)));
  const lift = (aim?: { spellRates: readonly number[]; target: number; ceiling: number }) =>
    liftCards(
      catalog,
      new Set(),
      1,
      0.03,
      () => true,
      () => false,
      aim,
    );

  it('fills to the most lifts without an aim', () => {
    expect(lift()).toHaveLength(10);
  });
  it('sizes the list to land inside the window, passing over a card that would cross the ceiling', () => {
    const lifts = lift({ spellRates: SPELLS, target: TARGET, ceiling: CEILING });
    // Two strong cards reach 0.058; a third would pass the ceiling, so a milder card finishes the climb.
    expect(lifts).toEqual([101, 102, 201]);
    expect(projected(lifts)).toBeGreaterThanOrEqual(TARGET);
    expect(projected(lifts)).toBeLessThan(CEILING);
  });
  it('aims at the target when the window has no ceiling', () => {
    const lifts = lift({ spellRates: SPELLS, target: TARGET, ceiling: Infinity });
    expect(lifts).toEqual([101, 102]);
  });
  it('offers nothing to a deck already inside the window', () => {
    expect(lift({ spellRates: Array<number>(60).fill(0.062), target: TARGET, ceiling: CEILING })).toEqual([]);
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
    expect(underBracket(3, 4, { powerBracket: 3 }, false)).toBe(true);
    expect(underBracket(3, 4, { powerBracket: null }, false)).toBe(false);
    expect(underBracket(4, 4, { powerBracket: 4 }, false)).toBe(false);
  });

  it('reads under 5 only for tournament play: Unlimited has no floor', () => {
    expect(underBracket(4, 5, { powerBracket: 4 }, true)).toBe(true);
    expect(underBracket(4, 5, { powerBracket: 4 }, false)).toBe(false);
    expect(underBracket(4, 5, { powerBracket: 4 }, undefined)).toBe(false);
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

  it('reads the flagged Game Changers', () => {
    expect(bracketCardsFrom({ gameChangers: [SOL_RING] }).gameChangers?.has(SOL_RING)).toBe(true);
  });

  it('reads a row without categories as none', () => {
    expect(bracketCardsFrom({}).gameChangerCategories?.size).toBe(0);
  });
});

describe('parseBracketRules', () => {
  it('reads settings from before the December 2026 keys as no limits and Spellbook labels', () => {
    const rules = parseBracketRules({
      massLandDenialTagIds: [],
      extraTurnTagIds: [],
      massLandDenialFromBracket: 4,
      maxExtraTurnCards: {},
      extraTurnLoopResults: [],
      extraTurnLoopFromBracket: 4,
    });
    expect(gameChangerLimit(3, rules)).toBe(Number.POSITIVE_INFINITY);
    expect(categoryLimit('permanent_fast_mana', 3, rules)).toBe(Number.POSITIVE_INFINITY);
    expect(comboMinBracket({ minBracket: 2, pieces: [1, 2], templateNames: [] }, rules)).toBe(2);
    expect(bracketLimitsOf(rules, {}).twoCardComboFromBracket).toBeUndefined();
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

  describe('the commander and two more cards', () => {
    const FROM_3 = { ...RULES, commanderComboFromBracket: 3 };
    const min = (c: ComboFacts, commanders: number[], rules: BracketRules = FROM_3) =>
      comboMinBracket(forCommanders(c, new Set(commanders)), rules);
    const krenko = combo([1, 2, 3], 1);

    it('need the bracket the rules set, whatever lower label the combo has', () => {
      expect(min(krenko, [1])).toBe(3);
      expect(min(combo([1, 2, 3], 4), [1])).toBe(4);
      expect(min(krenko, [1], RULES)).toBe(1);
    });

    it("keep Spellbook's label with another commander, a fourth piece, setup to arrange or no result that stands alone", () => {
      expect(min(krenko, [9])).toBe(1);
      expect(min(combo([1, 2, 3, 4], 1), [1])).toBe(1);
      expect(min({ ...krenko, templateNames: ['a creature'] }, [1])).toBe(1);
      expect(min({ ...krenko, notableSetup: true }, [1])).toBe(1);
      expect(min({ ...krenko, results: [], contextualResults: ['Infinite magecraft triggers'] }, [1])).toBe(1);
    });

    it('stay under the two-card rule when they are two pieces', () => {
      expect(min(combo([1, 2], 1), [1])).toBe(4);
    });

    it("count in a deck's estimate only when it is led by that commander", () => {
      const index = comboIndex([{ ...krenko, commanderPieces: [] }]);
      const bracket = (commander: number) => deckBracket([1, 2, 3], [commander], index, () => false, cards, FROM_3);
      expect(bracket(1)).toBe(3);
      expect(bracket(9)).toBe(2);
    });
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

  describe('changeGuard', () => {
    const PLAIN = [201, 202, 203];
    const facts = { rules: RULES, cards, combos: [] as ComboFacts[] };
    const guard = (main: number[], chosen: 1 | 2 | 3 | 4 | 5, out?: number) => changeGuard(main, [], chosen, facts, out);

    it('keeps no Permanent Fast Mana at 3 even with Game Changer room', () => {
      expect(guard([...PLAIN, TUTORS[0]!], 3)(FAST_MANA[0]!)).toBe(false);
      expect(guard([...PLAIN, TUTORS[0]!], 3)(TUTORS[1]!)).toBe(true);
    });

    it('stops a fourth fast mana at 4 but allows a same-category swap at the cap', () => {
      const atCap = [...PLAIN, ...FAST_MANA.slice(0, 3)];
      expect(guard(atCap, 4)(FAST_MANA[3]!)).toBe(false);
      expect(guard(atCap, 4, FAST_MANA[0])(FAST_MANA[3]!)).toBe(true);
      // Taking out a card of another kind frees no fast mana slot.
      expect(guard(atCap, 4, PLAIN[0])(FAST_MANA[3]!)).toBe(false);
    });

    it('counts flagged Game Changers before the list is imported and with no power catalog', () => {
      const flaggedOnly = {
        rules: RULES,
        cards: { ...cards, gameChangers: new Set(TUTORS), gameChangerCategories: new Map() },
        combos: [],
      };
      expect(changeGuard([...PLAIN, ...TUTORS.slice(0, 3)], [], 3, flaggedOnly)(TUTORS[3]!)).toBe(false);
      expect(changeGuard([...PLAIN, ...TUTORS.slice(0, 2)], [], 3, flaggedOnly)(TUTORS[3]!)).toBe(true);
    });

    it('holds the Game Changer total across categories', () => {
      const six = [...FAST_MANA.slice(0, 3), ...TUTORS.slice(0, 3)];
      expect(guard(six, 4)(TUTORS[3]!)).toBe(false);
      expect(guard(six, 4, TUTORS[0])(TUTORS[3]!)).toBe(true);
      expect(guard(six, 4, FAST_MANA[0])(TUTORS[3]!)).toBe(true);
      expect(guard(six, 5)(TUTORS[3]!)).toBe(true);
    });

    it('lets a deck over a cap swap within it but never add to it', () => {
      const over = [...PLAIN, ...FAST_MANA];
      expect(guard(over, 4)(FAST_MANA[0]! + 1000)).toBe(true);
      expect(guard(over.slice(0, -1), 3, FAST_MANA[0])(FAST_MANA[3]!)).toBe(true);
      expect(guard(over.slice(0, -1), 3)(FAST_MANA[3]!)).toBe(false);
    });

    it('checks cards taken together against the room left', () => {
      const two = [...PLAIN, ...FAST_MANA.slice(0, 2)];
      const add = guard(two, 4);
      expect(add(FAST_MANA[2]!)).toBe(true);
      expect(add(FAST_MANA[3]!, [FAST_MANA[2]!])).toBe(false);
      expect(add(TUTORS[0]!, [FAST_MANA[2]!])).toBe(true);
    });

    it('picks lifts that fit together', () => {
      const catalog = new Map(
        [...FAST_MANA, ...TUTORS, ...PLAIN].map((id) => [
          id,
          {
            rate: FAST_MANA.includes(id) ? 0.9 : TUTORS.includes(id) ? 0.8 : 0.1,
            identity: 1,
            legal: true,
            land: false,
            gameChanger: categories.has(id),
          },
        ]),
      );
      const main = [...PLAIN, FAST_MANA[0]!, FAST_MANA[1]!, TUTORS[0]!, TUTORS[1]!];
      const lifts = liftCards(catalog, new Set(main), 1, 0.5, changeGuard(main, [], 4, { ...facts, catalog }));
      // One fast mana slot and two Game Changer slots are left: one of each fits, never two fast mana.
      expect(lifts.filter((id) => FAST_MANA.includes(id))).toHaveLength(1);
      expect(lifts).toHaveLength(2);
    });
  });

  describe('bracketLimitUse', () => {
    const limits = bracketLimitsOf(RULES, {
      gameChangerCategories: categories,
      categoryNames: [
        { key: 'tutors', name: 'Tutors' },
        { key: 'permanent_fast_mana', name: 'Permanent Fast Mana' },
      ],
    });
    const use = (ids: number[], chosen: 1 | 2 | 3 | 4 | 5, extra = { massLandDenial: 0, extraTurns: 0 }) =>
      bracketLimitUse(
        (id) => ids.includes(id),
        { gameChangers: ids.filter((id) => categories.has(id)).length, ...extra },
        chosen,
        limits,
      ).map(limitUseText);

    it('lists every category with its cards, in order', () => {
      expect(limits.gameChangerCategories).toEqual([
        { key: 'tutors', name: 'Tutors', cardIds: TUTORS },
        { key: 'permanent_fast_mana', name: 'Permanent Fast Mana', cardIds: FAST_MANA },
      ]);
    });

    it('names each limit the deck uses at the bracket asked', () => {
      expect(use([FAST_MANA[0]!], 3)).toEqual(['Game Changers 1 of 3', 'Permanent Fast Mana 1 of 0']);
      expect(use([...TUTORS.slice(0, 6), FAST_MANA[0]!], 4)).toEqual(['Game Changers 7 of 6', 'Tutors 6', 'Permanent Fast Mana 1 of 3']);
      expect(use([], 2)).toEqual(['Game Changers 0 of 0']);
      expect(use([TUTORS[0]!], 5)).toEqual(['Game Changers 1', 'Tutors 1']);
      expect(use([], 3, { massLandDenial: 1, extraTurns: 2 })).toEqual([
        'Game Changers 0 of 3',
        'Permanent Fast Mana 0 of 0',
        'Mass land denial 1 of 0',
        'Extra turns 2 of 1',
      ]);
    });
  });
});
