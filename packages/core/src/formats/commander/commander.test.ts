import { describe, expect, it } from 'vitest';
import type { CardId } from '../../contract';
import {
  bracketSignals,
  comboUrl,
  defaultIncludeGameChangers,
  estimateBracket,
  gameChangerLimit,
  parseBracketRules,
  type ComboFacts,
} from './bracket';
import { fitsIdentity, identityToMask, maskToIdentity } from './color-identity';
import type { CompanionCardFacts } from './companion';
import {
  isValidPartnerPair,
  needsCommanderPick,
  validateCommanderDeck,
  type CommanderCardFacts,
  type CommanderDeckEntry,
} from './validate';

let nextId = 1;
const card = (overrides: Partial<CommanderCardFacts> & { name: string }): CommanderCardFacts => ({
  id: nextId++ as CardId,
  colorIdentityMask: 0,
  legalCommander: 'legal',
  canBeCommander: false,
  partnerKind: null,
  partnerQualifier: null,
  copyLimit: null,
  gameChanger: false,
  ...overrides,
});
const main = (c: CommanderCardFacts, quantity = 1): CommanderDeckEntry => ({ card: c, quantity, section: 'main' });
const codes = (issues: { code: string }[]) => issues.map((i) => i.code);

describe('color identity', () => {
  it('round-trips between WUBRG strings and masks', () => {
    expect(identityToMask('WUG')).toBe(19);
    expect(identityToMask(['G', 'U', 'W'])).toBe(19);
    expect(maskToIdentity(19)).toBe('WUG');
    expect(maskToIdentity(0)).toBe('');
  });

  it('lets colorless cards into any deck and blocks off-color cards', () => {
    expect(fitsIdentity(0, identityToMask('G'))).toBe(true);
    expect(fitsIdentity(identityToMask('G'), identityToMask('WUG'))).toBe(true);
    expect(fitsIdentity(identityToMask('R'), identityToMask('WUG'))).toBe(false);
    expect(fitsIdentity(identityToMask('G'), 0)).toBe(false);
  });
});

// app_config.brackets as 20261006000700_bracket_rules.sql seeds it.
const RULES = parseBracketRules({
  massLandDenialTagIds: ['mld'],
  extraTurnTagIds: ['extra-turn'],
  massLandDenialFromBracket: 4,
  maxExtraTurnCards: { '1': 0, '2': 2, '3': 2 },
  extraTurnLoopResults: ['Infinite turns'],
  extraTurnLoopFromBracket: 4,
  gameChangerLimits: { '1': 0, '2': 0, '3': 3 },
  categoryLimits: {},
  twoCardComboFromBracket: 1,
});

describe('brackets', () => {
  const ARMAGEDDON = 10;
  const TIME_WARP = 20;
  const TEMPORAL_MASTERY = 21;
  const NEXUS_OF_FATE = 22;
  const cards = { massLandDenial: new Set([ARMAGEDDON]), extraTurns: new Set([TIME_WARP, TEMPORAL_MASTERY, NEXUS_OF_FATE]) };
  const combo = (minBracket: number, overrides: Partial<ComboFacts> = {}): ComboFacts => ({
    variantId: '1-2',
    pieces: [1, 2],
    minBracket,
    results: ['Infinite colorless mana'],
    contextualResults: [],
    templateNames: [],
    missing: null,
    ...overrides,
  });
  const signals = (ids: number[], gameChangers: number[] = [], combos: ComboFacts[] = []) =>
    bracketSignals(ids, (id) => gameChangers.includes(id), cards, combos, RULES);

  it('estimates from Game Changers and mass land denial', () => {
    expect(estimateBracket(signals([1, 2]), RULES)).toBe(2);
    expect(estimateBracket(signals([1, 2, 3], [1, 2, 3]), RULES)).toBe(3);
    expect(estimateBracket(signals([1, 2, 3, 4], [1, 2, 3, 4]), RULES)).toBe(4);
    expect(estimateBracket(signals([ARMAGEDDON]), RULES)).toBe(4);
  });

  it('allows two extra-turn cards below bracket 4, and no extra-turn loop', () => {
    expect(estimateBracket(signals([TIME_WARP, TEMPORAL_MASTERY]), RULES)).toBe(2);
    expect(estimateBracket(signals([TIME_WARP, TEMPORAL_MASTERY, NEXUS_OF_FATE]), RULES)).toBe(4);
    expect(estimateBracket(signals([1, 2], [], [combo(1, { results: ['Infinite turns'] })]), RULES)).toBe(4);
  });

  it("reads a combo's minimum bracket, and only a combo it can check", () => {
    expect(estimateBracket(signals([1, 2], [], [combo(3)]), RULES)).toBe(3);
    expect(estimateBracket(signals([1, 2], [], [combo(4)]), RULES)).toBe(4);
    expect(signals([1, 2], [], [combo(4, { templateNames: ['a Legendary Elemental Creature'] })]).comboBracket).toBeNull();
    expect(signals([1], [], [combo(4, { missing: 2 })]).comboBracket).toBeNull();
  });

  it('links a combo to its Commander Spellbook page', () => {
    expect(comboUrl('2645-5640')).toBe('https://commanderspellbook.com/combo/2645-5640/');
  });

  it('limits Game Changers per bracket', () => {
    expect(gameChangerLimit(2, RULES)).toBe(0);
    expect(gameChangerLimit(3, RULES)).toBe(3);
    expect(gameChangerLimit(4, RULES)).toBe(Number.POSITIVE_INFINITY);
    expect(defaultIncludeGameChangers(2)).toBe(false);
    expect(defaultIncludeGameChangers(3)).toBe(true);
  });
});

describe('partner pairs', () => {
  it('accepts each pairing mechanic and rejects mismatches', () => {
    const partner = card({ name: 'Thrasios', partnerKind: 'partner' });
    const partner2 = card({ name: 'Tymna', partnerKind: 'partner' });
    const pir = card({ name: 'Pir, Imaginative Rascal', partnerKind: 'partner_with', partnerQualifier: 'Toothy, Imaginary Friend' });
    const toothy = card({ name: 'Toothy, Imaginary Friend', partnerKind: 'partner_with', partnerQualifier: 'Pir, Imaginative Rascal' });
    const wilson = card({ name: 'Wilson, Refined Grizzly', partnerKind: 'choose_background' });
    const background = card({ name: 'Raised by Giants', partnerKind: 'background' });
    const survivorA = card({ name: 'A', partnerKind: 'partner_qualified', partnerQualifier: 'Survivors' });
    const survivorB = card({ name: 'B', partnerKind: 'partner_qualified', partnerQualifier: 'Survivors' });
    const fatherSon = card({ name: 'C', partnerKind: 'partner_qualified', partnerQualifier: 'Father & son' });

    expect(isValidPartnerPair(partner, partner2)).toBe(true);
    expect(isValidPartnerPair(pir, toothy)).toBe(true);
    expect(isValidPartnerPair(pir, partner)).toBe(false);
    expect(isValidPartnerPair(background, wilson)).toBe(true);
    expect(isValidPartnerPair(survivorA, survivorB)).toBe(true);
    expect(isValidPartnerPair(survivorA, fatherSon)).toBe(false);
    expect(isValidPartnerPair(wilson, partner)).toBe(false);
  });
});

describe('validateCommanderDeck', () => {
  const chulane = card({ name: 'Chulane, Teller of Tales', colorIdentityMask: identityToMask('WUG'), canBeCommander: true });

  it("asks for a commander pick when there is none, one that can't lead, or a pair that can't share the zone", () => {
    const solRing = card({ name: 'Sol Ring' });
    const thrasios = card({ name: 'Thrasios, Triton Hero', canBeCommander: true, partnerKind: 'partner' });
    expect(needsCommanderPick(validateCommanderDeck([], [main(chulane)], 2, RULES))).toBe(true);
    expect(needsCommanderPick(validateCommanderDeck([solRing], [main(chulane)], 2, RULES))).toBe(true);
    expect(needsCommanderPick(validateCommanderDeck([chulane, thrasios], [], 2, RULES))).toBe(true);
    expect(needsCommanderPick(validateCommanderDeck([chulane], [main(solRing)], 2, RULES))).toBe(false);
  });

  it('reports size, identity, legality, singleton and Game Changer issues', () => {
    const bolt = card({ name: 'Lightning Bolt', colorIdentityMask: identityToMask('R') });
    const counterspell = card({ name: 'Counterspell', colorIdentityMask: identityToMask('U') });
    const banned = card({ name: 'Primeval Titan', colorIdentityMask: identityToMask('G'), legalCommander: 'banned' });
    const rift = card({ name: 'Cyclonic Rift', colorIdentityMask: identityToMask('U'), gameChanger: true });

    const issues = validateCommanderDeck([chulane], [main(bolt), main(counterspell, 2), main(banned), main(rift)], 2, RULES);
    expect(codes(issues).sort()).toEqual(
      ['NOT_LEGAL', 'OUTSIDE_COLOR_IDENTITY', 'OVER_BRACKET_GC_LIMIT', 'SINGLETON_VIOLATION', 'WRONG_DECK_SIZE'].sort(),
    );
  });

  it('allows any-number and limited-copy cards up to their limits', () => {
    const rats = card({ name: 'Relentless Rats', copyLimit: 0 });
    const dwarves = card({ name: 'Seven Dwarves', copyLimit: 7 });
    const forest = card({ name: 'Forest', colorIdentityMask: identityToMask('G'), copyLimit: 0 });
    const ok = validateCommanderDeck(
      [card({ ...chulane, id: 999 as CardId, colorIdentityMask: 31 })],
      [main(rats, 30), main(dwarves, 7), main(forest, 20)],
      3,
      RULES,
    );
    expect(codes(ok)).not.toContain('SINGLETON_VIOLATION');
    expect(codes(validateCommanderDeck([chulane], [main(dwarves, 8)], 3, RULES))).toContain('SINGLETON_VIOLATION');
    // The issue carries the copies the card allows, so Fix can take out the extra ones.
    expect(validateCommanderDeck([chulane], [main(dwarves, 8)], 3, RULES).find((i) => i.code === 'SINGLETON_VIOLATION')?.limit).toBe(7);
  });

  it('accepts a legal 100-card deck', () => {
    const fillers = Array.from({ length: 99 }, (_, i) => main(card({ name: `Card ${i}`, colorIdentityMask: identityToMask('G') })));
    expect(validateCommanderDeck([chulane], fillers, 3, RULES)).toEqual([]);
  });

  it('counts a commander once when the deck also lists it as a commander entry', () => {
    const fillers = Array.from({ length: 99 }, (_, i) => main(card({ name: `Card ${i}`, colorIdentityMask: identityToMask('G') })));
    const entry: CommanderDeckEntry = { card: chulane, quantity: 1, section: 'commander' };
    expect(validateCommanderDeck([chulane], [entry, ...fillers], 3, RULES)).toEqual([]);
  });

  it('counts a partner pair once each when both are also commander entries', () => {
    const thrasios = card({ name: 'Thrasios', colorIdentityMask: identityToMask('UG'), canBeCommander: true, partnerKind: 'partner' });
    const tymna = card({ name: 'Tymna', colorIdentityMask: identityToMask('WB'), canBeCommander: true, partnerKind: 'partner' });
    const fillers = Array.from({ length: 98 }, (_, i) => main(card({ name: `Pair card ${i}`, colorIdentityMask: identityToMask('G') })));
    const entries: CommanderDeckEntry[] = [thrasios, tymna].map((c) => ({ card: c, quantity: 1, section: 'commander' }));
    expect(validateCommanderDeck([thrasios, tymna], [...entries, ...fillers], 3, RULES)).toEqual([]);
  });

  it('still counts a commander entry whose card is not a commander', () => {
    const fillers = Array.from({ length: 99 }, (_, i) => main(card({ name: `Card ${i}`, colorIdentityMask: identityToMask('G') })));
    const stray: CommanderDeckEntry = {
      card: card({ name: 'Stray', colorIdentityMask: identityToMask('G') }),
      quantity: 1,
      section: 'commander',
    };
    expect(codes(validateCommanderDeck([chulane], [stray, ...fillers], 3, RULES))).toContain('WRONG_DECK_SIZE');
  });

  it('flags missing and invalid commanders', () => {
    expect(codes(validateCommanderDeck([], [], 3, RULES))).toContain('MISSING_COMMANDER');
    const notACommander = card({ name: 'Sol Ring' });
    expect(codes(validateCommanderDeck([notACommander], [], 3, RULES))).toContain('INVALID_COMMANDER');
  });

  describe('Backgrounds', () => {
    const background = card({ name: 'Raised by Giants', canBeCommander: true, partnerKind: 'background' });
    const otherBackground = card({ name: 'Cloakwood Hermit', canBeCommander: true, partnerKind: 'background' });
    const wilson = card({ name: 'Wilson, Refined Grizzly', canBeCommander: true, partnerKind: 'choose_background' });

    it('flags a Background alone, naming it and what it needs', () => {
      const issues = validateCommanderDeck([background], [], 3, RULES).filter((i) => i.code === 'INVALID_COMMANDER');
      expect(issues).toHaveLength(1);
      expect(issues[0]?.cardId).toBe(background.id);
      expect(issues[0]?.message).toContain('Raised by Giants');
      expect(issues[0]?.message).toContain('Choose a Background');
    });

    it('flags two Backgrounds as a pair issue only', () => {
      const issues = codes(validateCommanderDeck([background, otherBackground], [], 3, RULES));
      expect(issues).toContain('INVALID_PARTNER_PAIR');
      expect(issues).not.toContain('INVALID_COMMANDER');
    });

    it('accepts a Choose a Background commander with a Background', () => {
      const issues = codes(validateCommanderDeck([wilson, background], [], 3, RULES));
      expect(issues).not.toContain('INVALID_COMMANDER');
      expect(issues).not.toContain('INVALID_PARTNER_PAIR');
    });
  });
});

describe('companions', () => {
  const gw = identityToMask('GW');
  const kaheeraCard = card({ name: 'Kaheera, the Orphanguard', colorIdentityMask: gw });
  const lurrusCard = card({ name: 'Lurrus of the Dream-Den', colorIdentityMask: identityToMask('WB') });
  const yorionCard = card({ name: 'Yorion, Sky Nomad', colorIdentityMask: identityToMask('WU') });
  const lead = card({ name: 'Selvala, Heart of the Wilds', colorIdentityMask: gw, canBeCommander: true });

  /** Facts for a whole deck: everything a creature at mana value 2 unless set. */
  const factsFor = (cards: CommanderCardFacts[], overrides: Map<CardId, Partial<CompanionCardFacts>> = new Map()) =>
    new Map<CardId, CompanionCardFacts>(
      cards.map((c) => [
        c.id,
        {
          id: c.id,
          typeLine: 'Creature — Cat',
          manaValue: 2,
          manaCost: '{1}{G}',
          keywords: [kaheeraCard, lurrusCard, yorionCard].includes(c) ? ['Companion'] : [],
          ...overrides.get(c.id),
        },
      ]),
    );
  const companionEntry = (c: CommanderCardFacts, quantity = 1): CommanderDeckEntry => ({ card: c, quantity, section: 'companion' });
  const fillers = () => Array.from({ length: 99 }, (_, i) => card({ name: `Filler ${i}`, colorIdentityMask: identityToMask('G') }));

  it('keeps the companion out of the 100 and accepts a deck that meets its condition', () => {
    const cards = fillers();
    const facts = factsFor([lead, kaheeraCard, ...cards]);
    expect(validateCommanderDeck([lead], [...cards.map((c) => main(c)), companionEntry(kaheeraCard)], 3, RULES, facts)).toEqual([]);
  });

  it('flags each card in the 99 that breaks the condition, with its id', () => {
    const cards = fillers();
    const [human] = cards;
    const facts = factsFor([lead, kaheeraCard, ...cards], new Map([[human!.id, { typeLine: 'Creature — Human' }]]));
    const issues = validateCommanderDeck([lead], [...cards.map((c) => main(c)), companionEntry(kaheeraCard)], 3, RULES, facts);
    expect(issues).toEqual([{ code: 'COMPANION_CONDITION', cardId: human!.id, message: expect.stringContaining('Kaheera') }]);
  });

  it('calls the companion invalid when a commander breaks the condition: the commander is in the starting deck', () => {
    const cards = fillers();
    const facts = factsFor([lead, kaheeraCard, ...cards], new Map([[lead.id, { typeLine: 'Legendary Creature — Elf Druid' }]]));
    const issues = validateCommanderDeck([lead], [...cards.map((c) => main(c)), companionEntry(kaheeraCard)], 3, RULES, facts);
    expect(issues).toEqual([{ code: 'INVALID_COMPANION', cardId: lead.id, message: expect.stringContaining('Selvala') }]);
  });

  it('flags a card that is no companion, a second companion and Yorion', () => {
    const solRing = card({ name: 'Sol Ring' });
    const facts = factsFor([lead, kaheeraCard, yorionCard, solRing]);
    expect(codes(validateCommanderDeck([lead], [companionEntry(solRing)], 3, RULES, facts))).toContain('INVALID_COMPANION');
    expect(codes(validateCommanderDeck([lead], [companionEntry(kaheeraCard, 2)], 3, RULES, facts))).toContain('INVALID_COMPANION');
    expect(codes(validateCommanderDeck([lead], [companionEntry(kaheeraCard), companionEntry(yorionCard)], 3, RULES, facts))).toContain(
      'INVALID_COMPANION',
    );
    const yorion = validateCommanderDeck([lead], [companionEntry(yorionCard)], 3, RULES, facts).filter(
      (i) => i.code === 'INVALID_COMPANION',
    );
    expect(yorion).toEqual([{ code: 'INVALID_COMPANION', cardId: yorionCard.id, message: expect.stringContaining('Yorion') }]);
  });

  it('uses the existing codes for an off-colour or not-legal companion', () => {
    const facts = factsFor([lead, lurrusCard]);
    expect(codes(validateCommanderDeck([lead], [companionEntry(lurrusCard)], 3, RULES, facts))).toContain('OUTSIDE_COLOR_IDENTITY');
    const banned = card({ ...kaheeraCard, legalCommander: 'banned' });
    expect(codes(validateCommanderDeck([lead], [companionEntry(banned)], 3, RULES, factsFor([lead, banned])))).toContain('NOT_LEGAL');
  });

  it('checks only identity and legality without card facts', () => {
    const cards = fillers();
    expect(validateCommanderDeck([lead], [...cards.map((c) => main(c)), companionEntry(kaheeraCard)], 3, RULES)).toEqual([]);
  });
});
