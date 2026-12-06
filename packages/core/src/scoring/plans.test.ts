import { describe, expect, it } from 'vitest';
import { seededRandom } from './evaluate';
import {
  buildPlanModel,
  colourRate,
  commanderMixes,
  fitPlans,
  foldIn,
  mixtureCards,
  mixtureLift,
  parsePlans,
  planTagCounts,
  serializePlans,
  type DeckMixtures,
  type PlanCache,
  type PlanDeck,
  type PlanModel,
} from './plans';

// A planted corpus: every deck plays from one shared pool of staples (the colours' background), one of three plans'
// cards (its first ten often, the rest now and then), and a few cards of another plan as noise.
const IDENTITY = 7;
const STAPLES = Array.from({ length: 40 }, (_, i) => i + 1);
const PLANS = [0, 1, 2].map((p) => Array.from({ length: 30 }, (_, i) => 100 * (p + 1) + i + 1));
const CORE_CARDS = 10;
const CORE_RATE = 0.85;
const SUPPORT_RATE = 0.35;
const NOISE_CARDS = 3;
const PLANTED_DECKS = 600;
/** The corpus's shrinkAlpha in the test settings. */
const FIT = { k: 3, iterations: 200, seed: 1, minCardDecks: 5, rateSmoothing: 20 };
/** How far from 1 a staple's lift may sit in a plan whose decks play it at the colours' rate. */
const STAPLE_LIFT_TOLERANCE = 0.25;

const stapleRate = (i: number) => 0.6 + 0.3 * (i / STAPLES.length);

function plantedDeck(plan: number, random: () => number, key: string): PlanDeck {
  const cards = new Set<number>();
  STAPLES.forEach((c, i) => random() < stapleRate(i) && cards.add(c));
  PLANS[plan]!.forEach((c, i) => random() < (i < CORE_CARDS ? CORE_RATE : SUPPORT_RATE) && cards.add(c));
  const other = PLANS[(plan + 1) % PLANS.length]!;
  for (let n = 0; n < NOISE_CARDS; n++) cards.add(other[Math.floor(random() * other.length)]!);
  return { key, identity: IDENTITY, cards: [...cards] };
}

function plantedCorpus(seed: number): PlanDeck[] {
  const random = seededRandom(seed);
  return Array.from({ length: PLANTED_DECKS }, (_, d) => plantedDeck(d % PLANS.length, random, `c${d % 12}`));
}

/** A plan's top cards by lift among its kept cards (kept by expected rate), as the gallery ranks them. */
function topCards(model: PlanModel, plan: number, count: number) {
  const start = model.planStart[plan]!;
  const cards = [...model.planCards.subarray(start, model.planStart[plan + 1]!)].map((c, i) => ({
    c,
    lift: model.planLoadings[start + i]!,
  }));
  return cards
    .sort((a, b) => b.lift - a.lift || a.c - b.c)
    .slice(0, count)
    .map((e) => e.c);
}

/** For each planted plan, the fitted plan whose top ten overlaps its core most, and that overlap. */
function matchPlans(model: PlanModel) {
  return PLANS.map((planted) => {
    const core = new Set(planted.slice(0, CORE_CARDS));
    let best = { plan: -1, overlap: -1 };
    for (let k = 0; k < model.k; k++) {
      const overlap = topCards(model, k, CORE_CARDS).filter((c) => core.has(c)).length;
      if (overlap > best.overlap) best = { plan: k, overlap };
    }
    return best;
  });
}

describe('fitPlans', () => {
  const decks = plantedCorpus(11);
  const fit = fitPlans({ decks, background: true, ...FIT });

  it("recovers each planted plan's cards", () => {
    const matched = matchPlans(fit.model);
    for (const m of matched) expect(m.overlap).toBeGreaterThanOrEqual(8);
    expect(new Set(matched.map((m) => m.plan)).size).toBe(PLANS.length);
  });

  it('puts the shared staples at lift about 1 in every plan, and none in a top ten', () => {
    const staples = new Set(STAPLES);
    for (let k = 0; k < fit.model.k; k++) {
      expect(topCards(fit.model, k, CORE_CARDS).filter((c) => staples.has(c))).toEqual([]);
      for (let i = fit.model.planStart[k]!; i < fit.model.planStart[k + 1]!; i++) {
        if (staples.has(fit.model.planCards[i]!)) expect(Math.abs(fit.model.planLoadings[i]! - 1)).toBeLessThan(STAPLE_LIFT_TOLERANCE);
      }
    }
    expect(colourRate(fit.model, IDENTITY, STAPLES[0]!)).toBeGreaterThan(0.5);
  });

  it("gives a plan's own cards a lift well above 1", () => {
    for (const m of matchPlans(fit.model)) {
      const lifts = fit.model.planLoadings.subarray(fit.model.planStart[m.plan]!, fit.model.planStart[m.plan + 1]!);
      expect(Math.max(...lifts)).toBeGreaterThan(2);
    }
  });

  it('is deterministic for a seed', () => {
    const again = fitPlans({ decks, background: true, ...FIT });
    expect(again.model.planLoadings).toEqual(fit.model.planLoadings);
    expect(again.mixtures.plans).toEqual(fit.mixtures.plans);
    expect(fitPlans({ decks, background: true, ...FIT, seed: 2 }).model.planLoadings).not.toEqual(fit.model.planLoadings);
  });

  it("gives each deck a mixture that sums to one over the plans, and the fit's objective falls", () => {
    const { plans, k } = fit.mixtures;
    const sum = plans.subarray(0, k).reduce((a, b) => a + b, 0);
    expect(sum).toBeCloseTo(1, 5);
    expect(fit.info.objective.at(-1)!).toBeLessThan(fit.info.objective[0]!);
  });

  it('reports each iteration', () => {
    const seen: number[] = [];
    fitPlans({ decks, background: true, ...FIT, iterations: 4, onIteration: (p) => seen.push(p.meanActivePlans) });
    expect(seen).toHaveLength(4);
    for (const active of seen) expect(active).toBeLessThanOrEqual(FIT.k);
  });

  it('drops cards under the deck floor', () => {
    const rare = [...decks, { key: 'x', identity: IDENTITY, cards: [99_999] }];
    const model = fitPlans({ decks: rare, background: true, ...FIT, iterations: 2 }).model;
    expect(model.byCard.has(99_999)).toBe(false);
    expect(model.column.has(99_999)).toBe(false);
  });

  it("gives a card outside a deck's colours rate 0 there when card colours are known", () => {
    const red = 8;
    const offColour = 900;
    const redDecks = Array.from({ length: 30 }, (_, i) => ({ key: `r${i}`, identity: red, cards: [offColour, ...STAPLES] }));
    const mixed = [...decks, ...redDecks];
    const cardIdentity = (id: number) => (id === offColour ? red : 0);
    const masked = fitPlans({ decks: mixed, background: true, ...FIT, iterations: 2, cardIdentity }).model;
    expect(colourRate(masked, IDENTITY, offColour)).toBe(0);
    expect(colourRate(masked, red, offColour)).toBeGreaterThan(0.5);
    const unmasked = fitPlans({ decks: mixed, background: true, ...FIT, iterations: 2 }).model;
    expect(colourRate(unmasked, IDENTITY, offColour)).toBeGreaterThan(0);
  });

  it('fits without a background', () => {
    const plain = fitPlans({ decks, background: false, ...FIT });
    expect(plain.model.rates).toBeNull();
    expect(colourRate(plain.model, IDENTITY, STAPLES[0]!)).toBe(1);
    expect(new Set(matchPlans(plain.model).map((m) => m.plan)).size).toBe(PLANS.length);
  });
});

describe('foldIn', () => {
  const fit = fitPlans({ decks: plantedCorpus(11), background: true, ...FIT });
  const matched = matchPlans(fit.model);

  it('puts most of a planted deck on its plan', () => {
    const random = seededRandom(99);
    for (let p = 0; p < PLANS.length; p++) {
      const deck = plantedDeck(p, random, 'new');
      const mix = foldIn(fit.model, deck.cards, IDENTITY);
      expect(mix[matched[p]!.plan]!).toBeGreaterThan(0.6);
      expect(mix.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 5);
    }
  });

  it('works on half a deck and ignores unknown cards', () => {
    const deck = plantedDeck(1, seededRandom(5), 'half');
    const half = deck.cards.filter((_, i) => i % 2 === 0);
    const mix = foldIn(fit.model, [...half, 123_456], IDENTITY);
    expect(mix[matched[1]!.plan]!).toBeGreaterThan(0.5);
  });

  it('returns no mass for a deck with no known cards', () => {
    expect([...foldIn(fit.model, [123_456], IDENTITY)].every((v) => v === 0)).toBe(true);
    expect([...foldIn(fit.model, PLANS[0]!, 12_345)].every((v) => v === 0)).toBe(true);
  });
});

describe('mixtureLift and mixtureCards', () => {
  // Two plans over cards 1–3 in one colour identity: plan 0 keeps cards 1 (lift 4) and 2 (lift 1), plan 1 keeps card 2
  // (lift 1) and card 3 (lift 6). Colour rates 0.5, 0.25, 0.1.
  const rates = Float32Array.of(0.5, 0.25, 0.1);
  const model = buildPlanModel(
    2,
    Int32Array.of(0, 2, 4),
    Int32Array.of(1, 2, 2, 3),
    Float32Array.of(4, 1, 1, 6),
    Int32Array.of(1, 2, 3),
    Int32Array.of(IDENTITY),
    rates,
    Float32Array.of(0.5 * 4 + 0.25 * 1, 0.25 * 1 + 0.1 * 6),
  );
  const theta = Float32Array.of(0.75, 0.25);

  it('weighs each plan that keeps the card by the mixture', () => {
    expect(mixtureLift(model, theta, 1)).toBeCloseTo(3);
    expect(mixtureLift(model, theta, 2)).toBeCloseTo(1);
    expect(mixtureLift(model, theta, 3)).toBeCloseTo(1.5);
    expect(mixtureLift(model, theta, 99)).toBe(0);
  });

  it('gives the expected cards under the mixture, so card probabilities sum to 1', () => {
    const cards = mixtureCards(model, theta, IDENTITY);
    expect(cards).toBeCloseTo(0.75 * 2.25 + 0.25 * 0.85);
    const total = [1, 2, 3].reduce((s, c) => s + (colourRate(model, IDENTITY, c) * mixtureLift(model, theta, c)) / cards, 0);
    expect(total).toBeCloseTo(1);
    expect(mixtureCards(model, theta, 12_345)).toBe(0);
  });
});

/** Hand-made mixtures over two plans: one deck per row. */
function mixtures(rows: number[][]): DeckMixtures {
  return { k: 2, plans: Float32Array.from(rows.flat()) };
}

describe('commanderMixes', () => {
  it('shrinks a commander with 2 decks toward its colours more than one with 200', () => {
    const random = seededRandom(3);
    const decks: PlanDeck[] = [];
    const rows: number[][] = [];
    const add = (key: string, lean: number, count: number) => {
      for (let i = 0; i < count; i++) {
        const q = Math.min(1, Math.max(0, lean + (random() - 0.5) * 0.2));
        decks.push({ key, identity: IDENTITY, cards: [] });
        rows.push([q, 1 - q]);
      }
    };
    for (let c = 0; c < 20; c++) add(`spread${c}`, 0.2 + 0.03 * c, 30);
    add('few', 0.95, 2);
    add('many', 0.95, 200);
    const result = commanderMixes(decks, mixtures(rows));
    expect(result.priorDecks).not.toBeNull();
    const colours = result.byIdentity.get(IDENTITY)!;
    const raw = (key: string) => {
      const own = rows.filter((_, i) => decks[i]!.key === key);
      return own.reduce((a, r) => a + r[0]!, 0) / own.length;
    };
    const pulled = (key: string) => (raw(key) - result.byCommander.get(key)!.mix[0]!) / (raw(key) - colours[0]!);
    expect(pulled('few')).toBeGreaterThan(pulled('many'));
    expect(pulled('few')).toBeCloseTo(result.priorDecks! / (2 + result.priorDecks!), 5);
    const mix = result.byCommander.get('few')!.mix;
    expect(mix[0]! + mix[1]!).toBeCloseTo(1, 5);
  });

  it("gives every commander its colours' mix when commanders don't differ", () => {
    const decks = Array.from({ length: 40 }, (_, i) => ({ key: `c${Math.floor(i / 10)}`, identity: IDENTITY, cards: [] }));
    const result = commanderMixes(decks, mixtures(decks.map((_, i) => (i % 2 === 0 ? [0.7, 0.3] : [0.3, 0.7]))));
    expect(result.priorDecks).toBeNull();
    expect(result.byCommander.get('c0')!.mix[0]).toBeCloseTo(0.5, 5);
  });

  it('skips decks with no plan mass', () => {
    const decks = [
      { key: 'a', identity: IDENTITY, cards: [] },
      { key: 'a', identity: IDENTITY, cards: [] },
    ];
    const result = commanderMixes(
      decks,
      mixtures([
        [0.8, 0.2],
        [0, 0],
      ]),
    );
    expect(result.byCommander.get('a')!.decks).toBe(1);
  });
});

describe('planTagCounts', () => {
  const tags = new Map<number, number[]>([
    [1, [0]],
    [2, [0, 1]],
    [3, [1]],
  ]);
  const deck = (cards: number[]): PlanDeck => ({ key: 'k', identity: IDENTITY, cards });
  const decks = [deck([1, 2]), deck([1, 3, 3]), deck([2, 3])];
  const rows = mixtures([
    [0.9, 0.1],
    [0.6, 0.4],
    [0.2, 0.8],
  ]);

  it("weights each dominated deck's tag counts by its share", () => {
    const counts = planTagCounts(decks, rows, (id) => tags.get(id), { minDecks: 2 });
    expect(counts.dominatedDecks[0]).toBe(2);
    // Plan 0: deck 1 (tag 0 ×2, tag 1 ×1) at 0.9 and deck 2 (tag 0 ×1, tag 1 ×1: a repeated card counts once) at 0.6.
    expect(counts.counts[0]!.get(0)).toBeCloseTo((0.9 * 2 + 0.6 * 1) / 1.5, 5);
    expect(counts.counts[0]!.get(1)).toBeCloseTo((0.9 * 1 + 0.6 * 1) / 1.5, 5);
  });

  it('gives no counts to a plan with too few dominated decks', () => {
    const counts = planTagCounts(decks, rows, (id) => tags.get(id), { minDecks: 2 });
    expect(counts.dominatedDecks[1]).toBe(1);
    expect(counts.counts[1]).toBeNull();
  });
});

describe('plan cache', () => {
  const decks = plantedCorpus(11);
  const fit = fitPlans({ decks, background: true, ...FIT, iterations: 50 });
  const split = { snapshot: 'hosted-2026-12-04.v3', heldAfter: '2026-09', seed: 7 };
  const tags = (id: number) => (id < 100 ? [0] : [1 + Math.floor(id / 100)]);
  const cache: PlanCache = {
    split,
    info: fit.info,
    model: fit.model,
    commanders: commanderMixes(decks, fit.mixtures),
    tagCounts: planTagCounts(decks, fit.mixtures, tags, { minDecks: 2 }),
  };

  it('round-trips', () => {
    const back = parsePlans(serializePlans(cache), split);
    expect(back.split).toEqual(split);
    expect(back.info).toEqual(cache.info);
    expect(back.model.planCards).toEqual(cache.model.planCards);
    expect(back.model.planLoadings).toEqual(cache.model.planLoadings);
    expect(back.model.vocab).toEqual(cache.model.vocab);
    expect(back.model.rates).toEqual(cache.model.rates);
    expect(back.model.planNorms).toEqual(cache.model.planNorms);
    expect(back.commanders).toEqual(cache.commanders);
    expect(back.tagCounts).toEqual(cache.tagCounts);
    const deck = decks[0]!.cards;
    expect(foldIn(back.model, deck, IDENTITY)).toEqual(foldIn(cache.model, deck, IDENTITY));
  });

  it('holds no per-deck mixture: twice the decks, about the same size', () => {
    const doubled = [...decks, ...plantedCorpus(12)];
    const twice = fitPlans({ decks: doubled, background: true, ...FIT, iterations: 50 });
    const bigger = serializePlans({
      ...cache,
      info: twice.info,
      model: twice.model,
      commanders: commanderMixes(doubled, twice.mixtures),
      tagCounts: planTagCounts(doubled, twice.mixtures, tags, { minDecks: 2 }),
    });
    const perDeckBytes = decks.length * fit.mixtures.k * Float32Array.BYTES_PER_ELEMENT;
    expect(Math.abs(bigger.length - serializePlans(cache).length)).toBeLessThan(perDeckBytes / 2);
    expect(Object.keys(parsePlans(bigger, split))).not.toContain('mixtures');
  });

  it('reads a Node Buffer at an offset, as readFileSync gives it', () => {
    const bytes = serializePlans(cache);
    const padded = Buffer.concat([Buffer.alloc(3), Buffer.from(bytes)]).subarray(3);
    const back = parsePlans(padded, split);
    expect(back.model.planCards).toEqual(cache.model.planCards);
    expect(back.commanders).toEqual(cache.commanders);
  });

  it('refuses a cache fitted on other split parameters', () => {
    const bytes = serializePlans(cache);
    expect(() => parsePlans(bytes, { ...split, heldAfter: '2026-10' })).toThrow(/split/);
    expect(() => parsePlans(bytes, { ...split, seed: 8 })).toThrow(/split/);
    expect(() => parsePlans(bytes, { ...split, snapshot: 'other' })).toThrow(/split/);
  });

  it('refuses bytes that are not a plan cache', () => {
    expect(() => parsePlans(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]), split)).toThrow(/plan cache/);
  });
});

// The base's size: about 270k decks of about 63 eligible cards over 20k cards. Run once by hand (Task 3):
// PLANS_TIMING=1 [PLANS_TIMING_K=300] [PLANS_TIMING_ITERATIONS=3] yarn workspace @mtg/core vitest run src/scoring/plans.test.ts -t timing --reporter=default
const TIMING_DECKS = 270_000;
const TIMING_CARDS = 20_000;
const TIMING_DECK_CARDS = 63;
const TIMING_TIMEOUT_MS = 3_600_000;

describe.skipIf(!process.env.PLANS_TIMING)('timing at the base size', () => {
  it(
    'fits a base-sized matrix',
    () => {
      const random = seededRandom(1);
      const decks: PlanDeck[] = [];
      for (let d = 0; d < TIMING_DECKS; d++) {
        const cards = new Set<number>();
        // Skewed card popularity, as in the corpus: low ids are played far more often.
        while (cards.size < TIMING_DECK_CARDS) cards.add(1 + Math.floor(TIMING_CARDS * random() ** 2));
        decks.push({ key: `c${d % 3000}`, identity: d % 32, cards: [...cards] });
      }
      const k = Number(process.env.PLANS_TIMING_K ?? 300);
      const iterations = Number(process.env.PLANS_TIMING_ITERATIONS ?? 3);
      const started = performance.now();
      const fit = fitPlans({ decks, background: true, k, iterations, seed: 1, rateSmoothing: FIT.rateSmoothing });
      const seconds = (performance.now() - started) / 1000;
      const heapMb = process.memoryUsage().heapUsed / 2 ** 20;
      const external = process.memoryUsage().arrayBuffers / 2 ** 20;
      console.log(
        `plans timing: ${fit.info.decks} decks × ${fit.info.cards} cards, ${fit.info.nonzeros} nonzeros, K ${k}, ` +
          `${iterations} iterations in ${seconds.toFixed(1)} s (${(seconds / iterations).toFixed(1)} s each); ` +
          `heap ${heapMb.toFixed(0)} MB, array buffers ${external.toFixed(0)} MB`,
      );
      expect(fit.info.decks).toBe(TIMING_DECKS);
    },
    TIMING_TIMEOUT_MS,
  );
});
