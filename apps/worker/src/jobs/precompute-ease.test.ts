import { describe, expect, it } from 'vitest';
import { EasePool } from '../lib/ease-pool';
import { easeFitDecks, easeFitHash, easeFitPlan, runEaseBatches, type EaseSettings, type ModelKey } from './precompute-ease';

const options = { lambdaShare: 0.25, minSupport: 2, maxItems: 1000 };
const settings: EaseSettings = {
  enabled: false,
  scheduled: false,
  generation: 1,
  links: 50,
  ridgeShare: 0.25,
  minSupport: 2,
  maxItems: 1000,
  minDecks: 3,
  refreshDays: 30,
};
const commander: ModelKey = { commanderKey: 7, commanders: [11], identity: null };
const colour: ModelKey = { commanderKey: null, commanders: null, identity: 3 };
const twoDecks = [
  [1, 2],
  [2, 3],
];
const threeDecks = [...twoDecks, [1, 3]];

describe('EASE fit inputs', () => {
  it('uses the first source of a cross-post and retains the winning source’s repeated decks', () => {
    const deck = { card_ids: [3, 100, 1], content_hash: 'same-deck' };
    expect(
      easeFitDecks(
        [
          { ...deck, source: 'a' },
          { ...deck, source: 'b' },
          { ...deck, source: 'a' },
          { card_ids: [1, 2], content_hash: 'different-deck', source: 'b' },
        ],
        new Set([1, 2, 3]),
      ),
    ).toEqual([
      [1, 3],
      [1, 3],
      [1, 2],
    ]);
  });

  it('ignores deck order and tracks settings, multiplicity, and the forced generation', () => {
    const left = [1, 2];
    const right = [3, 4];
    const hash = easeFitHash([left, right], options, 1, 50);
    expect(easeFitHash([right, left], options, 1, 50)).toEqual(hash);
    expect(easeFitHash([left, left, right], options, 1, 50)).not.toEqual(hash);
    expect(easeFitHash([left, right], options, 2, 50)).not.toEqual(hash);
    expect(easeFitHash([left, right], options, 1, 25)).not.toEqual(hash);
    expect(easeFitHash([left, right], options, 1, null)).not.toEqual(hash);
    expect(easeFitHash([left, right], { ...options, lambdaShare: 0.5 }, 1, 50)).not.toEqual(hash);
  });
});

describe('EASE fit pool', () => {
  it('fits through a worker thread', async () => {
    const pool = new EasePool(1);
    try {
      const model = await pool.fit(
        [
          [1, 2],
          [1, 2],
        ],
        options,
      );
      expect([...model!.items]).toEqual([1, 2]);
      expect(model!.p[0]).toBeCloseTo(0.6);
      expect(model!.p[1]).toBeCloseTo(-0.4);
    } finally {
      await pool.close();
    }
  });

  it('settles both running and queued work when the pool closes', async () => {
    const pool = new EasePool(1);
    const settled = Promise.allSettled([pool.invert(new Float64Array([1]), 1), pool.invert(new Float64Array([1]), 1)]);
    await pool.close();
    expect((await settled).map((outcome) => outcome.status)).toEqual(['rejected', 'rejected']);
    await expect(pool.invert(new Float64Array([1]), 1)).rejects.toThrow('pool closed');
  });
});

describe('EASE fit plan', () => {
  it('retires a commander model under the deck floor, never a colour model', () => {
    expect(easeFitPlan(twoDecks, commander, { deck_hash: Buffer.alloc(32) }, settings)).toEqual({ kind: 'removed' });
    expect(easeFitPlan(twoDecks, commander, null, settings)).toEqual({ kind: 'removed' });
    expect(easeFitPlan(twoDecks, colour, null, settings).kind).toBe('fit');
  });

  it('keeps a model whose inputs match and refits one whose decks, links or generation moved', () => {
    const fit = easeFitPlan(threeDecks, commander, null, settings);
    if (fit.kind !== 'fit') throw new Error('expected a fit');
    const prior = { deck_hash: fit.hash };
    expect(easeFitPlan([...threeDecks].reverse(), commander, prior, settings)).toEqual({ kind: 'unchanged' });
    expect(easeFitPlan([...threeDecks, [1, 2]], commander, prior, settings).kind).toBe('fit');
    expect(easeFitPlan(threeDecks, commander, prior, { ...settings, links: 25 }).kind).toBe('fit');
    expect(easeFitPlan(threeDecks, commander, prior, { ...settings, generation: 2 }).kind).toBe('fit');
  });

  it('ignores the links setting for a colour model', () => {
    const fit = easeFitPlan(threeDecks, colour, null, settings);
    if (fit.kind !== 'fit') throw new Error('expected a fit');
    expect(easeFitPlan(threeDecks, colour, { deck_hash: fit.hash }, { ...settings, links: 25 })).toEqual({ kind: 'unchanged' });
  });
});

describe('EASE run batches', () => {
  it('merges every target in order, one batch at a time', async () => {
    const merged: number[] = [];
    let batches = 0;
    await runEaseBatches(
      [1, 2, 3, 4, 5],
      2,
      async (n) => n * 10,
      async (n) => void merged.push(n),
      {
        afterBatch: async () => void batches++,
      },
    );
    expect(merged).toEqual([10, 20, 30, 40, 50]);
    expect(batches).toBe(3);
  });

  it('stops between merges on abort, leaving the rest unmerged', async () => {
    const stop = new AbortController();
    const merged: number[] = [];
    await runEaseBatches(
      [1, 2, 3, 4, 5, 6],
      2,
      async (n) => n,
      async (n) => {
        merged.push(n);
        if (n === 3) stop.abort();
      },
      { signal: stop.signal },
    );
    expect(merged).toEqual([1, 2, 3]);
  });

  it('merges nothing once aborted before it starts', async () => {
    const stop = new AbortController();
    stop.abort();
    const merged: number[] = [];
    await runEaseBatches(
      [1, 2],
      2,
      async (n) => n,
      async (n) => void merged.push(n),
      { signal: stop.signal },
    );
    expect(merged).toEqual([]);
  });

  it('fails the run at a failed fit, keeping the whole models merged before it', async () => {
    const merged: number[] = [];
    await expect(
      runEaseBatches(
        [1, 2, 3],
        2,
        async (n) => {
          if (n === 2) throw new Error('fit failed');
          return n;
        },
        async (n) => void merged.push(n),
      ),
    ).rejects.toThrow('fit failed');
    expect(merged).toEqual([1]);
  });
});
