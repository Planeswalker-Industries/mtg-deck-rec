import { describe, expect, it } from 'vitest';
import { buildPlanModel, pmiIndex, type CommanderMixes } from '@mtg/core/scoring';
import { collectionPool, type EvalDeck } from './eval-holdout';
import {
  argmax,
  binderFor,
  blendTheta,
  contrarianPick,
  curveError,
  distinctiveCards,
  donorIndex,
  drawDonors,
  minorityDecks,
  onPlanCards,
  onPlanPairs,
  packagePlans,
  planContextOf,
  planCoverage,
  planPoolList,
  planSpread,
  tagConcentration,
  themeCandidates,
  typicality,
} from './eval-rebuild';

const WUB = 0b00111;
const RG = 0b11000;

let next = 0;
const deck = (over: Partial<EvalDeck> = {}): EvalDeck => {
  next++;
  const commanderIds = over.commanderIds ?? [1000 + next];
  return {
    id: `archidekt:${next}`,
    source: 'archidekt',
    sourceDeckId: String(next),
    key: commanderIds.join(':'),
    commanderIds,
    identity: WUB,
    month: '2026-08',
    cardIds: [next * 10, next * 10 + 1],
    basicLands: 30,
    contentHash: String(next),
    ...over,
  };
};

describe('drawDonors', () => {
  const graded = deck({ commanderIds: [1, 2], key: '1:2' });
  const sameKey = deck({ commanderIds: [1, 2], key: '1:2' });
  const sharesOne = deck({ commanderIds: [2] });
  const otherColours = deck({ identity: RG });
  const tournament = deck({ source: 'topdeck' });
  const donors = Array.from({ length: 10 }, () => deck());
  const base = [sameKey, sharesOne, otherColours, tournament, ...donors];
  const index = donorIndex(base);

  it('draws only base player decks of the same colours and other commanders', () => {
    const drawn = drawDonors(graded, index, 6, 7);
    expect(drawn).toHaveLength(6);
    const allowed = new Set(donors.map((d) => d.id));
    for (const d of drawn) expect(allowed.has(d.id)).toBe(true);
  });

  it('never draws the graded deck, even when it is in the list', () => {
    const withSelf = donorIndex([...base, graded]);
    for (let seed = 0; seed < 20; seed++) expect(drawDonors(graded, withSelf, 6, seed).map((d) => d.id)).not.toContain(graded.id);
  });

  it('is the same for the same seed and deck', () => {
    expect(drawDonors(graded, index, 6, 7)).toEqual(drawDonors(graded, index, 6, 7));
  });

  it('takes what there is when too few decks qualify', () => {
    expect(drawDonors(deck({ identity: RG }), index, 6, 7).map((d) => d.id)).toEqual([otherColours.id]);
  });
});

describe('binderFor', () => {
  it("holds the deck's cards, the donors' nonland cards and the staples", () => {
    const own = deck({ cardIds: [1, 2, 90] });
    const donorA = deck({ cardIds: [3, 4, 91] });
    const donorB = deck({ cardIds: [4, 5] });
    const nonland = new Set([1, 2, 3, 4, 5, 6, 7]);
    const binder = binderFor(own, [donorA, donorB], [6, 7, 1], (id) => nonland.has(id));
    expect([...binder.collection].sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5, 6, 7, 90]);
    expect([...binder.donorCards].sort((a, b) => a - b)).toEqual([3, 4, 5]);
    expect([...binder.stapleCards].sort((a, b) => a - b)).toEqual([1, 6, 7]);
  });
});

describe('typicality, distinctive cards and the minority cut', () => {
  const rates = new Map([
    [1, 0.9],
    [2, 0.5],
    [3, 0.1],
    [4, 0.05],
  ]);
  const rate = (id: number) => rates.get(id) ?? 0;

  it("typicality is the mean commander rate of the deck's nonland cards", () => {
    expect(typicality([1, 2, 3, 4], rate)).toBeCloseTo(0.3875);
    expect(typicality([], rate)).toBe(0);
  });

  it('distinctive cards are those under the rate cap', () => {
    expect(distinctiveCards([1, 2, 3, 4], rate)).toEqual([3, 4]);
  });

  it('the minority is the bottom quartile by typicality', () => {
    const decks = [0.8, 0.1, 0.5, 0.3, 0.9, 0.2, 0.7, 0.6].map((t, i) => ({ id: `d${i}`, typicality: t }));
    expect([...minorityDecks(decks)].sort()).toEqual(['d1', 'd5']);
  });
});

describe('collectionPool', () => {
  it("takes the commander's owned cards in pool order, then the colours' owned cards, each list capped", () => {
    const owned = new Set([1, 3, 4, 5, 7, 8, 9]);
    // Each list is capped before they merge, as serving_add_pool does: 1 takes a slot in both.
    expect(collectionPool([5, 1, 2, 3, 4], [9, 1, 8, 7, 6], owned, new Set([4]), 2)).toEqual([5, 1, 9]);
    expect(collectionPool([5, 1, 2, 3, 4], [9, 1, 8, 7, 6], owned, new Set([4]), 3)).toEqual([5, 1, 3, 9, 8]);
  });
});

describe('contrarianPick', () => {
  it('takes the nonland pool cards with the lowest commander rate first, ties by id', () => {
    const rates = new Map([
      [1, 0.9],
      [2, 0.1],
      [3, 0.1],
      [4, 0.0],
      [5, 0.5],
    ]);
    const nonland = new Set([1, 2, 3, 5]);
    expect(
      contrarianPick(
        [1, 2, 3, 4, 5],
        (id) => rates.get(id) ?? 0,
        (id) => nonland.has(id),
        3,
      ),
    ).toEqual([2, 3, 5]);
  });
});

// A hand-made plan model over one colour identity: plan 0 keeps cards 11 (lift 8) and 12 (lift 4), plan 1 keeps 21
// (lift 6) and 22 (lift 0.5); every card's colour rate is 0.1.
const ID = WUB;
const planModel = buildPlanModel(
  2,
  Int32Array.of(0, 2, 4),
  Int32Array.of(11, 12, 21, 22),
  Float32Array.of(8, 4, 6, 0.5),
  Int32Array.of(11, 12, 21, 22),
  Int32Array.of(ID),
  Float32Array.of(0.1, 0.1, 0.1, 0.1),
  Float32Array.of(1.2, 0.65),
);

describe('packages and theme candidates', () => {
  const mixes = (rows: [string, number, number[]][]): CommanderMixes => ({
    k: 3,
    byCommander: new Map(rows.map(([key, decks, mix]) => [key, { identity: ID, decks, mix: Float32Array.from(mix) }])),
    byIdentity: new Map(),
    priorDecks: null,
  });
  // Plan 2 rides along at 20% in every commander and leads none: a package. Plans 0 and 1 each lead their commanders.
  const commanders = mixes([
    ['a', 100, [0.7, 0.1, 0.2]],
    ['b', 100, [0.6, 0.2, 0.2]],
    ['c', 100, [0.1, 0.7, 0.2]],
  ]);

  it('tells a package from a theme by the share of its mass the commanders it leads hold', () => {
    const { topShare, effectiveCommanders } = planSpread(commanders);
    expect(topShare[0]).toBeCloseTo(130 / 140);
    expect(topShare[2]).toBe(0);
    expect(effectiveCommanders[2]).toBeCloseTo(3);
    expect([...packagePlans(topShare)]).toEqual([2]);
  });

  it('offers themes the commander plays at least as much as its colours do, never a package, by its mix', () => {
    const mix = Float32Array.of(0.3, 0.1, 0.5, 0.1);
    const colours = Float32Array.of(0.2, 0.2, 0.2, 0.05);
    expect(themeCandidates(mix, colours, new Set([2]), 3)).toEqual([0, 3]);
    expect(themeCandidates(mix, null, new Set(), 2)).toEqual([2, 0]);
  });

  it("blends the chosen plan into the commander's mix", () => {
    expect([...blendTheta(Float32Array.of(0.5, 0.5), 1, 0.25)]).toEqual([0.375, 0.625]);
  });
});

describe('plan pool and coverage', () => {
  const owned = new Set([11, 12, 21, 22, 99]);

  it('lists owned cards above lift 1, highest first, skipping what keep refuses, up to the size', () => {
    const { plan } = planContextOf(planModel, Float32Array.of(0.5, 0.5), ID);
    expect(plan(11)).toEqual({ lift: 4, colourRate: expect.closeTo(0.1), expectedCards: expect.closeTo(0.925) });
    expect(
      planPoolList(
        (id) => plan(id).lift,
        owned,
        () => true,
        10,
      ),
    ).toEqual([11, 21, 12]);
    expect(
      planPoolList(
        (id) => plan(id).lift,
        owned,
        (id) => id !== 21,
        1,
      ),
    ).toEqual([11]);
  });

  it("counts the owned share of a plan's top cards by lift, among those that fit", () => {
    expect(planCoverage(planModel, 0, new Set([12]), () => true)).toBe(0.5);
    expect(planCoverage(planModel, 0, new Set([12]), () => true, 1)).toBe(0);
    expect(planCoverage(planModel, 1, new Set([21]), (id) => id !== 22)).toBe(1);
  });

  it('flags colours the fit never saw', () => {
    expect(planContextOf(planModel, Float32Array.of(1, 0), RG).fallback).toBe(true);
  });
});

describe('plan-filtered pairs', () => {
  it('keeps the all-deck pairs whose two cards are both on the plan', () => {
    const global = pmiIndex([
      [11, 12, 1.5],
      [11, 21, 2],
    ]);
    const onPlan = onPlanCards(planModel, 0, 2);
    expect([...onPlan]).toEqual([11, 12]);
    const kept = onPlanPairs(global, onPlan);
    expect(kept.get(11)?.get(12)).toBe(global.get(11)?.get(12));
    expect(kept.get(11)?.has(21)).toBe(false);
    expect(kept.has(21)).toBe(false);
  });
});

describe('deck shape grades', () => {
  const tags = new Map<number, number[]>([
    [1, [7]],
    [2, [7]],
    [3, [7, 8]],
    [4, [8]],
  ]);
  const tagsOf = (id: number) => tags.get(id) ?? [];

  it('reports the largest tag count, the deck at it, and the largest overshoot', () => {
    expect(tagConcentration([1, 2, 3], [3, 4], tagsOf)).toEqual({ largest: 3, deckAtLargest: 1, excess: 2 });
    expect(tagConcentration([], [3], tagsOf)).toEqual({ largest: 0, deckAtLargest: 0, excess: 0 });
  });

  it('counts the cards out of place on the curve', () => {
    const mv = new Map([
      [1, 1],
      [2, 2],
      [3, 2],
      [4, 5],
    ]);
    expect(curveError([1, 2], [3, 4], (id) => mv.get(id) ?? 0)).toBe(1);
    expect(curveError([2], [3], (id) => mv.get(id) ?? 0)).toBe(0);
  });

  it('takes the first of equal highest values', () => {
    expect(argmax([1, 3, 3])).toBe(1);
    expect(argmax([])).toBeNull();
  });
});
