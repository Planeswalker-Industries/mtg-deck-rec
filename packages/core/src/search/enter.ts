/**
 * What Enter does in the header search (owner, 2026-12-26). A search with codes always opens its results. A name
 * opens a build only when it is the name of the first card found and that card can be the commander; a card's whole
 * name, or the only card found, opens its page; anything else opens the results.
 */

import type { CardId, CardSummary } from '../contract';
import { normalizeName } from '../parse/normalize';
import { parseSearch } from './query';

/** A name shorter than this isn't searched, so Enter has nothing to act on. */
const MIN_NAME_CHARS = 2;

export type EnterTarget = { kind: 'results' } | { kind: 'card'; card: CardSummary } | { kind: 'build'; card: CardSummary };

/** A name as two typings of it compare: no accents or case, no Alchemy "A-", no leading "The". */
const plain = (name: string): string => normalizeName(name).replace(/^a-/, '').replace(/^the /, '');

const frontFace = (name: string): string => name.split(' // ')[0] ?? name;

/** The card's whole name, or its front face's. */
export function isCardName(text: string, name: string): boolean {
  const typed = plain(text);
  return typed === plain(name) || typed === plain(frontFace(name));
}

/** The name, or the part before its comma: "Krenko" names Krenko, Mob Boss. */
export function isCommanderName(text: string, name: string): boolean {
  return isCardName(text, name) || plain(text) === plain(frontFace(name).split(',')[0] ?? name);
}

/**
 * A list in its own order with the cards a typed name points at moved ahead of it: the card of that exact name, then
 * the cards among `found` whose names start with it, by name. `found` is a search ranked by match, which holds them.
 */
export function nameFirst(text: string, found: readonly CardSummary[], rest: readonly CardSummary[]): CardSummary[] {
  const start = normalizeName(text.trim());
  const exact = (card: CardSummary) => Number(isCardName(text, card.name));
  const leading = new Map(
    found.filter((card) => exact(card) === 1 || normalizeName(card.name).startsWith(start)).map((card) => [card.id, card]),
  );
  const first = [...leading.values()].sort((a, b) => exact(b) - exact(a) || a.name.localeCompare(b.name));
  return [...first, ...rest.filter((card) => !leading.has(card.id))];
}

/**
 * Where Enter goes, with no suggestion picked by hand. `buildable` is the first suggestion's id when a commander search
 * for the same text finds it: legal, able to lead a deck, and not a Background.
 */
export function enterTarget(text: string, suggestions: readonly CardSummary[], buildable: CardId | null): EnterTarget {
  const typed = text.trim();
  const first = suggestions[0];
  if (typed.length < MIN_NAME_CHARS || !first || parseSearch(typed).kind === 'query') return { kind: 'results' };
  if (first.id === buildable && isCommanderName(typed, first.name)) return { kind: 'build', card: first };
  if (isCardName(typed, first.name) || suggestions.length === 1) return { kind: 'card', card: first };
  return { kind: 'results' };
}
