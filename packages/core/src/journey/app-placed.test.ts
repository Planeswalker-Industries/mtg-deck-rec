import { describe, expect, it } from 'vitest';
import type { CardId, CardSummary, DeckInput } from '../contract';
import { NO_PLACEMENT, appListed, isDeckPlacement, placementIn, placementOf } from './app-placed';
import { journeyReducer, startJourney, type JourneyAction, type JourneyState } from './journey';

const card = (id: number, typeLine = 'Creature — Bear'): CardSummary => ({
  id: id as CardId,
  oracleId: `oracle-${id}` as CardSummary['oracleId'],
  name: `Card ${id}`,
  slug: `card-${id}`,
  manaCost: '',
  manaValue: 2,
  typeLine,
  colorIdentity: 'G',
  images: null,
  gameChanger: false,
  price: null,
  keywords: [],
});

const COMMANDER = 1 as CardId;
const FOREST = card(50, 'Basic Land — Forest');
/** Cards 10 and 11 the player brought; 12 to 14 the build picked. */
const KEPT = [card(10), card(11)];
const PICKS = [card(12), card(13), card(14)];
const deck: DeckInput = {
  commanders: [COMMANDER],
  cards: [
    { cardId: COMMANDER, quantity: 1, section: 'commander' },
    ...[...KEPT, ...PICKS].map((c) => ({ cardId: c.id, quantity: 1, section: 'main' as const })),
    { cardId: FOREST.id, quantity: 5, section: 'main' },
  ],
};

const play = (state: JourneyState, ...actions: JourneyAction[]) => actions.reduce(journeyReducer, state);
const sorted = (ids: readonly CardId[]) => [...ids].sort((a, b) => a - b);
const placed = (state: JourneyState, carried = NO_PLACEMENT) => {
  const p = placementOf(state, carried);
  return { app: sorted(p.appPlaced), player: sorted(p.playerChosen) };
};

describe('placementOf', () => {
  it('marks every pick of a build saved untouched, and nothing the player brought', () => {
    expect(placed(startJourney(deck, PICKS))).toEqual({ app: [12, 13, 14], player: [] });
  });

  it("unmarks a pick the player swapped out, and names the replacement as the player's", () => {
    const state = play(startJourney(deck, PICKS), { type: 'swap', target: card(12), replacement: card(20) });
    expect(placed(state)).toEqual({ app: [13, 14], player: [20] });
  });

  it("names a pick the player cut and added back as the player's", () => {
    const state = play(startJourney(deck, PICKS), { type: 'cut', card: card(12) }, { type: 'add', card: card(12) });
    expect(placed(state)).toEqual({ app: [13, 14], player: [12] });
  });

  it('drops a pick cut from the deck', () => {
    expect(placed(play(startJourney(deck, PICKS), { type: 'cut', card: card(13) }))).toEqual({ app: [12, 14], player: [] });
  });

  it("marks Auto-Fix's cards and leaves a single Fix move the player's", () => {
    const state = play(
      startJourney(deck),
      { type: 'fix', move: { line: 'ramp', in: card(21), out: card(10), auto: true } },
      { type: 'fix', move: { line: 'draw', in: card(22), out: card(11) } },
    );
    expect(placed(state)).toEqual({ app: [21], player: [22] });
  });

  it("names nothing of a pasted deck without a build, and the Adds and combos as the player's", () => {
    expect(placed(startJourney(deck))).toEqual({ app: [], player: [] });
    expect(placed(play(startJourney(deck), { type: 'add', card: card(30) }))).toEqual({ app: [], player: [30] });
  });

  it('never names a basic land', () => {
    const state = play(
      startJourney(deck, [FOREST, ...PICKS]),
      { type: 'add', card: FOREST },
      { type: 'fix', move: { line: 'basicLands', in: FOREST, out: card(10), auto: true } },
    );
    expect(placed(state)).toEqual({ app: [12, 13, 14], player: [] });
  });

  it("carries the marks from before the round, the player's choices first, for the cards still there", () => {
    const carried = { appPlaced: [10, 11, 12] as CardId[], playerChosen: [11, 40] as CardId[] };
    const state = play(startJourney(deck), { type: 'swap', target: card(10), replacement: card(20) });
    expect(placed(state, carried)).toEqual({ app: [12], player: [11, 20] });
  });
});

describe('placementIn', () => {
  it('keeps only the cards of the deck', () => {
    const p = placementIn({ appPlaced: [12, 12, 99] as CardId[], playerChosen: [10, 98] as CardId[] }, deck);
    expect(p).toEqual({ appPlaced: [12], playerChosen: [10] });
  });
});

describe('isDeckPlacement', () => {
  it('takes two lists of card ids and nothing else', () => {
    expect(isDeckPlacement({ appPlaced: [12], playerChosen: [] })).toBe(true);
    expect(isDeckPlacement({ appPlaced: ['12'], playerChosen: [] })).toBe(false);
    expect(isDeckPlacement({ appPlaced: [12] })).toBe(false);
    expect(isDeckPlacement(null)).toBe(false);
  });
});

describe('appListed', () => {
  it("marks every main card of a deck taken whole, and none of a deck that didn't parse", () => {
    expect(sorted(appListed(deck).appPlaced)).toEqual(sorted([...KEPT, ...PICKS, FOREST].map((c) => c.id)));
    expect(appListed(deck).playerChosen).toEqual([]);
    expect(appListed(null)).toEqual(NO_PLACEMENT);
  });
});
