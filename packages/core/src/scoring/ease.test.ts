import { describe, expect, it } from 'vitest';
import {
  colourIdentityDecks,
  easeDeckScores,
  easeGram,
  easeModelOf,
  easeScores,
  easeTracker,
  fitEase,
  invertSpdInPlace,
  neutralEaseScore,
  quantileEaseScore,
  prunedEaseScores,
} from './ease';

const OPTIONS = { lambdaShare: 0.5, minSupport: 1, maxItems: 100 };

describe('invertSpdInPlace', () => {
  it('inverts a symmetric positive definite matrix', () => {
    const m = [4, 1, 2, 1, 3, 0.5, 2, 0.5, 5];
    const a = Float64Array.from(m);
    invertSpdInPlace(a, 3);
    for (let i = 0; i < 3; i++)
      for (let j = 0; j < 3; j++) {
        let s = 0;
        for (let k = 0; k < 3; k++) s += m[i * 3 + k]! * a[k * 3 + j]!;
        expect(s).toBeCloseTo(i === j ? 1 : 0, 10);
      }
  });
});

describe('easeScores', () => {
  const decks = [
    [1, 2, 3, 4],
    [1, 2, 3, 5],
    [1, 2, 6],
    [2, 3, 4, 6],
    [1, 4, 5, 6],
    [3, 4, 5],
  ];

  it('scores cards that co-occur with the deck above cards that do not', () => {
    const model = fitEase(decks, OPTIONS)!;
    const s = easeScores(model, [1, 2]);
    expect(s.has(1)).toBe(false);
    expect(s.get(3)!).toBeGreaterThan(s.get(5)!);
  });

  it('downdating a deck matches refitting without it', () => {
    // The ridge is a share of the deck count, so refit with the same λ the full model used.
    const lambdaShare = (OPTIONS.lambdaShare * decks.length) / (decks.length - 1);
    const without = fitEase(decks.slice(1), { ...OPTIONS, lambdaShare })!;
    const full = fitEase(decks, OPTIONS)!;
    const visible = [2, 3];
    const refit = easeScores(without, visible);
    const downdated = easeScores(full, visible, [decks[0]!]);
    for (const [id, v] of refit) expect(downdated.get(id)!).toBeCloseTo(v, 10);
  });

  it('downdates two decks in turn', () => {
    const lambdaShare = (OPTIONS.lambdaShare * decks.length) / (decks.length - 2);
    const without = fitEase(decks.slice(2), { ...OPTIONS, lambdaShare })!;
    const full = fitEase(decks, OPTIONS)!;
    const refit = easeScores(without, [4]);
    const downdated = easeScores(full, [4], [decks[0]!, decks[1]!]);
    for (const [id, v] of refit) expect(downdated.get(id)!).toBeCloseTo(v, 10);
  });
});

describe('easeScores downdate of a near copy', () => {
  const decks = [
    [1, 2, 3, 4],
    [1, 2, 3, 5],
    [1, 2, 6],
    [2, 3, 4, 6],
    [1, 4, 5, 6],
    [3, 4, 5],
    [1, 3, 6],
  ];
  // A ridge of 1.5 per deck keeps XᵀX + λI well conditioned on seven decks.
  const options = { lambdaShare: 1.5, minSupport: 1, maxItems: 100 };

  it('scores a deck with its near copy removed as a fit without that copy does', () => {
    const copy = decks[2]!;
    const lambdaShare = (options.lambdaShare * decks.length) / (decks.length - 1);
    const without = fitEase(
      decks.filter((d) => d !== copy),
      { ...options, lambdaShare },
    )!;
    const full = fitEase(decks, options)!;
    const refit = easeScores(without, [1, 6]);
    const downdated = easeScores(full, [1, 6], [copy]);
    expect(downdated.size).toBe(refit.size);
    for (const [id, v] of refit) expect(Math.abs(downdated.get(id)! - v)).toBeLessThan(1e-9);
  });
});

describe('the zero diagonal', () => {
  it('never lets a card weigh on its own score', () => {
    const decks = [
      [1, 2],
      [1, 2, 3],
      [1, 3],
      [2, 3],
    ];
    const model = fitEase(decks, { lambdaShare: 1, minSupport: 1, maxItems: 100 })!;
    const { n, p, index } = model;
    const at = (id: number) => index.get(id)!;
    // B_ij = -P_ij / P_jj for i != j and B_jj = 0: a score is the sum of B_ij over the deck's other cards only.
    const j = at(3);
    const fromOne = easeScores(model, [1]).get(3)!;
    expect(fromOne).toBeCloseTo(-p[at(1) * n + j]! / p[j * n + j]!, 12);
    const fromTwo = easeScores(model, [1, 2]).get(3)!;
    // A held card j is never scored, so no B_jj enters.
    expect(fromTwo).toBeCloseTo((-p[at(1) * n + j]! - p[at(2) * n + j]!) / p[j * n + j]!, 12);
    expect(easeScores(model, [1, 3]).has(3)).toBe(false);
  });
});

describe('fitEase vocabulary', () => {
  const decks = [
    [1, 2, 3],
    [1, 2, 4],
    [1, 2, 5],
    [1, 3],
    [1, 9],
  ];

  it('keeps the most-supported cards under maxItems', () => {
    const model = fitEase(decks, { lambdaShare: 0.5, minSupport: 1, maxItems: 3 })!;
    expect([...model.items]).toEqual([1, 2, 3]);
    expect(model.n).toBe(3);
  });

  it('drops cards under minSupport', () => {
    const model = fitEase(decks, { lambdaShare: 0.5, minSupport: 2, maxItems: 100 })!;
    expect([...model.items].sort()).toEqual([1, 2, 3]);
    expect(model.index.has(9)).toBe(false);
  });
});

describe('the colour-identity fallback', () => {
  // Identity bitmasks: white 1, blue 2.
  const WHITE = 1;
  const AZORIUS = 3;
  const decks = [
    { identity: AZORIUS, cards: [1, 2, 3] },
    { identity: AZORIUS, cards: [1, 2, 4] },
    { identity: AZORIUS, cards: [2, 3, 4] },
    { identity: WHITE, cards: [1, 7, 8] },
    { identity: WHITE, cards: [7, 8, 9] },
  ];

  it('pools only the decks of exactly that identity', () => {
    expect(colourIdentityDecks(decks, AZORIUS).map((d) => d.cards)).toEqual([
      [1, 2, 3],
      [1, 2, 4],
      [2, 3, 4],
    ]);
  });

  it('scores a thin commander from its colours, never from cards only other colours play', () => {
    const model = fitEase(
      colourIdentityDecks(decks, AZORIUS).map((d) => d.cards),
      OPTIONS,
    )!;
    const scores = easeScores(model, [1, 2]);
    expect([...scores.keys()].sort()).toEqual([3, 4]);
    expect(scores.has(7)).toBe(false);
  });
});

describe('easeGram', () => {
  it('inverted, gives the model fitEase fits', () => {
    const decks = [
      [1, 2, 3],
      [1, 2],
      [2, 3, 4],
      [1, 4],
    ];
    const gram = easeGram(decks, OPTIONS)!;
    invertSpdInPlace(gram.g, gram.n);
    const model = easeModelOf(gram, gram.g);
    const fitted = fitEase(decks, OPTIONS)!;
    expect([...model.items]).toEqual([...fitted.items]);
    for (let i = 0; i < model.p.length; i++) expect(model.p[i]!).toBeCloseTo(fitted.p[i]!, 12);
  });
});

describe('prunedEaseScores', () => {
  const decks = [
    [1, 2, 3, 4],
    [1, 2, 3, 5],
    [1, 2, 6],
    [2, 3, 4, 6],
    [1, 4, 5, 6],
    [3, 4, 5],
    [1, 3, 6],
  ];
  const options = { lambdaShare: 1.5, minSupport: 1, maxItems: 100 };

  it('keeping every link gives the full scores, near copy removed or not', () => {
    const model = fitEase(decks, options)!;
    for (const removed of [[], [decks[2]!]]) {
      const full = easeScores(model, [1, 6], removed);
      const pruned = prunedEaseScores(model, [1, 6], [model.n - 1], removed).get(model.n - 1)!;
      expect(pruned.size).toBe(full.size);
      for (const [id, v] of full) expect(pruned.get(id)!).toBeCloseTo(v, 12);
    }
  });

  it("keeps only each deck card's strongest links, the deck's own cards counted among them", () => {
    const model = fitEase(decks, options)!;
    const { n, p, index, items } = model;
    const one = prunedEaseScores(model, [1], [1]).get(1)!;
    // Card 1's single strongest link by |B_1j|, over every other card.
    const i = index.get(1)!;
    let best = -1;
    for (let j = 0; j < n; j++)
      if (j !== i && (best === -1 || Math.abs(p[i * n + j]! / p[j * n + j]!) > Math.abs(p[i * n + best]! / p[best * n + best]!))) best = j;
    for (const [id, v] of one) expect(v).toBeCloseTo(id === items[best] ? -p[i * n + best]! / p[best * n + best]! : 0, 12);
  });

  it('gives one map per size, every card outside the deck in each', () => {
    const model = fitEase(decks, options)!;
    const both = prunedEaseScores(model, [1, 2], [1, 3]);
    expect([...both.keys()]).toEqual([1, 3]);
    for (const scores of both.values()) expect([...scores.keys()].sort()).toEqual([3, 4, 5, 6]);
  });
});

describe('neutralEaseScore', () => {
  it("is the mean of the deck's scores, 0 with none", () => {
    expect(
      neutralEaseScore(
        new Map([
          [1, 0.2],
          [2, -0.4],
          [3, 0.5],
        ]),
      ),
    ).toBeCloseTo(0.1, 12);
    expect(neutralEaseScore(new Map())).toBe(0);
  });
});

describe('quantileEaseScore', () => {
  const scores = new Map([
    [1, 0.1],
    [2, 0.2],
    [3, 0.3],
    [4, 0.4],
    [5, 0.5],
  ]);
  it("reads the quantile of the candidates' scores, interpolated, skipping cards outside the model", () => {
    expect(quantileEaseScore(scores, [1, 2, 3, 4, 5, 99], 0.75)).toBeCloseTo(0.4, 12);
    expect(quantileEaseScore(scores, [1, 2, 3, 4, 5], 0.9)).toBeCloseTo(0.46, 12);
    expect(quantileEaseScore(scores, [5, 1], 0.5)).toBeCloseTo(0.3, 12);
  });
  it('falls back to the mean over the model when no candidate is in it', () => {
    expect(quantileEaseScore(scores, [98, 99], 0.9)).toBeCloseTo(neutralEaseScore(scores), 12);
  });
});

describe('easeDeckScores (leave-one-out, for cuts)', () => {
  const decks = [
    [1, 2, 3, 4],
    [1, 2, 3, 5],
    [1, 2, 6],
    [2, 3, 4, 6],
    [1, 4, 5, 6],
    [3, 4, 5],
    [1, 2, 3, 6],
  ];
  const model = fitEase(decks, OPTIONS)!;

  it("scores each deck card from the rest of the deck only, as if the card weren't in it", () => {
    const deck = [1, 2, 3, 5];
    const scores = easeDeckScores(model, deck);
    expect([...scores.keys()].sort()).toEqual(deck);
    for (const card of deck) {
      const rest = deck.filter((id) => id !== card);
      expect(scores.get(card)!).toBeCloseTo(easeScores(model, rest).get(card)!, 12);
    }
  });

  it('downdates near copies first, as the add scores do', () => {
    const deck = [1, 2, 4, 6];
    const removed = [decks[0]!, decks[2]!];
    const scores = easeDeckScores(model, deck, removed);
    for (const card of deck) {
      const rest = deck.filter((id) => id !== card);
      expect(scores.get(card)!).toBeCloseTo(easeScores(model, rest, removed).get(card)!, 12);
    }
  });

  it('leaves out cards outside the model, and ranks the odd card out lowest', () => {
    const scores = easeDeckScores(model, [1, 2, 3, 5, 99]);
    expect(scores.has(99)).toBe(false);
    // 5 is in two of the seven decks, and only once with 1, 2 and 3 together.
    expect(Math.min(...scores.values())).toBe(scores.get(5));
  });
});

describe('easeTracker (a build that grows)', () => {
  const decks = [
    [1, 2, 3, 4],
    [1, 2, 3, 5],
    [1, 2, 6],
    [2, 3, 4, 6],
    [1, 4, 5, 6],
    [3, 4, 5],
    [1, 2, 3, 6],
  ];
  const model = fitEase(decks, OPTIONS)!;

  it('has no score before the deck holds a card of the model: the first pick gets none', () => {
    const tracker = easeTracker(model);
    expect(tracker.score(1)).toBeNull();
    tracker.add(99);
    expect(tracker.score(1)).toBeNull();
    expect(tracker.score(99)).toBeNull();
  });

  it('after each pick, scores every card as easeScores does on the deck so far, near copies downdated', () => {
    for (const removed of [[], [decks[0]!, decks[3]!]]) {
      const tracker = easeTracker(model, removed);
      const deck: number[] = [];
      for (const pick of [2, 99, 5, 6]) {
        tracker.add(pick);
        deck.push(pick);
        const expected = easeScores(model, deck, removed);
        for (const [id, v] of expected) expect(tracker.score(id)!).toBeCloseTo(v, 12);
        expect(tracker.score(2)).toBeNull();
        // A card outside the model reads the mean of the deck's scores, as the fit read it.
        expect(tracker.score(42)!).toBeCloseTo(neutralEaseScore(expected), 12);
      }
    }
  });

  it('adding a card twice changes nothing', () => {
    const once = easeTracker(model);
    const twice = easeTracker(model);
    once.add(3);
    twice.add(3);
    twice.add(3);
    for (const id of [1, 2, 4, 5, 6]) expect(twice.score(id)).toBe(once.score(id));
  });
});
