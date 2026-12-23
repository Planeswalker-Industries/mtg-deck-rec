import type { CardSummary } from './cards';

/** A card with the number of the commander's decks that play it. */
export interface PlayedCard {
  card: CardSummary;
  decksWith: number;
}

/** A commander the player owns, or a pair, and what their collection holds for it (v59): deck counts, not a build. */
export interface CommanderMatch {
  /** The commander page's slug, which `/build?commander=` takes. */
  slug: string;
  /** One commander, or both of a pair. */
  commanders: CardSummary[];
  /** The commander's decks these numbers come from. */
  deckCount: number;
  /** Whether the collection holds clearly more of this commander's cards than chance would give it. */
  standsOut: boolean;
  /** Nonland cards in an average deck of the commander's, and how many of those the player owns, in whole cards. */
  averageDeck: { owned: number; cards: number };
  /** Owned cards the commander's decks play most above other decks, best first. */
  signature: PlayedCard[];
  /** The cards its decks play most that the player doesn't own. Optional extras: a build from the collection doesn't need them. */
  popularMissing: PlayedCard[];
  /** Roles the player owns fewer cards for than an average deck of the commander's runs, in whole cards. */
  shortRoles: { roleId: string; label: string; owned: number; average: number }[];
}

export interface DiscoverResult {
  /** Best first: those that stand out, then the closest of the rest. */
  matches: CommanderMatch[];
  /** Commanders the signed-in player has a saved deck for, in the same order. Never in `matches`. */
  built: CommanderMatch[];
  /** Commanders the player owns with enough decks to judge; a pair counts as one. */
  considered: number;
}
