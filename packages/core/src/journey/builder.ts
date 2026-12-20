import type { CardId, CardSummary, DeckCardEntry, DeckInput, DeckPrinting, PrintingId } from '../contract';

/**
 * Deck edits for the deckbuilder, as pure functions over a DeckInput. Commanders live in both places a DeckInput keeps
 * them, `commanders` and a 'commander' entry in `cards`, so every edit keeps the two in step.
 */

/** A Commander deck leads with one commander, or two when they partner. */
export const MAX_COMMANDERS = 2;

/** Basic lands (snow ones included) are the cards a Commander deck may run more than one of. */
export function isBasicLand(card: Pick<CardSummary, 'typeLine'>): boolean {
  const front = card.typeLine.split(' // ')[0] ?? card.typeLine;
  return /\bBasic\b/.test(front) && /\bLand\b/.test(front);
}

const mainCopies = (deck: DeckInput, cardId: CardId) =>
  deck.cards.filter((c) => c.section === 'main' && c.cardId === cardId).reduce((n, c) => n + c.quantity, 0);

function withMain(deck: DeckInput, cardId: CardId, quantity: number): DeckInput {
  const others = deck.cards.filter((c) => !(c.section === 'main' && c.cardId === cardId));
  const entry: DeckCardEntry[] = quantity > 0 ? [{ cardId, quantity, section: 'main' }] : [];
  return { commanders: [...deck.commanders], cards: [...others, ...entry] };
}

/** The deck's companion, kept beside the 100 as one `companion` entry; undefined when it has none. */
export function companionOf(deck: DeckInput): CardId | undefined {
  return deck.cards.find((c) => c.section === 'companion')?.cardId;
}

/** How many copies of a card the deck has, commanders and the companion included. */
export function copiesOf(deck: DeckInput, cardId: CardId): number {
  return mainCopies(deck, cardId) + (deck.commanders.includes(cardId) ? 1 : 0) + (companionOf(deck) === cardId ? 1 : 0);
}

/** Whether one more copy may go in: any basic land, anything else only when the deck doesn't have it yet. */
export function canAdd(deck: DeckInput, card: Pick<CardSummary, 'id' | 'typeLine'>): boolean {
  return isBasicLand(card) || copiesOf(deck, card.id) === 0;
}

/** One more copy in the main deck, when the singleton rule allows it; otherwise the deck unchanged. */
export function addCard(deck: DeckInput, card: Pick<CardSummary, 'id' | 'typeLine'>): DeckInput {
  if (!canAdd(deck, card)) return deck;
  return withMain(deck, card.id, mainCopies(deck, card.id) + 1);
}

/** Sets a main-deck card's copies; 0 takes it out. More than one only for basic lands. */
export function setQuantity(deck: DeckInput, card: Pick<CardSummary, 'id' | 'typeLine'>, quantity: number): DeckInput {
  const allowed = isBasicLand(card) ? Math.max(0, Math.floor(quantity)) : Math.min(1, Math.max(0, Math.floor(quantity)));
  return withMain(deck, card.id, allowed);
}

/** Takes a card out entirely, as a commander or from the main deck. */
export function removeCard(deck: DeckInput, cardId: CardId): DeckInput {
  return {
    commanders: deck.commanders.filter((id) => id !== cardId),
    cards: deck.cards.filter((c) => c.cardId !== cardId),
  };
}

/**
 * Makes a card a commander. `mode` 'replace' makes it the only one, sending the old commanders into the main deck so
 * nothing is lost; 'partner' adds it beside a single current commander. A card already in the main deck moves up.
 */
export function makeCommander(deck: DeckInput, card: Pick<CardSummary, 'id'>, mode: 'replace' | 'partner'): DeckInput {
  if (deck.commanders.includes(card.id)) return deck;
  if (mode === 'partner' && deck.commanders.length >= MAX_COMMANDERS) return deck;
  const without = withMain(removeCompanionCard(deck, card.id), card.id, 0);
  const keep = mode === 'partner' ? without.commanders : [];
  const demoted = mode === 'replace' ? without.commanders : [];
  const cards = without.cards.filter((c) => c.section !== 'commander' || keep.includes(c.cardId));
  const next: DeckInput = {
    commanders: [...keep, card.id],
    cards: [...cards, { cardId: card.id, quantity: 1, section: 'commander' }],
  };
  return demoted.reduce((d, id) => withMain(d, id, mainCopies(d, id) + 1), next);
}

const removeCompanionCard = (deck: DeckInput, cardId: CardId): DeckInput => (companionOf(deck) === cardId ? removeCompanion(deck) : deck);

/**
 * Makes a card the deck's companion, beside the 100: it replaces an earlier companion, and a card in the 99 moves out
 * of it. A commander can't also be the companion. Whether the card is a companion at all is validation's call.
 */
export function setCompanion(deck: DeckInput, card: Pick<CardSummary, 'id'>): DeckInput {
  if (deck.commanders.includes(card.id) || companionOf(deck) === card.id) return deck;
  const without = withMain(removeCompanion(deck), card.id, 0);
  return { commanders: without.commanders, cards: [...without.cards, { cardId: card.id, quantity: 1, section: 'companion' }] };
}

/** Takes the companion out; the 99 and the commanders stay as they are. */
export function removeCompanion(deck: DeckInput): DeckInput {
  if (companionOf(deck) === undefined) return deck;
  return { commanders: [...deck.commanders], cards: deck.cards.filter((c) => c.section !== 'companion') };
}

/** Replaces one copy of a main-deck card with another card, as a swap from the replacement sheet does. */
export function swapCard(
  deck: DeckInput,
  target: Pick<CardSummary, 'id' | 'typeLine'>,
  replacement: Pick<CardSummary, 'id' | 'typeLine'>,
): DeckInput {
  if (mainCopies(deck, target.id) === 0 || !canAdd(deck, replacement)) return deck;
  return addCard(setQuantity(deck, target, mainCopies(deck, target.id) - 1), replacement);
}

/** One row of a deck as save_deck stores it: the commanders, the companion and the 99, nothing from other boards. */
export type DeckSaveRow = {
  cardId: CardId;
  quantity: number;
  section: 'commander' | 'companion' | 'main';
  /** v51: the printing the list names, null for none; absent when the save doesn't know the list's printings. */
  printingId?: PrintingId | null;
  /** v54: whether the app placed this card; absent when the save doesn't know, and save_deck keeps the stored flag. */
  appPlaced?: boolean;
};

/** A stored `deck_cards.section` read back as a deck section; anything unknown is the main deck. */
export function savedSection(section: string): DeckSaveRow['section'] {
  return section === 'commander' || section === 'companion' ? section : 'main';
}

/**
 * Flattens a DeckInput into one row per card and section, the rows save_deck expects. A commander sits in both
 * `commanders` and `cards`, and save_deck writes all rows in one upsert that fails when a key repeats, so each
 * commander must come out once. Repeated main entries add up. A deck keeps one companion (the first), one copy, as
 * save_deck does. Sideboard and maybeboard are left out.
 *
 * With `printings` (the list's, v51), every row carries its card's listed printing or null, which tells save_deck the
 * list names none; without, rows carry no printing and save_deck keeps the stored ones. A card in `placement.app` (v54)
 * is marked placed by the app and one in `placement.player` unmarked (save_deck marks main cards only); any other row
 * carries no flag, and save_deck keeps the stored one.
 */
export function deckSaveRows(
  deck: DeckInput,
  printings?: readonly DeckPrinting[],
  placement: { app?: readonly CardId[] | undefined; player?: readonly CardId[] | undefined } = {},
): DeckSaveRow[] {
  const rows = new Map<string, DeckSaveRow>();
  const put = (cardId: CardId, section: DeckSaveRow['section'], quantity: number) => {
    const key = `${section}:${cardId}`;
    const existing = rows.get(key);
    if (section === 'main') rows.set(key, { cardId, quantity: (existing?.quantity ?? 0) + quantity, section });
    else rows.set(key, { cardId, quantity: 1, section });
  };
  for (const cardId of deck.commanders) put(cardId, 'commander', 1);
  const companion = deck.cards.find((c) => c.section === 'companion');
  if (companion) put(companion.cardId, 'companion', 1);
  for (const c of deck.cards) {
    if (c.section === 'commander' || c.section === 'main') put(c.cardId, c.section, c.quantity);
  }
  const listed = printings && new Map(printings.map((p) => [p.cardId, p.printingId]));
  const app = new Set(placement.app);
  const player = new Set(placement.player);
  return [...rows.values()].map((row) => {
    const known = row.section === 'main' && (app.has(row.cardId) || player.has(row.cardId));
    return {
      ...row,
      ...(listed ? { printingId: listed.get(row.cardId) ?? null } : {}),
      ...(known ? { appPlaced: app.has(row.cardId) } : {}),
    };
  });
}
