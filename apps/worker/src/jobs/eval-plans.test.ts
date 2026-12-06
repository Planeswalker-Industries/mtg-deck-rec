import { describe, expect, it } from 'vitest';
import { commanderMixes, fitPlans, seededRandom, type PlanDeck } from '@mtg/core/scoring';
import { bestWeight, deckHalves, heldOutPerplexity, planArms, planCachePath, playDistribution } from './eval-plans';

const split = { snapshot: 'hosted-2026-12-04.v3', heldAfter: '2026-09', seed: 7 };

describe('planArms', () => {
  it('runs every K with the background for a seed, then without, then the next seed', () => {
    expect(planArms([100, 200], 2).map((a) => `${a.seed}${a.background ? 'b' : 'f'}${a.k}`)).toEqual([
      '1b100',
      '1b200',
      '1f100',
      '1f200',
      '2b100',
      '2b200',
      '2f100',
      '2f200',
    ]);
  });
});

describe('planCachePath', () => {
  it('names the split and the fit settings, so another split or setting never reads it', () => {
    const name = planCachePath('X:/cache', split, { k: 300, background: true, seed: 2 });
    expect(name).toMatch(/plans-hosted-2026-12-04\.v3-2026-09-e7-k300-bg-s2\.bin$/);
    expect(planCachePath('X:/cache', { ...split, heldAfter: '2026-10' }, { k: 300, background: true, seed: 2 })).not.toBe(name);
    expect(planCachePath('X:/cache', split, { k: 300, background: false, seed: 2 })).not.toBe(name);
  });
});

describe('deckHalves', () => {
  it('splits a deck the same way every run, with no card in both halves', () => {
    const deck = { id: 'd1', cards: Array.from({ length: 60 }, (_, i) => i + 1) };
    const [shown, hidden] = deckHalves(deck, 7);
    expect(deckHalves(deck, 7)).toEqual([shown, hidden]);
    expect(shown.length + hidden.length).toBe(60);
    expect(shown.filter((c) => hidden.includes(c))).toEqual([]);
    expect(shown.length).toBeGreaterThan(15);
    expect(hidden.length).toBeGreaterThan(15);
  });
});

describe('heldOutPerplexity', () => {
  // Three planted plans over shared staples, as in core's plan tests.
  const plans = [0, 1, 2].map((p) => Array.from({ length: 30 }, (_, i) => 100 * (p + 1) + i + 1));
  const staples = Array.from({ length: 30 }, (_, i) => i + 1);
  const deck = (plan: number, random: () => number, id: string) => {
    const cards = new Set<number>();
    staples.forEach((c) => random() < 0.7 && cards.add(c));
    plans[plan]!.forEach((c, i) => random() < (i < 10 ? 0.85 : 0.35) && cards.add(c));
    return { id, key: `c${plan}`, identity: 7, cards: [...cards] };
  };
  const random = seededRandom(3);
  const base: PlanDeck[] = Array.from({ length: 300 }, (_, i) => deck(i % 3, random, `b${i}`));
  const graded = Array.from({ length: 60 }, (_, i) => deck(i % 3, random, `g${i}`));
  const settings = { decks: base, background: true, iterations: 100, seed: 1, rateSmoothing: 20, minCardDecks: 5 };

  const scored = (k: number, decks = graded, weights?: number[]) => {
    const fit = fitPlans({ ...settings, k });
    return heldOutPerplexity(fit.model, commanderMixes(base, fit.mixtures), decks, playDistribution(base), 7, weights);
  };

  it('scores the planted plans better than a single plan', () => {
    const three = scored(3, graded, [0]);
    const one = scored(1, graded, [0]);
    expect(three.perplexities[0]!).toBeLessThan(one.perplexities[0]!);
    expect(three.decks).toBe(graded.length);
    expect(three.emptyFoldIns).toBe(0);
  });

  it('scores one perplexity per prior weight and names the best', () => {
    const result = scored(3, graded, [0, 0.5, 1]);
    expect(result.perplexities).toHaveLength(3);
    const best = bestWeight(result, [0, 0.5, 1]);
    expect(best.perplexity).toBe(Math.min(...result.perplexities));
  });

  it("falls back to the colours' mix for a commander the base never saw", () => {
    const unseen = graded.map((d) => ({ ...d, key: 'unseen' }));
    const result = scored(3, unseen, [1]);
    expect(Number.isFinite(result.perplexities[0]!)).toBe(true);
    expect(result.perplexities[0]!).toBeLessThan(scored(1, unseen, [0]).perplexities[0]! * 10);
  });

  it('counts only cards the model fitted', () => {
    const withUnknown = graded.map((d) => ({ ...d, cards: [...d.cards, 99_999] }));
    expect(scored(3, withUnknown, [0]).cards).toBe(scored(3, graded, [0]).cards);
  });
});
