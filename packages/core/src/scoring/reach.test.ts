import { describe, expect, it } from 'vitest';
import type { Bracket } from '../contract';
import { reachBracket, type ReachCard, type ReachInput } from './reach';

const spell = (id: number, score: number, more: Partial<ReachCard> = {}): ReachCard => ({ id, score, lines: [], rate: 0, usd: 0, ...more });
const byId = (cards: ReachCard[]) => new Map(cards.map((card) => [card.id, card]));
const NO_LIMITS: ReachInput['limits'] = { gameChangers: null, extraTurns: null };

/** Ten spells scored 0.1 to 1, in a deck with room for nothing more. */
const deck = Array.from({ length: 10 }, (_, i) => spell(i + 1, (i + 1) / 10));
const combo = { pieces: [21, 22] };
const holds = (ids: readonly number[], pieces: readonly number[]) => pieces.every((id) => ids.includes(id));

function input(more: Partial<ReachInput> = {}): ReachInput {
  return {
    asked: 4,
    removable: deck,
    fixed: [],
    candidates: byId([spell(21, 0.3), spell(22, 0.3)]),
    targets: [],
    open: 0,
    spend: undefined,
    combos: [combo],
    limits: NO_LIMITS,
    read: (ids): Bracket => (holds(ids, combo.pieces) ? 4 : 2),
    power: null,
    ...more,
  };
}

describe('reachBracket', () => {
  it('brings in a complete combo for the spells the deck misses least', () => {
    expect(reachBracket(input())).toEqual({ by: 'combo', add: [21, 22], cut: [1, 2] });
  });

  it('adds only the piece the deck lacks, and never cuts the one it holds', () => {
    const change = reachBracket(input({ removable: [...deck, spell(21, 0)], candidates: byId([spell(22, 0.3)]) }));
    expect(change).toEqual({ by: 'combo', add: [22], cut: [1] });
  });

  it('fills an empty slot before it cuts anything', () => {
    expect(reachBracket(input({ open: 1 }))?.cut).toEqual([1]);
    expect(reachBracket(input({ open: 2 }))?.cut).toEqual([]);
  });

  it("never touches the player's own cards", () => {
    expect(reachBracket(input({ fixed: deck.slice(0, 9), removable: [spell(10, 1)] }))).toBeNull();
    expect(reachBracket(input({ fixed: deck.slice(0, 8), removable: deck.slice(8) }))?.cut).toEqual([9, 10]);
  });

  it('spends what the player has and no more, with money back for a bought card that goes', () => {
    const candidates = byId([spell(21, 0.3), spell(22, 0.3, { usd: 5 })]);
    expect(reachBracket(input({ candidates, spend: 4 }))).toBeNull();
    expect(reachBracket(input({ candidates, spend: 5 }))?.add).toEqual([21, 22]);
    const bought = [spell(1, 0.1, { usd: 2 }), ...deck.slice(1)];
    expect(reachBracket(input({ candidates, spend: 3, removable: bought }))?.add).toEqual([21, 22]);
  });

  it('leaves a combo that lands anywhere but on the bracket', () => {
    expect(reachBracket(input({ asked: 3 }))).toBeNull();
    const second = { pieces: [23, 24] };
    const read = (ids: readonly number[]): Bracket => (holds(ids, combo.pieces) ? 5 : holds(ids, second.pieces) ? 4 : 2);
    const candidates = byId([21, 22, 23, 24].map((id) => spell(id, 0.3)));
    expect(reachBracket(input({ combos: [combo, second], candidates, read }))?.add).toEqual(second.pieces);
  });

  it('keeps deck stats in their bands before it saves score', () => {
    // Line 0 holds exactly the fewest it may (target 8, band 6 to 10): its weakest card stays, a stronger one off it goes.
    const removable = [...Array.from({ length: 6 }, (_, i) => spell(i + 1, 0.1, { lines: [0] })), ...deck.slice(6)];
    expect(reachBracket(input({ removable, targets: [8] }))?.cut).toEqual([7, 8]);
  });

  it('takes as many Game Changers as the bracket needs, best first, and none when there are too few', () => {
    const is = (id: number) => id >= 31;
    const read = (ids: readonly number[]): Bracket => (ids.filter(is).length >= 1 ? 3 : 2);
    const limits = { gameChangers: { is, needed: 1 }, extraTurns: null };
    const candidates = byId([spell(31, 0.2), spell(32, 0.25)]);
    expect(reachBracket(input({ asked: 3, combos: [], candidates, limits, read }))).toEqual({ by: 'gameChangers', add: [32], cut: [1] });
    expect(
      reachBracket(input({ asked: 3, combos: [], candidates, limits: { ...limits, gameChangers: { is, needed: 3 } }, read })),
    ).toBeNull();
  });

  it('passes over a Game Changer the bracket or the budget rules out for one that fits', () => {
    const is = (id: number) => id >= 31;
    // Card 31 is fast mana: over the bracket by itself, though it scores best.
    const read = (ids: readonly number[]): Bracket => (ids.includes(31) ? 4 : ids.filter(is).length >= 1 ? 3 : 2);
    const one = { gameChangers: { is, needed: 1 }, extraTurns: null };
    expect(
      reachBracket(input({ asked: 3, combos: [], candidates: byId([spell(31, 0.9), spell(32, 0.2)]), limits: one, read })),
    ).toMatchObject({ add: [32] });
    const two = { gameChangers: { is, needed: 2 }, extraTurns: null };
    const priced = byId([spell(33, 0.9, { usd: 9 }), spell(34, 0.8, { usd: 9 }), spell(35, 0.1, { usd: 1 })]);
    const pair = (ids: readonly number[]): Bracket => (ids.filter(is).length >= 2 ? 3 : 2);
    expect(reachBracket(input({ asked: 3, combos: [], candidates: priced, limits: two, read: pair, spend: 10 }))?.add).toEqual([33, 35]);
    expect(reachBracket(input({ asked: 3, combos: [], candidates: priced, limits: two, read: pair, spend: 9 }))).toBeNull();
  });

  it('finds a combo it can pay for behind any number it cannot', () => {
    const dear = Array.from({ length: 60 }, (_, i) => spell(100 + i, 0.5, { usd: 50 }));
    const combos = [...dear.map((card) => ({ pieces: [card.id] })), combo];
    const candidates = byId([...dear, spell(21, 0.3), spell(22, 0.3)]);
    expect(reachBracket(input({ candidates, combos, spend: 5 }))?.add).toEqual([21, 22]);
  });

  describe('by power', () => {
    const share = (ids: readonly number[], rates: ReadonlyMap<number, number>) =>
      ids.reduce((total, id) => total + (rates.get(id) ?? 0), 0) / ids.length;
    const strong = [spell(41, 0.4, { rate: 0.5 }), spell(42, 0.05, { rate: 0.5 }), spell(43, 0.4, { rate: 0.9 })];
    const rates = new Map(strong.map((card) => [card.id, card.rate]));
    const byPower = (target: number, ceiling: number): Partial<ReachInput> => ({
      asked: 3,
      combos: [],
      candidates: byId(strong),
      power: { target, ceiling },
      read: (ids) => (share(ids, rates) >= ceiling ? 4 : share(ids, rates) >= target ? 3 : 2),
    });

    it('trades for the power that costs least score, and stops once it is there', () => {
      expect(reachBracket(input(byPower(0.05, 0.08)))).toEqual({ by: 'power', add: [41], cut: [1] });
    });

    it('does not spend its trades on crumbs', () => {
      // Thirty better-scoring cards with next to no power, and one that settles it.
      const crumbs = Array.from({ length: 30 }, (_, i) => spell(200 + i, 1.5, { rate: 0.0001 }));
      const settles = spell(41, 0.1, { rate: 0.9 });
      const all = new Map([...crumbs, settles].map((card) => [card.id, card.rate]));
      const change = reachBracket(
        input({
          ...byPower(0.08, 0.2),
          candidates: byId([...crumbs, settles]),
          read: (ids) => (share(ids, all) >= 0.2 ? 4 : share(ids, all) >= 0.08 ? 3 : 2),
        }),
      );
      expect(change).toMatchObject({ by: 'power', add: [41] });
    });

    it("does not count the player's lands, as the power reading doesn't", () => {
      const kept = Array.from({ length: 30 }, (_, i) => spell(300 + i, 0, { land: true }));
      const spellsOnly = (ids: readonly number[]) => ids.filter((id) => id < 300);
      const asked = byPower(0.05, 0.08);
      const change = reachBracket(input({ ...asked, fixed: kept, read: (ids) => asked.read!(spellsOnly(ids)) }));
      expect(change).toEqual({ by: 'power', add: [41], cut: [1] });
    });

    it('stays under the next bracket', () => {
      // One mild card is short and any second one, or card 43 alone, is past the ceiling; with more room two fit.
      expect(reachBracket(input(byPower(0.06, 0.085)))).toBeNull();
      expect(reachBracket(input(byPower(0.08, 0.12)))?.add).toEqual([41, 42]);
    });
  });

  it('takes what the rules name first: a combo, then extra turns, and stronger cards only when neither is there', () => {
    const turn = (id: number) => id >= 51 && id <= 52;
    const rates = new Map([[61, 0.9]]);
    const read = (ids: readonly number[]): Bracket =>
      holds(ids, combo.pieces) || ids.filter(turn).length >= 2 || ids.includes(61) ? 4 : 2;
    // The strong card would cost the deck least, and the extra turns less than the combo.
    const strong = spell(61, 2, { rate: rates.get(61)! });
    const candidates = byId([spell(21, 0.1), spell(22, 0.1), spell(51, 0.9), spell(52, 0.9), strong]);
    const limits = { gameChangers: null, extraTurns: { is: turn, needed: 2 } };
    const power = { target: 0.05, ceiling: 1 };
    expect(reachBracket(input({ candidates, limits, read, power }))?.by).toBe('combo');
    expect(reachBracket(input({ candidates, limits, read, power, combos: [] }))?.by).toBe('extraTurns');
    expect(reachBracket(input({ candidates, read, power, combos: [] }))).toEqual({ by: 'power', add: [61], cut: [1] });
  });
});
