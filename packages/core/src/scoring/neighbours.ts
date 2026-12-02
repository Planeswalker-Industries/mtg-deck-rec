/**
 * Deck-neighbour voting: the commander's decks that share the most cards with a deck vote for the cards they run, each
 * by its similarity (session-based kNN; Jannach & Ludewig, RecSys 2017). Report-only in `eval:holdout` for now: it
 * measures how much a deck's own cards say beyond its commander's play rates, before anything is served.
 */

/**
 * Reciprocal rank fusion's constant (Cormack, Clarke & Büttcher, SIGIR 2009): large enough that the top few ranks of
 * one list can't outvote broad agreement between lists. Their paper's value, untuned.
 */
export const RRF_K = 60;

/** A set of decks (distinct card ids each) with, per card, the decks that run it. */
export interface NeighbourIndex {
  decks: readonly (readonly number[])[];
  postings: ReadonlyMap<number, readonly number[]>;
}

export function neighbourIndex(decks: readonly (readonly number[])[]): NeighbourIndex {
  const distinct = decks.map((cards) => [...new Set(cards)]);
  const postings = new Map<number, number[]>();
  distinct.forEach((cards, deck) => {
    for (const card of cards) {
      const list = postings.get(card);
      if (list) list.push(deck);
      else postings.set(card, [deck]);
    }
  });
  return { decks: distinct, postings };
}

export interface Neighbour {
  /** Index into `NeighbourIndex.decks`. */
  deck: number;
  /** Cosine similarity over card sets: shared cards / √(|query| · |deck|). */
  similarity: number;
}

/** Shared cards between `cards` and every deck of the index, one count per deck. */
function overlaps(index: NeighbourIndex, cards: readonly number[]): Int32Array {
  const counts = new Int32Array(index.decks.length);
  for (const card of new Set(cards)) for (const deck of index.postings.get(card) ?? []) counts[deck] = (counts[deck] ?? 0) + 1;
  return counts;
}

/**
 * The decks most like `query`, best first (ties by deck index), at most `limit`. With `nearDuplicateOf`, decks whose
 * Jaccard similarity to those cards reaches `jaccard` are skipped: a copy of the deck being graded would hand back the
 * cards hidden from it.
 */
export function nearestDecks(
  index: NeighbourIndex,
  query: readonly number[],
  limit: number,
  nearDuplicateOf?: { cards: readonly number[]; jaccard: number },
): Neighbour[] {
  const size = new Set(query).size;
  if (size === 0 || limit <= 0) return [];
  const shared = overlaps(index, query);
  const full = nearDuplicateOf ? overlaps(index, nearDuplicateOf.cards) : null;
  const fullSize = nearDuplicateOf ? new Set(nearDuplicateOf.cards).size : 0;
  const found: Neighbour[] = [];
  for (let deck = 0; deck < shared.length; deck++) {
    const n = shared[deck] ?? 0;
    if (n === 0) continue;
    const deckSize = index.decks[deck]?.length ?? 0;
    if (full && nearDuplicateOf) {
      const both = full[deck] ?? 0;
      if (both / (fullSize + deckSize - both) >= nearDuplicateOf.jaccard) continue;
    }
    found.push({ deck, similarity: n / Math.sqrt(size * deckSize) });
  }
  return found.sort((a, b) => b.similarity - a.similarity || a.deck - b.deck).slice(0, limit);
}

/** Cards the neighbours run, outside `taken`, by summed similarity, best first (ties by card id). */
export function neighbourVotes(index: NeighbourIndex, neighbours: readonly Neighbour[], taken: ReadonlySet<number>): number[] {
  const votes = new Map<number, number>();
  for (const { deck, similarity } of neighbours) {
    for (const card of index.decks[deck] ?? []) if (!taken.has(card)) votes.set(card, (votes.get(card) ?? 0) + similarity);
  }
  return [...votes].sort((a, b) => b[1] - a[1] || a[0] - b[0]).map(([card]) => card);
}

/** Lists fused by reciprocal rank: Σ 1 / (k + rank) over the lists holding a card, best first (ties by card id). */
export function fuseRanks(lists: readonly (readonly number[])[], k: number = RRF_K): number[] {
  const scores = new Map<number, number>();
  for (const list of lists) list.forEach((card, i) => scores.set(card, (scores.get(card) ?? 0) + 1 / (k + i + 1)));
  return [...scores].sort((a, b) => b[1] - a[1] || a[0] - b[0]).map(([card]) => card);
}
