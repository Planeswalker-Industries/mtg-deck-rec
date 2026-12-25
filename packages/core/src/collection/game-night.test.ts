import { describe, expect, it } from 'vitest';
import {
  basicsNeeded,
  tableCodes,
  tableSegment,
  dealFullTable,
  dealTable,
  freeCopies,
  seatCommanders,
  splitContested,
  withoutCopies,
  type DealtSeat,
  type SeatCandidate,
} from './game-night';

const seat = (slug: string, commander: number, identity: string): SeatCandidate => ({
  slug,
  commanders: [commander],
  identity: identity as SeatCandidate['identity'],
});
const DECK_SIZE = 4;

/** A build that takes the cards its seat ranks highest, of those it may use. */
function builder(ranking: Record<string, readonly number[]>, size = DECK_SIZE) {
  return async (s: SeatCandidate, copies: Map<number, number>): Promise<DealtSeat<{ open: number }>> => {
    const picks = (ranking[s.slug] ?? [])
      .filter((id) => (copies.get(id) ?? 0) > 0)
      .slice(0, size)
      .map((cardId, i) => ({ cardId, score: 1 - i / 10 }));
    return { build: { open: size - picks.length }, picks };
  };
}
const used = (table: readonly DealtSeat<unknown>[]) => {
  const counts = new Map<number, number>();
  for (const { picks } of table) for (const { cardId } of picks) counts.set(cardId, (counts.get(cardId) ?? 0) + 1);
  return counts;
};
const ones = (ids: readonly number[]) => new Map(ids.map((id) => [id, 1]));

const A = seat('a', 101, 'WU');
const B = seat('b', 102, 'WU');
const C = seat('c', 103, 'BR');

describe('seatCommanders', () => {
  it('seats the best match first, then one of other colours over a closer match of the same', () => {
    expect(seatCommanders([A, B, C], 2).map((s) => s.slug)).toEqual(['a', 'c']);
  });
  it('keeps the seats taken and never seats one commander twice', () => {
    const pair: SeatCandidate = { slug: 'a-c', commanders: [101, 103], identity: 'WUBR' };
    expect(seatCommanders([A, pair, B], 3, [C]).map((s) => s.slug)).toEqual(['c', 'a', 'b']);
  });
  it('seats fewer when the candidates run out', () => {
    expect(seatCommanders([A], 4)).toEqual([A]);
    expect(seatCommanders([], 4)).toEqual([]);
  });
});

describe('copies', () => {
  it('leaves out copies in built decks and cards with none free', () => {
    expect(
      freeCopies(
        new Map([
          [1, 2],
          [2, 1],
        ]),
        new Map([
          [1, 1],
          [2, 1],
        ]),
      ),
    ).toEqual(new Map([[1, 1]]));
  });
  it('takes one copy per use', () => {
    expect(withoutCopies(new Map([[1, 3]]), [1, 1, 9])).toEqual(new Map([[1, 1]]));
  });
});

describe('splitContested', () => {
  const pick = (cardId: number, score = 0.5) => ({ cardId, score });
  it('gives contested cards out in turn rather than all to one seat', () => {
    const holders = splitContested(
      [
        [pick(1, 0.9), pick(2, 0.9)],
        [pick(1), pick(2)],
      ],
      ones([1, 2]),
    );
    expect(holders).toEqual(
      new Map([
        [1, [0]],
        [2, [1]],
      ]),
    );
  });
  it('lets every seat have a card there are copies enough of', () => {
    expect(splitContested([[pick(1)], [pick(1)]], new Map([[1, 2]])).get(1)).toEqual([0, 1]);
  });
});

describe('dealTable', () => {
  const ranking = { a: [1, 2, 3, 4, 5, 6], b: [1, 2, 3, 4, 7, 8], c: [1, 2, 9, 10, 11, 12] };
  const cards = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];

  it('never uses a copy twice, commanders included', async () => {
    const owned = ones([...cards, 101, 102, 103]);
    const table = await dealTable([A, B, C], owned, builder({ ...ranking, a: [102, ...ranking.a] }));
    for (const [id, n] of used(table)) expect(n).toBeLessThanOrEqual(owned.get(id) ?? 0);
    expect(used(table).has(102)).toBe(false);
  });
  it('splits the cards two seats both want evenly, and still fills every deck', async () => {
    const table = await dealTable([A, B, C], ones(cards), builder(ranking));
    const shared = table.map(({ picks }) => picks.filter(({ cardId }) => cardId <= 4).length);
    expect(shared).toEqual([2, 2, 0]);
    expect(table.map(({ picks }) => picks.length)).toEqual([4, 4, 4]);
  });
  it('uses each copy of a card owned more than once', async () => {
    const owned = new Map([...ones(cards), [1, 3]]);
    expect(used(await dealTable([A, B, C], owned, builder(ranking))).get(1)).toBe(3);
  });
  it('rejects when a build fails', async () => {
    await expect(dealTable([A], ones(cards), () => Promise.reject(new Error('down')))).rejects.toThrow('down');
  });
});

describe('dealFullTable', () => {
  const openOf = (build: { open: number }) => build.open;
  it('leaves nobody out when every deck is full', async () => {
    const table = await dealFullTable([A, C], ones([1, 2, 3, 4, 5, 6, 7, 8]), builder({ a: [1, 2, 3, 4], c: [5, 6, 7, 8] }), openOf);
    expect(table.seats).toEqual([A, C]);
    expect(table.shortBy).toBeNull();
  });
  it('drops the shortest deck, says by how much, and deals its cards to the rest', async () => {
    // b can only ever hold two cards; a and c want one of them each.
    const table = await dealFullTable(
      [A, B, C],
      ones([1, 2, 3, 4, 5, 6, 7, 8]),
      builder({ a: [1, 2, 3, 4], b: [1, 5], c: [5, 6, 7, 8] }),
      openOf,
    );
    expect(table.seats).toEqual([A, C]);
    expect(table.dealt.every(({ build }) => build.open === 0)).toBe(true);
    expect(table.shortBy).toBeGreaterThanOrEqual(2);
  });
  it('comes back empty when no deck can be filled', async () => {
    expect(await dealFullTable([A], ones([1]), builder({ a: [1] }), openOf)).toEqual({ seats: [], dealt: [], shortBy: 3 });
  });
});

describe("a table's address", () => {
  const codes = ['y4t7DgyztvIN', 'K1OU6HyaSAc9', 'XrME4yvmJmS0', '4Ddtaz5KwTo2'];
  it('reads back the codes it was made of, in order, each once', () => {
    expect(tableCodes(tableSegment(codes))).toEqual(codes);
    expect(tableCodes(tableSegment(['y4t7DgyztvIN', 'y4t7DgyztvIN', 'K1OU6HyaSAc9']))).toEqual(codes.slice(0, 2));
  });
  it('refuses what could never be one, so it costs no query', () => {
    for (const bad of ['', 'short', 'y4t7DgyztvIN-', 'y4t7DgyztvIN-../decks', tableSegment([...codes, 'aaaaaaaaaaaa'])])
      expect(tableCodes(bad), bad).toBeNull();
  });
});

describe('basicsNeeded', () => {
  it("adds up the table's basic lands, most first", () => {
    const land = (name: string, quantity: number) => ({ card: { name }, quantity });
    expect(basicsNeeded([{ basics: [land('Island', 5), land('Swamp', 9)] }, { basics: [land('Island', 6)] }])).toEqual([
      { name: 'Island', quantity: 11 },
      { name: 'Swamp', quantity: 9 },
    ]);
  });
});
