import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildPlanModel, commanderMixes, fitPlans, seededRandom, type CommanderMixes, type PlanDeck } from '@mtg/core/scoring';
import type { EvalDeck } from './eval-holdout';
import { bestWeight, deckHalves, heldOutPerplexity, planArms, planCachePath, playDistribution, runPlanGrid } from './eval-plans';
import { galleryPlans, planLabel, signatureCards } from './eval-plans-gallery';
import { colourTagBaseline, deckTheta, intrinsicChecks, intrinsicVerdict, sampleDecks, topShare } from './eval-plans-intrinsic';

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

/**
 * A hand-made model: one colour identity (WUB, mask 7), 40 cards. Cards 1–10 are staples at lift 1 in every plan; plan p
 * loads its own ten cards, 10(p + 1) + 1 … 10(p + 1) + 10, at lift 8. Staples are played at rate 0.5, plan cards at 0.05.
 */
const HAND_IDENTITY = 7;
const handCards = Array.from({ length: 40 }, (_, i) => i + 1);
const planOwn = (p: number) => Array.from({ length: 10 }, (_, i) => 10 * (p + 1) + i + 1);
const staples = handCards.slice(0, 10);
function handModel() {
  const k = 3;
  const rates = Float32Array.from(handCards, (c) => (c <= 10 ? 0.5 : 0.05));
  const planStart = new Int32Array(k + 1);
  const cards: number[] = [];
  const loadings: number[] = [];
  for (let p = 0; p < k; p++) {
    for (const c of planOwn(p)) (cards.push(c), loadings.push(8));
    for (const c of staples) (cards.push(c), loadings.push(1));
    planStart[p + 1] = cards.length;
  }
  const planNorms = new Float32Array(k);
  for (let p = 0; p < k; p++)
    for (let i = planStart[p]!; i < planStart[p + 1]!; i++) planNorms[p] = planNorms[p]! + rates[cards[i]! - 1]! * loadings[i]!;
  return buildPlanModel(
    k,
    planStart,
    Int32Array.from(cards),
    Float32Array.from(loadings),
    Int32Array.from(handCards),
    Int32Array.of(HAND_IDENTITY),
    rates,
    planNorms,
  );
}

/** Commander mixes of the hand-made model's colours, 50 decks each; the colours' mix is even. */
function handCommanders(mixes: Record<string, number[]>, identity = HAND_IDENTITY): CommanderMixes {
  return {
    k: 3,
    byCommander: new Map(Object.entries(mixes).map(([key, mix]) => [key, { identity, decks: 50, mix: Float32Array.from(mix) }])),
    byIdentity: new Map([[identity, Float32Array.of(1 / 3, 1 / 3, 1 / 3)]]),
    priorDecks: 10,
  };
}
const leanOn = (p: number) => [0, 1, 2].map((q) => (q === p ? 0.8 : 0.1));
const cardIdentity = new Map(handCards.map((c) => [c, c === 15 ? 8 : HAND_IDENTITY]));

describe('intrinsic checks on a hand-made model', () => {
  const model = handModel();
  // c0…c4 lean on plan 0, solo on plan 1, rare on plan 2.
  const commanders = handCommanders({
    c0: leanOn(0),
    c1: leanOn(0),
    c2: leanOn(0),
    c3: leanOn(0),
    c4: leanOn(0),
    solo: leanOn(1),
    rare: leanOn(2),
  });
  // Plan 0's cards carry tags 1, 2 and 3; plan 1's only tag 1; plan 2's tags 4, 5 and 6; staples tag 9.
  const cardTags = new Map<number, number[]>(handCards.map((c) => [c, c <= 10 ? [9] : c <= 20 ? [1, 2, 3] : c <= 30 ? [1] : [4, 5, 6]]));
  const overall = new Map(handCards.map((c) => [c, 1 / handCards.length]));
  const deck = (key: string, plan: number) => ({
    key,
    identity: HAND_IDENTITY,
    cards: [...staples.slice(0, 6), ...planOwn(plan).slice(0, 8)],
  });
  const decks = [
    ...Array.from({ length: 10 }, (_, i) => deck(`c${i % 5}`, 0)),
    ...Array.from({ length: 10 }, () => deck('solo', 1)),
    ...Array.from({ length: 2 }, () => deck('rare', 2)),
  ];
  const result = intrinsicChecks({ model, commanders, decks, cardTags, cardIdentity, overall });

  it("blends a deck's fold-in with its commander's mix and normalises it", () => {
    const mixed = deckTheta(model, commanders, deck('c0', 0), 0.5)!;
    expect(mixed.theta.reduce((s, v) => s + v, 0)).toBeCloseTo(1, 5);
    expect(mixed.folded[0]!).toBeGreaterThan(0.9);
    expect(mixed.theta[0]!).toBeCloseTo(0.5 * mixed.folded[0]! + 0.5 * 0.8, 4);
    expect(deckTheta(model, commanders, { key: 'unseen', identity: 1, cards: [] })).toBeNull();
  });

  it('measures concentration on the top 3 plans', () => {
    expect(topShare(Float32Array.of(0.1, 0.5, 0.2, 0.15, 0.05))).toBeCloseTo(0.85, 5);
    // Three plans only: every deck puts all of θ on its top 3.
    expect(result.topShares.every((s) => Math.abs(s - 1) < 1e-5)).toBe(true);
    expect(intrinsicVerdict(result).concentration.pass).toBe(true);
    expect(intrinsicVerdict({ ...result, topShares: [0.4, 0.5, 0.7] }).concentration.pass).toBe(false);
  });

  it('assigns each deck to its top slice and counts its commanders', () => {
    const slice = (plan: number) => result.slices.find((s) => s.plan === plan)!;
    expect([slice(0).decks, slice(0).commanders]).toEqual([10, 5]);
    expect([slice(1).decks, slice(1).commanders]).toEqual([10, 1]);
    expect(slice(2).decks).toBe(2);
  });

  it("reads tag signatures against the colours' baseline", () => {
    const baseline = colourTagBaseline(model, HAND_IDENTITY, cardTags, overall, cardIdentity);
    // Staples hold 10 × 0.5 of 10 × 0.5 + 30 × 0.05 of the plays.
    expect(baseline.get(9)!).toBeCloseTo(5 / 6.5, 5);
    expect(result.slices.find((s) => s.plan === 0)!.tags.map((t) => t.tag)).toEqual([2, 3, 1]);
    expect(result.slices.find((s) => s.plan === 1)!.tags.map((t) => t.tag)).toEqual([1]);
  });

  it('judges only slices with enough decks and fails a bar under 70%', () => {
    const v = intrinsicVerdict(result);
    expect(v.judged).toBe(2);
    expect(v.judgedDecks).toBe(20);
    expect([v.signature.passing, v.signature.pass]).toEqual([1, false]);
    expect([v.shared.passing, v.shared.pass]).toEqual([1, false]);
    expect(v.pass).toBe(false);
    // With every slice counted, the rare plan's slice joins: its tags pass, its one commander doesn't.
    const all = intrinsicVerdict(result, 1);
    expect([all.judged, all.signature.passing, all.shared.passing]).toEqual([3, 2, 1]);
  });

  it('reads the shared check from another set of decks when given one', () => {
    // A base where plan 1's decks come from five commanders too: its slice now passes, and the graded tags still decide
    // the tag check.
    const base = intrinsicChecks({
      model,
      commanders,
      decks: [...Array.from({ length: 10 }, (_, i) => deck(`c${i % 5}`, 0)), ...Array.from({ length: 10 }, (_, i) => deck(`k${i % 5}`, 1))],
      cardTags,
      cardIdentity,
      overall,
    });
    const v = intrinsicVerdict(result, 5, base);
    expect([v.shared.judged, v.shared.passing, v.shared.pass]).toEqual([2, 2, true]);
    expect([v.judged, v.signature.passing]).toEqual([2, 1]);
  });

  it('samples decks by seed with their top plans, largest first', () => {
    const samples = sampleDecks(model, commanders, decks, (key) => `name ${key}`, 3, 4);
    expect(samples).toHaveLength(4);
    expect(sampleDecks(model, commanders, decks, (key) => `name ${key}`, 3, 4)).toEqual(samples);
    for (const s of samples) {
      expect(s.commander).toMatch(/^name /);
      expect(s.top.map((t) => t.share)).toEqual([...s.top.map((t) => t.share)].sort((a, b) => b - a));
    }
  });

  it('passes when the slices are shared strategies', () => {
    const shared = intrinsicChecks({
      model,
      commanders,
      decks: decks.filter((d) => d.key !== 'solo'),
      cardTags,
      cardIdentity,
      overall,
    });
    const v = intrinsicVerdict(shared);
    expect([v.judged, v.signature.pass, v.shared.pass, v.pass]).toEqual([1, true, true, true]);
  });
});

describe('gallery helpers on a hand-made model', () => {
  const model = handModel();

  it("keeps a plan's own cards in the colours, most-played first", () => {
    const signature = signatureCards(model, 0, HAND_IDENTITY, cardIdentity);
    // Lift-1 staples drop out, and so does card 15, outside WUB.
    expect(signature.map((s) => s.card)).toEqual(planOwn(0).filter((c) => c !== 15));
    expect(signature.every((s) => s.lift === 8)).toBe(true);
    expect(signatureCards(model, 0, 1, cardIdentity).map((s) => s.card)).toEqual([]);
  });

  it('labels a plan by its three most over-represented tags with at least 3 cards', () => {
    const tags = new Map<number, number[]>([
      [11, [1, 2, 7]],
      [12, [1, 2]],
      [13, [1, 2]],
      [14, [1, 3]],
      [16, [3, 4]],
      [17, [3, 4]],
    ]);
    const baseline = new Map([
      [1, 0.5],
      [2, 0.1],
      [3, 0.2],
      [4, 0.01],
      [7, 0.001],
    ]);
    // Tag 4 and tag 7 sit on too few cards to count, however rare.
    expect(planLabel([11, 12, 13, 14, 16, 17], tags, baseline).map((l) => l.tag)).toEqual([2, 3, 1]);
  });

  it('samples plans across colour counts, the same for a seed', () => {
    const commanders: CommanderMixes = {
      k: 3,
      byCommander: new Map([
        ['mono', { identity: 1, decks: 40, mix: Float32Array.of(0.9, 0.05, 0.05) }],
        ['pair', { identity: 3, decks: 40, mix: Float32Array.of(0.05, 0.9, 0.05) }],
        ['three', { identity: 7, decks: 40, mix: Float32Array.of(0.05, 0.05, 0.9) }],
      ]),
      byIdentity: new Map(),
      priorDecks: 10,
    };
    expect(galleryPlans(model, commanders, 3, 4)).toEqual([0, 1, 2]);
    expect(galleryPlans(model, commanders, 2, 4)).toEqual([0, 1]);
    expect(galleryPlans(model, commanders, 3, 9)).toEqual(galleryPlans(model, commanders, 3, 9));
  });
});

describe('runPlanGrid', () => {
  // Three planted plans over shared staples, as above, as eval decks.
  const plans = [0, 1, 2].map((p) => Array.from({ length: 30 }, (_, i) => 100 * (p + 1) + i + 1));
  const stapleCards = Array.from({ length: 30 }, (_, i) => i + 1);
  const evalDeck = (plan: number, random: () => number, id: string, extra: number[] = []): EvalDeck => {
    const cards = new Set<number>(extra);
    stapleCards.forEach((c) => random() < 0.7 && cards.add(c));
    plans[plan]!.forEach((c, i) => random() < (i < 10 ? 0.85 : 0.35) && cards.add(c));
    return {
      id,
      source: 'archidekt',
      sourceDeckId: id,
      key: `c${plan}`,
      commanderIds: [plan + 1000],
      identity: 7,
      month: '2026-08',
      cardIds: [...cards],
      basicLands: 30,
      contentHash: id,
    };
  };
  const random = seededRandom(5);
  const base = Array.from({ length: 300 }, (_, i) => evalDeck(i % 3, random, `b${i}`));
  const nonland = new Set([...stapleCards, ...plans.flat(), 9_000, 9_001]);
  const run = (graded: EvalDeck[]) => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'plans-grid-'));
    const dirs = { cache: path.join(dir, 'cache'), reports: path.join(dir, 'reports') };
    runPlanGrid({
      base,
      graded,
      nonland,
      cardIdentity: () => 0,
      cardTags: new Map(),
      rateSmoothing: 20,
      split: { snapshot: 'test', heldAfter: '2026-09', seed: 7 },
      ks: [3],
      seeds: 1,
      iterations: 20,
      describe: 'test',
      dirs,
    });
    const caches = readdirSync(dirs.cache).sort();
    const bytes = caches.map((f) => readFileSync(path.join(dirs.cache, f)));
    rmSync(dir, { recursive: true, force: true });
    return { caches, bytes };
  };

  it('fits on the base only: the graded decks never change a cached plan', () => {
    const quiet = console.log;
    console.log = () => undefined;
    try {
      const a = run(Array.from({ length: 30 }, (_, i) => evalDeck(i % 3, seededRandom(i), `g${i}`)));
      // Other graded decks, all of one plan and full of cards the base never plays.
      const b = run(Array.from({ length: 60 }, (_, i) => evalDeck(0, seededRandom(100 + i), `h${i}`, [9_000, 9_001])));
      expect(a.caches).toEqual(['plans-test-2026-09-e7-k3-bg-s1.bin', 'plans-test-2026-09-e7-k3-flat-s1.bin']);
      expect(b.caches).toEqual(a.caches);
      a.bytes.forEach((bytes, i) => expect(Buffer.compare(bytes, b.bytes[i]!)).toBe(0));
    } finally {
      console.log = quiet;
    }
  });
});
