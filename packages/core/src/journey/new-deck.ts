import type { DeckId, DeckInput } from '../contract';
import { deckKey } from './journey';

/*
 * The deck Buy and the Save sheet make from the deck tool. Its id is made here, before any save, so every save of it
 * names the same deck: pressed twice, or sent again after a lost answer, it is still one.
 */

export interface NewDeck {
  deckId: DeckId;
  /** Its commanders as one comparable value: saves of other commanders make another deck. */
  commanders: string;
  /** Set by the Save sheet (`deckKey`): only these cards go into it again, so another build never overwrites a deck that was kept. */
  onlyFor: string | null;
  /** What it is called in My decks and its code there, once a save has landed. */
  saved: { name: string; code: string } | null;
}

/**
 * Runs saves one after another, so each reads what the one before it was answered. Next sends Server Actions in turn too,
 * but not across a navigation, and closing an enlarged card is one.
 */
export function inTurns(): <T>(save: () => Promise<T>) => Promise<T> {
  let newest: Promise<unknown> = Promise.resolve();
  return (save) => {
    const run = newest.then(save);
    newest = run.catch(() => undefined);
    return run;
  };
}

export const makeDeckId = (): DeckId => crypto.randomUUID() as DeckId;

/** In any order: partners are the same pair either way round. */
const commandersKey = (deck: DeckInput) => [...deck.commanders].sort((a, b) => a - b).join(',');

/** The deck a save of these cards goes into: the one this page made before, or null when that is another deck. */
export function earlierDeck(made: NewDeck | null, deck: DeckInput): NewDeck | null {
  if (!made || made.commanders !== commandersKey(deck)) return null;
  return made.onlyFor === null || made.onlyFor === deckKey(deck) ? made : null;
}

/**
 * The same, with an id when there is none to go into. `draftId`: the id of the draft these cards are, or null when they are
 * none; asked only for a deck no save has made yet.
 */
export function newDeckFor(
  made: NewDeck | null,
  deck: DeckInput,
  draftId: () => DeckId | null = () => null,
  makeId: () => DeckId = makeDeckId,
): NewDeck {
  const earlier = earlierDeck(made, deck);
  if (earlier && (earlier.saved || earlier.onlyFor !== null)) return earlier;
  const deckId = draftId() ?? earlier?.deckId ?? makeId();
  return earlier?.deckId === deckId ? earlier : { deckId, commanders: commandersKey(deck), onlyFor: null, saved: null };
}

/** Buy's save landed. The id in the answer is the deck's from here on; an answer for a deck since replaced changes nothing. */
export const boughtDeck = (made: NewDeck | null, sent: DeckId, answer: { deckId: DeckId; name: string; code: string }): NewDeck | null =>
  made?.deckId === sent ? { ...made, deckId: answer.deckId, saved: { name: answer.name, code: answer.code } } : made;

/** A deck the Save sheet saved, or sent through sign-in to be saved (`saved` null): it takes only these cards again. */
export const keptDeck = (deck: DeckInput, deckId: DeckId, saved: NewDeck['saved']): NewDeck => ({
  deckId,
  commanders: commandersKey(deck),
  onlyFor: deckKey(deck),
  saved,
});
