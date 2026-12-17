import { describe, expect, it } from 'vitest';
import { EasePool } from '../lib/ease-pool';
import { easeFitDecks, easeFitHash } from './precompute-ease';

const options = { lambdaShare: 0.25, minSupport: 2, maxItems: 1000 };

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
