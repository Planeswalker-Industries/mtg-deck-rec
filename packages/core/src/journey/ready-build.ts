import type { Bracket, BuildResult, CardId, CardSummary, DeckBudget, DeckCardEntry, DeckInput, RecContext, StatChoices } from '../contract';
import { decklistText, type DeckExportEntry } from '../parse/decklist-export';
import { placementIn, type DeckPlacement } from './app-placed';
import { withUpgrades } from './built-upgrades';
import type { JourneySwap } from './journey';
import { builtBuys } from './round-spend';

/**
 * What to build: the commanders and the bracket, and, when fitting a pasted list to the collection, the list
 * itself (to show what changed) and the cards of it the collection holds, which the build keeps.
 */
export interface BuildRequest {
  commanders: CardSummary[];
  bracket: Bracket;
  /** Bracket 5's Tournament (cEDH) switch (v49); read only at bracket 5. */
  competitive?: boolean;
  /** Cards the build keeps: the list's owned cards and its basic lands. */
  kept?: DeckCardEntry[];
  /** The list being fitted, by card: its main cards and their copies, with the cards to name and show them. */
  list?: { entries: DeckCardEntry[]; cards: ReadonlyMap<CardId, CardSummary> };
  /**
   * The player's answers for the Deck stats lines the collection couldn't fill: ignore the line, or allow buying for
   * it (the build then fills it with cards they don't own). They go into the deck tool with the deck.
   */
  choices?: StatChoices;
  /**
   * The player's budget (T091). With one the build holds unowned cards to it and fills the collection's gaps within it,
   * so the Ignore / Allow buying answers aren't asked.
   */
  budget?: DeckBudget;
  /**
   * The name and visibility the player gave the Save sheet before being sent to sign in, kept with the build so a save
   * given up there comes back as they set it.
   */
  savedAs?: { name: string; isPublic: boolean };
}

/** A deck Build made, and what it was asked with. */
export interface ReadyBuild {
  request: BuildRequest;
  context: RecContext;
  /** Set once Fix Now's cards are in, with the budget the player approved for them. */
  upgrade?: { budget: DeckBudget | null };
  result: BuildResult;
  fromCollection: boolean;
}

/** The cards a build ends with, commanders apart: every picked card once, and the basic lands by count. */
export function buildEntries(result: BuildResult): DeckCardEntry[] {
  return [
    ...result.groups.flatMap((group) => group.cards.map((c) => ({ cardId: c.card.id, quantity: 1, section: 'main' as const }))),
    ...result.basics.map((b) => ({ cardId: b.card.id, quantity: b.quantity, section: 'main' as const })),
  ];
}

/** A build's cards as a deck: its commanders and the 99 (or fewer) it ends with. */
export const builtDeckOf = (result: BuildResult): DeckInput => ({
  commanders: result.commanderKey.commanders.map((c) => c.id),
  cards: buildEntries(result),
});

/** Every card a build names, commanders included, by id. */
export function buildCards(result: BuildResult): Map<CardId, CardSummary> {
  const cards = new Map<CardId, CardSummary>();
  for (const commander of result.commanderKey.commanders) cards.set(commander.id, commander);
  for (const group of result.groups) for (const c of group.cards) cards.set(c.card.id, c.card);
  for (const basic of result.basics) cards.set(basic.card.id, basic.card);
  return cards;
}

/**
 * A build's cards by name, as the exports take them: commanders, every picked card once, basics by count. No printings: a
 * build's cards carry none.
 */
export function buildExportEntries(result: BuildResult): DeckExportEntry[] {
  const cards = buildCards(result);
  const entry = (cardId: CardId, quantity: number, commander: boolean): DeckExportEntry[] => {
    const name = cards.get(cardId)?.name;
    return name === undefined ? [] : [{ name, quantity, commander }];
  };
  return [
    ...result.commanderKey.commanders.flatMap((c) => entry(c.id, 1, true)),
    ...buildEntries(result).flatMap((c) => entry(c.cardId, c.quantity, false)),
  ];
}

/** The decklist a build makes: its commanders, every picked card once, and the basic lands by count. */
export function buildDecklist(result: BuildResult): string {
  return decklistText(buildExportEntries(result));
}

/**
 * A build's picks as the app's cards (T135), and the upgrades picked on it as the player's: kept cards were the player's
 * too, and basic lands are never marked.
 */
export const builtPlacement = (result: BuildResult, upgrades: readonly JourneySwap[] = []): DeckPlacement =>
  placementIn(
    { appPlaced: builtBuys(result).map((c) => c.id), playerChosen: upgrades.map((swap) => swap.replacement.id) },
    builtDeckOf(withUpgrades(result, upgrades)),
  );
