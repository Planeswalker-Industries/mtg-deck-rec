/**
 * Swap's Deck impact shows `reportWithMoves` before the player commits. This holds it to what the deck is graded as
 * once the swap is made: the reducer's `swap`, the deck it leaves, counted afresh.
 */
import { describe, expect, it } from 'vitest';
import type { BracketSignals, CardId, CardSummary, DeckCombo, DeckInput, StatTargets } from '../contract';
import { buildTally, gradeDeck, reportWithMoves, toTallyCard, type DeckStatsReport, type TallyCard } from './deck-tally';
import { journeyReducer, startJourney, workingDeck } from './journey';

const RAMP = 'ramp-role';
const DRAW = 'draw-role';

const targets: StatTargets = {
  source: 'commander',
  label: 'Liesa decks (102)',
  lands: 3,
  basicLands: 2,
  roles: [
    { roleId: RAMP, label: 'Ramp', target: 2 },
    { roleId: DRAW, label: 'Card advantage', target: 2 },
  ],
  curve: [0, 2, 2, 1, 0, 0, 0, 0],
  types: [],
  colourSourceCap: null,
  bracketLimits: {
    massLandDenialFromBracket: 4,
    maxExtraTurnCards: { '1': 0, '2': 2, '3': 2 },
    extraTurnLoopResults: ['Infinite turns'],
    extraTurnLoopFromBracket: 4,
    gameChangerLimits: { '1': 0, '2': 0, '3': 0 },
    categoryLimits: {},
    twoCardComboFromBracket: 1,
    gameChangerCategories: [],
  },
};

const signals: BracketSignals = {
  gameChangerCount: 0,
  gameChangerCategoryIds: {},
  massLandDenialIds: [],
  extraTurnIds: [],
  comboBracket: null,
  extraTurnLoop: false,
  powerBracket: null,
  competitiveShare: null,
  liftIds: [],
};

const bracket = { chosen: 3 as const, signals, combos: [] as DeckCombo[], overBracketAdds: new Map() };

let nextId = 1;
const card = (over: Partial<CardSummary> = {}): CardSummary => {
  const id = nextId++ as CardId;
  return {
    id,
    oracleId: `oracle-${id}` as CardSummary['oracleId'],
    name: `Card ${id}`,
    slug: `card-${id}`,
    manaCost: '{1}{G}',
    manaValue: 2,
    typeLine: 'Creature — Elf',
    colorIdentity: 'G',
    images: null,
    gameChanger: false,
    price: null,
    keywords: [],
    roles: [],
    ...over,
  };
};

const commander = card({ name: 'Commander', manaCost: '{2}{G}', manaValue: 3, typeLine: 'Legendary Creature — Elf' });
const forest = card({
  name: 'Forest',
  manaCost: '',
  manaValue: 0,
  typeLine: 'Basic Land — Forest',
  producedMana: 'G',
});
const nonbasic = card({ name: 'Ruins', manaCost: '', manaValue: 0, typeLine: 'Land' });
/** A land that is a source of the deck's colour. */
const grove = card({ name: 'Grove', manaCost: '', manaValue: 0, typeLine: 'Land', producedMana: 'G' });
const rampCard = card({ roles: [RAMP] });
const drawCard = card({ roles: [DRAW], manaValue: 3, manaCost: '{2}{G}' });
const dork = card({ manaValue: 1, manaCost: '{G}', producedMana: 'G' });
const vanilla = card({ manaValue: 1, manaCost: '{G}' });

const deck = [forest, rampCard, drawCard, dork, vanilla];
const quantity = (c: CardSummary) => (c.id === forest.id ? 3 : 1);
const base: DeckInput = {
  commanders: [commander.id],
  cards: [
    { cardId: commander.id, quantity: 1, section: 'commander' },
    ...deck.map((c) => ({ cardId: c.id, quantity: quantity(c), section: 'main' as const })),
  ],
};

const tallied = (c: CardSummary): TallyCard => toTallyCard(c, c.roles ?? []);

function tallyOf(input: DeckInput, cards: readonly CardSummary[]) {
  const byId = new Map(cards.map((c) => [c.id, c]));
  return buildTally(
    input.cards.filter((e) => e.section === 'main').map((e) => ({ card: tallied(byId.get(e.cardId)!), quantity: e.quantity })),
    [tallied(commander)],
  );
}

/** Everything a report says but its ticks: a preview's `start` is the moved deck itself. */
function graded({ stats, curve, bracket, okCount, total, level, mana }: DeckStatsReport) {
  return {
    stats: stats.map(({ key, value, target, ok, state }) => ({ key, value, target, ok, state })),
    curve: { ...curve, bars: curve.bars.map(({ manaValue, value, target, ok }) => ({ manaValue, value, target, ok })) },
    bracket,
    okCount,
    total,
    level,
    hardToCast: mana.hardToCast,
  };
}

describe("a swap's preview against the swap made", () => {
  const cases: [string, CardSummary, CardSummary][] = [
    ['a role card for one of another role', rampCard, card({ roles: [DRAW], manaValue: 4, manaCost: '{3}{G}' })],
    ['a land for a spell', nonbasic, card({ roles: [RAMP] })],
    ['a spell for a land', vanilla, card({ manaCost: '', manaValue: 0, typeLine: 'Land' })],
    ['a colour source for a card with none', grove, card({ manaCost: '', manaValue: 0, typeLine: 'Land', producedMana: 'C' })],
    ['a Game Changer in', vanilla, card({ gameChanger: true, typeLine: 'Artifact' })],
  ];

  it.each(cases)('%s', (_name, target, replacement) => {
    // A target the deck doesn't hold yet (the two lands) joins it first.
    const held = base.cards.some((e) => e.cardId === target.id);
    const input = held ? base : { ...base, cards: [...base.cards, { cardId: target.id, quantity: 1, section: 'main' as const }] };
    const cards = [...deck, nonbasic, grove, replacement];

    const before = gradeDeck(tallyOf(input, cards), targets, bracket);
    const preview = reportWithMoves(tallyOf(input, cards), targets, bracket, {}, [{ in: tallied(replacement), out: tallied(target) }]);
    const state = journeyReducer(startJourney(input), { type: 'swap', target, replacement });
    const committed = gradeDeck(tallyOf(workingDeck(state), cards), targets, bracket);

    expect(state.swaps).toHaveLength(1);
    expect(graded(preview)).toEqual(graded(committed));
    // The case moves something, or the equality would say nothing.
    expect(graded(preview)).not.toEqual(graded(before));
  });

  it('reads an ignored line the same way', () => {
    const replacement = card();
    const choices = { [RAMP]: 'ignore' as const };
    const preview = reportWithMoves(tallyOf(base, deck), targets, bracket, choices, [{ in: tallied(replacement), out: tallied(rampCard) }]);
    const state = journeyReducer(startJourney(base), { type: 'swap', target: rampCard, replacement });
    const committed = gradeDeck(tallyOf(workingDeck(state), [...deck, replacement]), targets, bracket, undefined, choices);
    expect(graded(preview)).toEqual(graded(committed));
  });
});
