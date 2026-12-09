import { describe, expect, it } from 'vitest';
import { easeDeckScores, fitEase, neighbourIndex } from '@mtg/core/scoring';
import { CUT_ARMS, easeCutOrders } from './eval-holdout';

const OPTIONS = { lambdaShare: 0.5, minSupport: 1, maxItems: 100 };
const DECKS = [
  [1, 2, 3, 4],
  [1, 2, 3, 5],
  [1, 2, 6],
  [2, 3, 4, 6],
  [1, 4, 5, 6],
  [3, 4, 5],
  [1, 2, 3, 6],
];
const { ease: EASE, outsideFirst: OUTSIDE_FIRST, fused: FUSED, rate: RATE, outsideThenRate: OUTSIDE_THEN_RATE } = CUT_ARMS;
/** A play rate per card for the controls: higher ids are played more. */
const RATE_OF = (id: number) => id / 100;

describe('easeCutOrders', () => {
  const model = fitEase(DECKS, OPTIONS)!;
  const noCopies = neighbourIndex([]);

  it('orders the deck lowest EASE score first, each card scored from the rest of the deck', () => {
    const cutDeck = [1, 2, 3, 5];
    const orders = easeCutOrders(cutDeck, [], { model, own: true, copies: noCopies }, cutDeck, RATE_OF);
    const scores = easeDeckScores(model, cutDeck);
    expect(orders.get(EASE)).toEqual([...cutDeck].sort((a, b) => scores.get(a)! - scores.get(b)!));
  });

  it('puts a card outside the model first in its row, and at the mean score in the plain one', () => {
    const orders = easeCutOrders([1, 2, 3, 5, 99], [], { model, own: true, copies: noCopies }, [1, 2, 3, 5], RATE_OF);
    expect(orders.get(OUTSIDE_FIRST)?.[0]).toBe(99);
    expect(orders.get(EASE)?.[0]).not.toBe(99);
    expect(orders.get(FUSED)).toHaveLength(5);
    expect(orders.get(RATE)).toEqual([1, 2, 3, 5, 99]);
    expect(orders.get(OUTSIDE_THEN_RATE)).toEqual([99, 1, 2, 3, 5]);
  });

  it("takes the graded deck's near copies out of the model first", () => {
    const graded = [1, 2, 3, 6];
    // The last training deck is the graded deck itself: its downdate must equal a model fitted without it.
    const lambdaShare = (OPTIONS.lambdaShare * DECKS.length) / (DECKS.length - 1);
    const without = fitEase(DECKS.slice(0, -1), { ...OPTIONS, lambdaShare })!;
    const cutDeck = [...graded, 5];
    const guarded = easeCutOrders(cutDeck, [], { model, own: true, copies: neighbourIndex(DECKS) }, graded, RATE_OF);
    const scores = easeDeckScores(without, cutDeck);
    expect(guarded.get(EASE)).toEqual([...cutDeck].sort((a, b) => scores.get(a)! - scores.get(b)!));
  });

  it("falls back to today's cuts in every EASE arm without a model, and to play rate in the controls", () => {
    const orders = easeCutOrders([1, 2, 3], [3, 1], { model: null, own: false, copies: noCopies }, [1, 2, 3], RATE_OF);
    for (const arm of [EASE, OUTSIDE_FIRST, FUSED]) expect(orders.get(arm)).toEqual([3, 1]);
    for (const arm of [RATE, OUTSIDE_THEN_RATE]) expect(orders.get(arm)).toEqual([1, 2, 3]);
  });
});
