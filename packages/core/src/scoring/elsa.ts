/**
 * ELSA (Vančura et al., "Scalable Linear Shallow Autoencoder for Collaborative Filtering", RecSys 2022): EASE's item-item
 * model in low rank, B = AAᵀ − I with A's rows (one per card, `rank` numbers each) at unit length, so B's diagonal is 0.
 * One global model over every card, the commanders' own cards among them, fitted offline on the base decks
 * (`X:/mtg_proj/tools/elsa_fit.py`). A deck's score for card j is Σ_{i in deck} a_i · a_j, less a_j · a_j = 1 when j is in
 * the deck itself.
 *
 * Measured in eval:ranker (T125); nothing serves it.
 */

export interface ElsaModel {
  rank: number;
  /** Card id → row of `embeddings`. */
  index: Map<number, number>;
  /** One unit-length row of `rank` numbers per card, row-major. */
  embeddings: Float32Array;
  /** The mean row: a deck's mean score over every card of the model is its vector · this. */
  centre: Float64Array;
}

/** The model from fitted rows, each normalised to unit length (a zero row stays zero). */
export function elsaModel(items: readonly number[], embeddings: Float32Array, rank: number): ElsaModel {
  if (embeddings.length !== items.length * rank)
    throw new Error(`ELSA: ${embeddings.length} numbers for ${items.length} cards of rank ${rank}.`);
  const rows = Float32Array.from(embeddings);
  const centre = new Float64Array(rank);
  items.forEach((_, r) => {
    let norm = 0;
    for (let k = 0; k < rank; k++) norm += rows[r * rank + k]! ** 2;
    const scale = norm > 0 ? 1 / Math.sqrt(norm) : 0;
    for (let k = 0; k < rank; k++) {
      rows[r * rank + k]! *= scale;
      centre[k]! += rows[r * rank + k]! / items.length;
    }
  });
  return { rank, index: new Map(items.map((id, r) => [id, r])), embeddings: rows, centre };
}

/** Σ a_i over the deck's cards the model knows, each card once. */
export function elsaDeckVector(model: ElsaModel, cards: readonly number[]): Float64Array {
  const { rank, index, embeddings } = model;
  const sum = new Float64Array(rank);
  for (const id of new Set(cards)) {
    const r = index.get(id);
    if (r === undefined) continue;
    for (let k = 0; k < rank; k++) sum[k]! += embeddings[r * rank + k]!;
  }
  return sum;
}

/** The deck's score for a card, or null for a card the model doesn't know; `inDeck` takes the card's own term out. */
export function elsaScore(model: ElsaModel, deck: Float64Array, cardId: number, inDeck = false): number | null {
  const r = model.index.get(cardId);
  if (r === undefined) return null;
  const { rank, embeddings } = model;
  let dot = 0;
  for (let k = 0; k < rank; k++) dot += deck[k]! * embeddings[r * rank + k]!;
  return inDeck ? dot - 1 : dot;
}

/** The input a card outside the model gets: the deck's mean score over every card of the model (EASE's rule too). */
export function elsaNeutral(model: ElsaModel, deck: Float64Array): number {
  let dot = 0;
  for (let k = 0; k < model.rank; k++) dot += deck[k]! * model.centre[k]!;
  return dot;
}
