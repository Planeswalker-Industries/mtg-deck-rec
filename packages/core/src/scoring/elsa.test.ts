import { describe, expect, it } from 'vitest';
import { elsaDeckVector, elsaModel, elsaNeutral, elsaScore } from './elsa';

// Three cards in rank 2: 1 and 2 point the same way, 3 at right angles to both.
const model = elsaModel([1, 2, 3], Float32Array.from([2, 0, 3, 0, 0, 5]), 2);

describe('elsaModel', () => {
  it('normalises every row to unit length', () => {
    for (let r = 0; r < 3; r++) expect(Math.hypot(model.embeddings[r * 2]!, model.embeddings[r * 2 + 1]!)).toBeCloseTo(1, 6);
  });

  it('refuses rows that do not match the cards', () => {
    expect(() => elsaModel([1, 2], Float32Array.from([1, 0, 0]), 2)).toThrow();
  });
});

describe('elsaScore', () => {
  it("sums the deck cards' dot products with the card", () => {
    const deck = elsaDeckVector(model, [1]);
    expect(elsaScore(model, deck, 2)).toBeCloseTo(1, 6);
    expect(elsaScore(model, deck, 3)).toBeCloseTo(0, 6);
  });

  it("takes a deck card's own term out: the zero diagonal", () => {
    const deck = elsaDeckVector(model, [1, 3]);
    expect(elsaScore(model, deck, 1, true)).toBeCloseTo(0, 6);
    expect(elsaScore(model, deck, 2)).toBeCloseTo(1, 6);
  });

  it('counts a card once and ignores cards it does not know', () => {
    const deck = elsaDeckVector(model, [1, 1, 99]);
    expect(elsaScore(model, deck, 2)).toBeCloseTo(1, 6);
    expect(elsaScore(model, deck, 99)).toBeNull();
  });
});

describe('elsaNeutral', () => {
  it("is the deck's mean score over every card of the model", () => {
    const deck = elsaDeckVector(model, [1, 3]);
    const scores = [1, 2, 3].map((id) => elsaScore(model, deck, id)!);
    expect(elsaNeutral(model, deck)).toBeCloseTo((scores[0]! + scores[1]! + scores[2]!) / 3, 6);
  });
});
