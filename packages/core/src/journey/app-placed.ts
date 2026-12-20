import type { CardId, CardSummary, DeckInput } from '../contract';
import { isBasicLand } from './builder';
import { workingDeck, type JourneyState } from './journey';

/**
 * What a save knows of who placed a deck's cards (T135, v54): the cards the app placed and the player never chose one
 * by one, and the cards the player chose one by one. A card in neither keeps the mark it has on the server. The field
 * names are `saveDeck`'s, so a placement spreads into a save.
 */
export interface DeckPlacement {
  appPlaced: CardId[];
  playerChosen: CardId[];
}

export const NO_PLACEMENT: DeckPlacement = { appPlaced: [], playerChosen: [] };

const isIdList = (value: unknown) => Array.isArray(value) && value.every((id) => Number.isInteger(id) && (id as number) > 0);

/** Whether a value read back from this browser's storage is a placement. */
export function isDeckPlacement(value: unknown): value is DeckPlacement {
  const v = value as Partial<Record<keyof DeckPlacement, unknown>> | null;
  return typeof v === 'object' && v !== null && isIdList(v.appPlaced) && isIdList(v.playerChosen);
}

/** The main deck's card ids. */
const mainIds = (deck: DeckInput) => new Set(deck.cards.filter((c) => c.section === 'main' && c.quantity > 0).map((c) => c.cardId));

/** Non-basic ids, once each. Basic lands are never marked: their copies are all alike, and neither list names them. */
const ids = (cards: readonly CardSummary[]) => cards.filter((c) => !isBasicLand(c)).map((c) => c.id);

/** A placement cut down to the cards of `deck`: a card that left the deck takes its mark with it. */
export function placementIn(placement: DeckPlacement, deck: DeckInput): DeckPlacement {
  const main = mainIds(deck);
  return {
    appPlaced: [...new Set(placement.appPlaced)].filter((id) => main.has(id)),
    playerChosen: [...new Set(placement.playerChosen)].filter((id) => main.has(id)),
  };
}

/**
 * Every main card the app's (T135): a deck the player took whole from the app, as `copy_deck` marks a copied deck. A
 * null deck (one that didn't parse) has none.
 */
export function appListed(deck: DeckInput | null): DeckPlacement {
  return deck ? { appPlaced: [...mainIds(deck)], playerChosen: [] } : NO_PLACEMENT;
}

/**
 * Who placed the cards of the round's deck as it stands. The app placed the built deck's picks (`bought`: Build's and
 * Fix Now's), Auto-Fix's cards, and the cards `carried` from before the round marks as the app's. The player chose
 * their Adds (combos included), Swap replacements and single Fix moves, and what `carried` says they chose. A card the
 * player chose is theirs, however the app placed it before, so a pick cut and added back is unmarked. Only cards still
 * in the deck are named.
 */
export function placementOf(state: JourneyState, carried: DeckPlacement = NO_PLACEMENT): DeckPlacement {
  const chosen = new Set([
    ...carried.playerChosen,
    ...ids(state.adds),
    ...ids(state.swaps.map((s) => s.replacement)),
    ...ids(state.fixes.filter((f) => !f.auto).map((f) => f.in)),
  ]);
  const app = [...carried.appPlaced, ...ids(state.bought), ...ids(state.fixes.filter((f) => f.auto).map((f) => f.in))];
  return placementIn({ appPlaced: app.filter((id) => !chosen.has(id)), playerChosen: [...chosen] }, workingDeck(state));
}
