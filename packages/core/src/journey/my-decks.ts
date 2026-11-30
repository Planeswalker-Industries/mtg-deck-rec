import type { SavedDeckSummary } from '../contract';

/**
 * My Decks: the caller's own decks and the other players' decks they marked built (v43), newest change first.
 *
 * A marked deck is built for the marker whatever its owner's switch says, and it is the owner's to rename, delete or
 * hide, so it carries `shared`. The owner's own list never sees the mark: it is built only from their own rows. A deck
 * in both lists (it can't be, since an owner's mark is their switch) keeps its own entry.
 */
export function myDeckList(own: SavedDeckSummary[], marked: SavedDeckSummary[]): SavedDeckSummary[] {
  const ownIds = new Set(own.map((deck) => deck.id));
  const shared = marked.filter((deck) => !ownIds.has(deck.id)).map((deck) => ({ ...deck, isBuilt: true, shared: true as const }));
  return [...own, ...shared].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}
