import { describe, expect, it } from 'vitest';
import type { CardId, StatChoices, StatTargets } from '../contract';
import { compareCards, lineMoves, type CompareCard } from './compare';
import { buildTally, gradeDeck, type DeckStatsReport, type TallyCard } from './deck-tally';

const card = (over: Partial<CompareCard> = {}): CompareCard => ({
  manaValue: 3,
  typeLine: 'Sorcery',
  keywords: [],
  inclusionRate: null,
  power: null,
  toughness: null,
  ...over,
});

describe('compareCards', () => {
  it('shows mana value and popularity without judging them, and instant speed gained as better', () => {
    const out = card({ manaValue: 9, typeLine: 'Sorcery', inclusionRate: 0.2 });
    const inc = card({ manaValue: 8, typeLine: 'Instant', inclusionRate: 0.4 });
    expect(compareCards(out, inc)).toEqual([
      { key: 'cost', tone: 'neutral', direction: 'down', label: 'Mana value 9 → 8', detail: 'mana value 9 to 8' },
      { key: 'speed', tone: 'better', direction: 'up', label: 'Instant speed', detail: 'gains instant speed' },
      { key: 'play', tone: 'neutral', direction: 'up', label: 'Played more', detail: 'played more often' },
    ]);
  });

  it('marks instant speed lost as worse, counting flash as instant speed, with a higher mana value still neutral', () => {
    const out = card({ manaValue: 2, typeLine: 'Creature — Faerie', keywords: ['Flash', 'Flying'] });
    const inc = card({ manaValue: 4, typeLine: 'Creature — Bird' });
    expect(compareCards(out, inc)).toEqual([
      { key: 'cost', tone: 'neutral', direction: 'up', label: 'Mana value 2 → 4', detail: 'mana value 2 to 4' },
      { key: 'speed', tone: 'worse', direction: 'down', label: 'Sorcery speed', detail: 'loses instant speed' },
    ]);
  });

  it('reads both bodies, judged only when one is at least as big both ways', () => {
    const bear = card({ typeLine: 'Creature — Bear', power: '2', toughness: '2' });
    const body = (power: string, toughness: string) =>
      compareCards(bear, card({ typeLine: 'Creature — Bear', power, toughness })).find((m) => m.key === 'body');
    expect(body('4', '4')).toEqual({ key: 'body', tone: 'better', direction: 'up', label: '2/2 → 4/4', detail: 'bigger body, 2/2 to 4/4' });
    expect(body('2', '1')).toMatchObject({ tone: 'worse', label: '2/2 → 2/1', detail: 'smaller body, 2/2 to 2/1' });
    expect(body('0', '4')).toMatchObject({ tone: 'neutral', label: '2/2 → 0/4', detail: 'body 2/2 to 0/4' });
    expect(body('2', '2')).toBeUndefined();
    expect(body('*', '1+*')).toBeUndefined();
  });

  it('leaves out small gaps and anything a card lacks, and never compares cost or speed with a land', () => {
    const out = card({ inclusionRate: 0.3 });
    expect(compareCards(out, card({ inclusionRate: 0.32 }))).toEqual([]);
    expect(compareCards(out, card({ inclusionRate: null }))).toEqual([]);
    expect(compareCards(card({ typeLine: 'Land', manaValue: 0 }), card({ typeLine: 'Instant', manaValue: 2 }))).toEqual([]);
  });

  it('reads lower play as played less, without judging it or naming a commander', () => {
    expect(compareCards(card({ inclusionRate: 0.4 }), card({ inclusionRate: 0.1 }))).toEqual([
      { key: 'play', tone: 'neutral', direction: 'down', label: 'Played less', detail: 'played less often' },
    ]);
  });
});

describe('lineMoves', () => {
  const RAMP = 'ramp-role';
  let nextId = 1;
  const tallied = (over: Partial<TallyCard> = {}): TallyCard => ({
    id: nextId++ as CardId,
    typeLine: 'Creature — Elf',
    manaValue: 2,
    gameChanger: false,
    roles: [],
    ...over,
  });
  const commander = tallied({ typeLine: 'Legendary Creature', colorIdentity: 'B', manaCost: '{2}{B}', manaValue: 3 });
  const swamp = tallied({ typeLine: 'Basic Land — Swamp', manaValue: 0, producedMana: 'B' });
  const spell = tallied({ typeLine: 'Sorcery', manaCost: '{B}{B}' });
  const rampCard = tallied({ typeLine: 'Sorcery', roles: [RAMP] });
  const targets: StatTargets = {
    source: 'commander',
    label: 'Test decks',
    lands: 30,
    basicLands: 20,
    roles: [{ roleId: RAMP, label: 'Ramp', target: 10 }],
    curve: [0, 8, 12, 10, 8, 6, 3, 2],
    types: [],
    colourSourceCap: null,
    bracketLimits: {
      massLandDenialFromBracket: 4,
      maxExtraTurnCards: {},
      extraTurnLoopResults: [],
      extraTurnLoopFromBracket: 4,
      gameChangerLimits: {},
      categoryLimits: {},
      twoCardComboFromBracket: 1,
      gameChangerCategories: [],
    },
  };
  const bracket = {
    chosen: 3 as const,
    signals: {
      gameChangerCount: 0,
      gameChangerCategoryIds: {},
      massLandDenialIds: [],
      extraTurnIds: [],
      comboBracket: null,
      extraTurnLoop: false,
      powerBracket: null,
      competitiveShare: null,
      liftIds: [],
    },
    combos: [],
    overBracketAdds: new Map(),
  };
  const grade = (main: { card: TallyCard; quantity: number }[], choices: StatChoices = {}) => {
    const tally = buildTally(main, [commander]);
    return gradeDeck(tally, targets, bracket, tally, choices);
  };
  const deck = (ramp: number, swamps = 30) => [
    { card: swamp, quantity: swamps },
    { card: spell, quantity: 1 },
    ...Array.from({ length: ramp }, () => ({ card: tallied({ typeLine: 'Artifact', roles: [RAMP] }), quantity: 1 })),
  ];
  const ramp = (report: DeckStatsReport, add: TallyCard | null, remove: TallyCard | null) =>
    lineMoves(report, add, remove).find((c) => c.key === RAMP);

  it('judges each moved line as Review does', () => {
    // Target 10, so 8 to 12 is in range.
    expect(ramp(grade(deck(9)), rampCard, null)).toMatchObject({ from: 9, to: 10, meaning: 'neutral' });
    expect(ramp(grade(deck(5)), rampCard, null)).toMatchObject({ meaning: 'closer' });
    expect(ramp(grade(deck(7)), rampCard, null)).toMatchObject({ meaning: 'restored' });
    expect(ramp(grade(deck(12)), rampCard, null)).toMatchObject({ meaning: 'above' });
    expect(ramp(grade(deck(14)), rampCard, null)).toMatchObject({ meaning: 'further' });
    const held = deck(8);
    expect(ramp(grade(held), null, held.at(-1)!.card)).toMatchObject({ from: 8, to: 7, meaning: 'below' });
    expect(ramp(grade(deck(5), { [RAMP]: 'ignore' }), rampCard, null)).toMatchObject({ meaning: 'neutral' });
  });

  it('judges a colour row on its exact sources, as a regrade of the deck would', () => {
    for (let swamps = 1; swamps <= 40; swamps++) {
      const report = grade(deck(0, swamps));
      const regraded = grade(deck(0, swamps - 1));
      const [before, after] = [report, regraded].map((r) => r.stats.find((s) => s.key === 'sources:B')!);
      const change = lineMoves(report, null, swamp).find((c) => c.key === 'sources:B');
      const meaning = after!.ok ? 'neutral' : before!.ok ? 'below' : 'further';
      expect(change?.meaning).toBe(meaning);
    }
  });

  it('says nothing without a card', () => {
    expect(lineMoves(grade(deck(9)), null, null)).toEqual([]);
  });
});
