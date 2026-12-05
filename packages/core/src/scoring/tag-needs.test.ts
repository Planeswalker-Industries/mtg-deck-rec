import { describe, expect, it } from 'vitest';
import { seededRandom } from './evaluate';
import { solveSymmetric } from './learned';
import {
  fitTagNeeds,
  GramAccumulator,
  moveFeatures,
  floorSigma,
  needsState,
  SIGMA_FLOOR_CARDS,
  sparsifyTopK,
  symmetricInverse,
  type NeedsMove,
  type TagNeedsModel,
} from './tag-needs';

/** The plan's bar for the constrained fit against the brute-force ridge. */
const FIT_TOLERANCE = 1e-10;
/** Incremental move features against a full recompute: a few rescales of O(1) values, so float noise only. */
const MOVE_TOLERANCE = 1e-9;

const maxAbsDiff = (a: ArrayLike<number>, b: ArrayLike<number>) => {
  let m = 0;
  for (let i = 0; i < a.length; i++) m = Math.max(m, Math.abs((a[i] ?? 0) - (b[i] ?? 0)));
  return m;
};

describe('GramAccumulator', () => {
  it('builds XᵀX and XᵀY from sparse rows, with weights', () => {
    const acc = new GramAccumulator(3, 2);
    acc.add({ indices: [2, 0], values: [1, 2] }, { indices: [1], values: [3] });
    acc.add({ indices: [1], values: [4] }, { indices: [0, 1], values: [1, 1] }, 0.5);
    const x = [
      [2, 0, 1],
      [0, 4, 0],
    ];
    const y = [
      [0, 3],
      [1, 1],
    ];
    const w = [1, 0.5];
    const gram = acc.gram();
    for (let i = 0; i < 3; i++)
      for (let j = 0; j < 3; j++) {
        const want = x.reduce((s, row, r) => s + (w[r] ?? 0) * (row[i] ?? 0) * (row[j] ?? 0), 0);
        expect(gram[i * 3 + j]).toBeCloseTo(want, 12);
      }
    for (let i = 0; i < 3; i++)
      for (let j = 0; j < 2; j++) {
        const want = x.reduce((s, row, r) => s + (w[r] ?? 0) * (row[i] ?? 0) * (y[r]?.[j] ?? 0), 0);
        expect(acc.xty[i * 2 + j]).toBeCloseTo(want, 12);
      }
    expect(acc.rows).toBe(2);
  });

  it('refuses a row with a repeated input column, and still takes the next row', () => {
    const acc = new GramAccumulator(3, 1);
    expect(() => acc.add({ indices: [2, 1, 2], values: [1, 1, 1] }, { indices: [], values: [] })).toThrow();
    expect(() => acc.add({ indices: [1], values: [1] }, { indices: [0], values: [1] })).not.toThrow();
  });

  it('refuses columns out of range', () => {
    const acc = new GramAccumulator(3, 2);
    expect(() => acc.add({ indices: [3], values: [1] }, { indices: [], values: [] })).toThrow();
    expect(() => acc.add({ indices: [0], values: [1] }, { indices: [2], values: [1] })).toThrow();
  });
});

describe('symmetricInverse', () => {
  it('inverts a positive definite matrix', () => {
    const a = Float64Array.from([4, 1, 0.5, 1, 3, 0.2, 0.5, 0.2, 2]);
    const inv = symmetricInverse(a, 3);
    for (let i = 0; i < 3; i++)
      for (let j = 0; j < 3; j++) {
        let s = 0;
        for (let k = 0; k < 3; k++) s += (a[i * 3 + k] ?? 0) * (inv[k * 3 + j] ?? 0);
        expect(s).toBeCloseTo(i === j ? 1 : 0, 12);
      }
  });
});

describe('fitTagNeeds', () => {
  // 5 deck-tag columns (also the outputs), then 3 non-deck columns (commander tags, band, trigger families).
  const TAGS = 5;
  const INPUTS = 8;
  const ROWS = 80;
  // Overlapping families: each holds its own tag, as an ancestor/descendant closure would.
  const FAMILIES: readonly (readonly number[])[] = [[0, 1], [0, 1, 2], [1, 2], [3], [3, 4]];

  const rand = seededRandom(7);
  const x = Array.from({ length: ROWS }, () => Array.from({ length: INPUTS }, () => (rand() < 0.4 ? 0 : rand())));
  const y = Array.from({ length: ROWS }, () => Array.from({ length: TAGS }, () => rand()));
  const lambda = Float64Array.from({ length: INPUTS }, (_, i) => 0.3 + 0.2 * i);
  const acc = new GramAccumulator(INPUTS, TAGS);
  for (let r = 0; r < ROWS; r++) {
    const xi: number[] = [];
    const xv: number[] = [];
    x[r]?.forEach((v, i) => {
      if (v !== 0) {
        xi.push(i);
        xv.push(v);
      }
    });
    acc.add({ indices: xi, values: xv }, { indices: [0, 1, 2, 3, 4], values: y[r] ?? [] });
  }
  const gram = acc.gram();

  it('equals a brute-force ridge that drops each output family’s columns', () => {
    const b = fitTagNeeds({
      xtx: gram,
      xty: acc.xty,
      inputs: INPUTS,
      outputs: TAGS,
      lambda,
      family: (j) => FAMILIES[j] ?? [],
    });
    for (let j = 0; j < TAGS; j++) {
      const dropped = new Set(FAMILIES[j]);
      const kept = Array.from({ length: INPUTS }, (_, i) => i).filter((i) => !dropped.has(i));
      const k = kept.length;
      const a = new Float64Array(k * k);
      const rhs = new Float64Array(k);
      kept.forEach((p, pi) => {
        kept.forEach((q, qi) => {
          a[pi * k + qi] = (gram[p * INPUTS + q] ?? 0) + (p === q ? (lambda[p] ?? 0) : 0);
        });
        rhs[pi] = acc.xty[p * TAGS + j] ?? 0;
      });
      const brute = solveSymmetric(a, rhs, k);
      kept.forEach((p, pi) => {
        expect(Math.abs((b[p * TAGS + j] ?? 0) - (brute[pi] ?? 0))).toBeLessThan(FIT_TOLERANCE);
      });
      for (const p of dropped) expect(b[p * TAGS + j]).toBe(0);
    }
  });

  it('takes a family that lists a tag twice, as a closure with cycles can', () => {
    const fit = (family: (j: number) => readonly number[]) =>
      fitTagNeeds({ xtx: gram, xty: acc.xty, inputs: INPUTS, outputs: TAGS, lambda, family });
    const once = fit((j) => FAMILIES[j] ?? []);
    const twice = fit((j) => [j, ...(FAMILIES[j] ?? []), j]);
    // The dedupe reorders the family, so the small solve runs in another order: equal up to float noise.
    expect(maxAbsDiff(twice, once)).toBeLessThan(FIT_TOLERANCE);
  });

  it('never constrains a non-deck column', () => {
    expect(() => fitTagNeeds({ xtx: gram, xty: acc.xty, inputs: INPUTS, outputs: TAGS, lambda: 1, family: () => [0, TAGS] })).toThrow();
  });
});

describe('sparsifyTopK', () => {
  it('keeps each output’s k largest-magnitude input weights', () => {
    // 4 inputs × 2 outputs, row-major.
    const b = Float64Array.from([0.1, -5, -3, 0.2, 2, 0.3, 0.5, 4]);
    const s = sparsifyTopK(b, 4, 2, 2);
    expect(Array.from(s)).toEqual([0, -5, -3, 0, 2, 0, 0, 4]);
  });

  it('breaks a tie toward the lower input', () => {
    const b = Float64Array.from([1, -1, 1]);
    expect(Array.from(sparsifyTopK(b, 3, 1, 1))).toEqual([1, 0, 0]);
  });

  it('ranks by magnitude times the input scale', () => {
    // One output: input 0 has the largest weight but a rare input (scale 0.1); input 2's contribution is larger.
    const b = Float64Array.from([5, 1, 2]);
    expect(Array.from(sparsifyTopK(b, 3, 1, 1, { scale: [0.1, 1, 1] }))).toEqual([0, 0, 2]);
  });

  it('always keeps the inputs named, beyond k', () => {
    const b = Float64Array.from([0.1, -5, -3, 0.2, 2, 0.3, 0.5, 4]);
    // Input 3 is kept for both outputs; the k = 1 others are the largest of inputs 0–2.
    const s = sparsifyTopK(b, 4, 2, 1, { keep: (input) => input === 3 });
    expect(Array.from(s)).toEqual([0, -5, -3, 0, 0, 0, 0.5, 4]);
  });
});

describe('needs and move features', () => {
  const TAGS = 5;
  const EXTRA = 2;
  const INPUTS = TAGS + EXTRA;
  const SLOTS = 60;
  const rand = seededRandom(11);
  const randomModel = (): TagNeedsModel => ({
    tags: TAGS,
    inputs: INPUTS,
    weights: Float64Array.from({ length: INPUTS * TAGS }, () => rand() * 2 - 0.5),
  });
  const z = [1, 0.5];
  // Some below the floor, so the floor is exercised everywhere.
  const sigmaHat = [0.4, 2, 1.5, 0.2, 3];
  const sigma = sigmaHat.map((s) => Math.max(s, SIGMA_FLOOR_CARDS));

  /** ŷ from scratch: N · (x / n · B_x + z · B_z). */
  const fullNeeds = (model: TagNeedsModel, counts: readonly number[], cards: number) =>
    Array.from({ length: TAGS }, (_, t) => {
      let v = 0;
      for (let e = 0; e < EXTRA; e++) v += (z[e] ?? 0) * (model.weights[(TAGS + e) * TAGS + t] ?? 0);
      if (cards > 0) for (let s = 0; s < TAGS; s++) v += ((counts[s] ?? 0) / cards) * (model.weights[s * TAGS + t] ?? 0);
      return SLOTS * v;
    });
  /** Removes a card's own row from its own tags' needs, in a deck of `cards` cards that holds it. */
  const withoutSelf = (model: TagNeedsModel, needs: number[], card: readonly number[], cards: number) =>
    needs.map((v, t) => (card.includes(t) ? v - (SLOTS / cards) * card.reduce((s, c) => s + (model.weights[c * TAGS + t] ?? 0), 0) : v));
  const scores = (needs: readonly number[], counts: readonly number[]) => {
    let shortfall = 0;
    let surplus = 0;
    needs.forEach((v, t) => {
      const r = (v - (counts[t] ?? 0)) / (sigma[t] ?? 1);
      if (r > 0) shortfall += r * r;
      else surplus += r * r;
    });
    return { shortfall, surplus };
  };
  const apply = (counts: readonly number[], add: readonly number[], cut: readonly number[]) =>
    counts.map((v, t) => v + (add.includes(t) ? 1 : 0) - (cut.includes(t) ? 1 : 0));

  /** Expected features by full recompute, optionally removing self-feedback the way the design defines it. */
  const oracle = (
    model: TagNeedsModel,
    counts: readonly number[],
    cards: number,
    move: { arriving: readonly number[] | null; leaving: readonly number[] | null },
    removeSelf: boolean,
  ) => {
    const after = apply(counts, move.arriving ?? [], move.leaving ?? []);
    const cardsAfter = cards + (move.arriving ? 1 : 0) - (move.leaving ? 1 : 0);
    const rawBefore = fullNeeds(model, counts, cards);
    const rawAfter = fullNeeds(model, after, cardsAfter);
    const before = removeSelf && move.leaving ? withoutSelf(model, rawBefore, move.leaving, cards) : rawBefore;
    const needsAfter = removeSelf && move.arriving ? withoutSelf(model, rawAfter, move.arriving, cardsAfter) : rawAfter;
    const s0 = scores(before, counts);
    const s1 = scores(needsAfter, after);
    const own = new Set([...(move.arriving ?? []), ...(move.leaving ?? [])]);
    let needCreated = 0;
    for (let t = 0; t < TAGS; t++) if (!own.has(t)) needCreated += Math.max(0, (rawAfter[t] ?? 0) - (rawBefore[t] ?? 0)) / (sigma[t] ?? 1);
    return { shortfallDelta: s0.shortfall - s1.shortfall, surplusDelta: s1.surplus - s0.surplus, needCreated };
  };

  const counts = [3, 1, 4, 0, 2];
  const cards = 20;
  const cases: { name: string; move: NeedsMove; arriving: number[] | null; leaving: number[] | null }[] = [
    { name: 'add', move: { kind: 'add', card: [0, 3] }, arriving: [0, 3], leaving: null },
    { name: 'cut', move: { kind: 'cut', card: [1, 2] }, arriving: null, leaving: [1, 2] },
    {
      name: 'swap',
      move: { kind: 'swap', cardOut: [2, 4], cardIn: [0, 2] },
      arriving: [0, 2],
      leaving: [2, 4],
    },
  ];

  for (const c of cases) {
    it(`${c.name}: incremental features equal a full recompute`, () => {
      const model = randomModel();
      const state = needsState({ counts, cards }, model, z, SLOTS, sigmaHat);
      const got = moveFeatures(state, c.move, { selfFeedback: true });
      const want = oracle(model, counts, cards, c, false);
      expect(Math.abs(got.shortfallDelta - want.shortfallDelta)).toBeLessThan(MOVE_TOLERANCE);
      expect(Math.abs(got.surplusDelta - want.surplusDelta)).toBeLessThan(MOVE_TOLERANCE);
      expect(Math.abs(got.needCreated - want.needCreated)).toBeLessThan(MOVE_TOLERANCE);
    });

    it(`${c.name}: self-feedback removal matches the design's ŷ*`, () => {
      const model = randomModel();
      const state = needsState({ counts, cards }, model, z, SLOTS, sigmaHat);
      const got = moveFeatures(state, c.move);
      const want = oracle(model, counts, cards, c, true);
      expect(Math.abs(got.shortfallDelta - want.shortfallDelta)).toBeLessThan(MOVE_TOLERANCE);
      expect(Math.abs(got.surplusDelta - want.surplusDelta)).toBeLessThan(MOVE_TOLERANCE);
      expect(Math.abs(got.needCreated - want.needCreated)).toBeLessThan(MOVE_TOLERANCE);
    });
  }

  it('adds the first card to a commander-only deck', () => {
    const model = randomModel();
    const empty = [0, 0, 0, 0, 0];
    const state = needsState({ counts: empty, cards: 0 }, model, z, SLOTS, sigmaHat);
    const move = { arriving: [1, 4], leaving: null };
    const got = moveFeatures(state, { kind: 'add', card: [1, 4] }, { selfFeedback: true });
    const want = oracle(model, empty, 0, move, false);
    expect(Math.abs(got.shortfallDelta - want.shortfallDelta)).toBeLessThan(MOVE_TOLERANCE);
    expect(Math.abs(got.surplusDelta - want.surplusDelta)).toBeLessThan(MOVE_TOLERANCE);
  });

  /**
   * A card's own row must not raise its own tags' need. When the deck holds no other card with the card's tags, removing
   * self-feedback is the same as zeroing B[s, t] for s and t among the card's tags: check both directions.
   */
  describe("a card's own row doesn't raise its own tags' need", () => {
    const card = [0, 3];
    const zeroedOwn = (model: TagNeedsModel): TagNeedsModel => {
      const weights = Float64Array.from(model.weights);
      for (const s of card) for (const t of card) weights[s * TAGS + t] = 0;
      return { ...model, weights };
    };

    it('for the arriving card', () => {
      const model = randomModel();
      // No tag-0 or tag-3 card in the deck, so the card's row is the only one feeding those tags after the add.
      const before = [0, 2, 4, 0, 1];
      const got = moveFeatures(needsState({ counts: before, cards }, model, z, SLOTS, sigmaHat), { kind: 'add', card });
      const zeroed = zeroedOwn(model);
      const want = moveFeatures(
        needsState({ counts: before, cards }, zeroed, z, SLOTS, sigmaHat),
        { kind: 'add', card },
        {
          selfFeedback: true,
        },
      );
      expect(Math.abs(got.shortfallDelta - want.shortfallDelta)).toBeLessThan(MOVE_TOLERANCE);
      expect(Math.abs(got.surplusDelta - want.surplusDelta)).toBeLessThan(MOVE_TOLERANCE);
    });

    it('for the leaving card', () => {
      const model = randomModel();
      // The card is the deck's only tag-0 and tag-3 card.
      const before = [1, 2, 4, 1, 1];
      const got = moveFeatures(needsState({ counts: before, cards }, model, z, SLOTS, sigmaHat), { kind: 'cut', card });
      const zeroed = zeroedOwn(model);
      const want = moveFeatures(
        needsState({ counts: before, cards }, zeroed, z, SLOTS, sigmaHat),
        { kind: 'cut', card },
        {
          selfFeedback: true,
        },
      );
      expect(Math.abs(got.shortfallDelta - want.shortfallDelta)).toBeLessThan(MOVE_TOLERANCE);
      expect(Math.abs(got.surplusDelta - want.surplusDelta)).toBeLessThan(MOVE_TOLERANCE);
    });
  });

  it('need created ignores the card’s own tags', () => {
    // Only the card's row matters: it raises its own tag 0 strongly and tag 1 a little; nothing else moves.
    const weights = new Float64Array(INPUTS * TAGS);
    weights[0 * TAGS + 0] = 5;
    weights[0 * TAGS + 1] = 0.5;
    const model: TagNeedsModel = { tags: TAGS, inputs: INPUTS, weights };
    const deck = [0, 0, 0, 0, 0];
    const state = needsState({ counts: deck, cards }, model, [0, 0], SLOTS, sigmaHat);
    const got = moveFeatures(state, { kind: 'add', card: [0] });
    // Tag 1's need goes from 0 to N/(n+1)·0.5; tag 0's larger rise is the card's own and doesn't count.
    expect(got.needCreated).toBeCloseTo(((SLOTS / (cards + 1)) * 0.5) / (sigma[1] ?? 1), 12);
  });

  it('the fixed-ŷ option holds ŷ at ŷ(D), less the leaving card’s own row unless self-feedback is on', () => {
    const model = randomModel();
    const state = needsState({ counts, cards }, model, z, SLOTS, sigmaHat);
    const needs = fullNeeds(model, counts, cards);
    for (const c of cases)
      for (const selfFeedback of [true, false]) {
        const held = !selfFeedback && c.leaving ? withoutSelf(model, needs, c.leaving, cards) : needs;
        const got = moveFeatures(state, c.move, { fixedNeeds: true, selfFeedback });
        const after = apply(counts, c.arriving ?? [], c.leaving ?? []);
        const s0 = scores(held, counts);
        const s1 = scores(held, after);
        expect(Math.abs(got.shortfallDelta - (s0.shortfall - s1.shortfall))).toBeLessThan(MOVE_TOLERANCE);
        expect(Math.abs(got.surplusDelta - (s1.surplus - s0.surplus))).toBeLessThan(MOVE_TOLERANCE);
        expect(got.needCreated).toBe(0);
      }
  });

  it('floors σ at one card', () => {
    expect(SIGMA_FLOOR_CARDS).toBe(1);
    expect(Array.from(floorSigma([0.2, 1.5], 0.5))).toEqual([0.5, 1.5]);
    const state = needsState({ counts, cards }, randomModel(), z, SLOTS, sigmaHat);
    expect(Array.from(state.sigma)).toEqual(sigma);
  });
});
