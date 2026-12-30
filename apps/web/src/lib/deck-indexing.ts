import { COMMANDER_DECK_SIZE } from "@mtg/core/commander";
import { englishDataset, englishRecommendedTransformers, RegExpMatcher } from "obscenity";
import { parse } from "tldts";

/**
 * Decks saved before this stay out of search engines: until then the page told players that a public deck was open to
 * "anyone with the link", which is less than being listed. The new wording has to be live before this date: if the
 * release comes later, move the date with it.
 */
export const DECKS_LISTED_FROM = "2027-01-12T00:00:00Z";

/** What decides whether a saved deck's page asks search engines to list it. */
export interface ListedDeck {
  name: string;
  isPublic: boolean;
  cardCount: number;
  hasCommander: boolean;
  /** Copied from another saved deck: its page repeats that one's list. */
  isCopy: boolean;
  createdAt: string;
}

const rude = new RegExpMatcher({ ...englishDataset.build(), ...englishRecommendedTransformers });
/** An address or a handle in a name is there to advertise, or gives somebody's contact away. */
const CONTACT = /https?:|www\.|\S@\S/i;
const DOTTED = /[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)+/gu;

/**
 * A domain anywhere in the name ("example.xyz", "example.co.uk/x"). Read against the list of real endings, which is
 * what tells one from "Dr.Who" or "Vol.2".
 */
const namesSite = (name: string) =>
  (name.match(DOTTED) ?? []).some((dotted) => {
    const { domain, isIcann } = parse(dotted);
    return isIcann === true && domain !== null;
  });

/** "s p a c e d" letters joined, so spacing a word out doesn't hide it. */
const joinSpacedLetters = (name: string) => name.replace(/\b(\w)[\s._-]+(?=\w\b)/g, "$1");

/** A deck name fit for a search result. Names are typed by players, and nobody reads them first. */
export const nameFitsSearch = (name: string): boolean =>
  name.trim() !== "" && !CONTACT.test(name) && !namesSite(name) && !rude.hasMatch(name) && !rude.hasMatch(joinSpacedLetters(name));

/**
 * Only decks players saved have a page at all; the decklists behind the statistics never do. Of those, the ones listed
 * are public, finished, not a copy and decently named. The sitemap and the page's robots both ask this.
 */
export function deckListed(deck: ListedDeck): boolean {
  return (
    deck.isPublic &&
    deck.hasCommander &&
    !deck.isCopy &&
    deck.cardCount === COMMANDER_DECK_SIZE &&
    Date.parse(deck.createdAt) >= Date.parse(DECKS_LISTED_FROM) &&
    nameFitsSearch(deck.name)
  );
}
