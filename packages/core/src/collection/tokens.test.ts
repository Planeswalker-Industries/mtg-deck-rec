import { describe, expect, it } from 'vitest';
import type { Finish, ResolvedTokenRow, TokenPrinting, TokenPrintingId } from '../contract';
import { tokenEntries } from './tokens';

const images = { front: { small: 's', normal: 'n', large: 'l', artCrop: 'a' }, back: null };
const printing = (id: string, name: string, setCode = 'TFRA', collectorNumber = '1'): TokenPrinting => ({
  id: id as TokenPrintingId,
  name,
  typeLine: 'Token',
  setCode,
  collectorNumber,
  images,
});
const row = (id: string, quantity: number, finish: Finish = 'nonfoil', condition = 'NM'): ResolvedTokenRow => ({
  rowNo: 1,
  tokenPrintingId: id as TokenPrintingId,
  finish,
  condition,
  lang: 'en',
  quantity,
});

describe('tokenEntries', () => {
  it('keeps a tile per printing, so two arts of one token stay apart', () => {
    const entries = tokenEntries(
      [row('b', 1), row('a', 2), row('c', 1)],
      [printing('b', 'Treasure', 'TFRA', '15'), printing('a', 'Treasure', 'TFRA', '9'), printing('c', 'Food')],
    );
    expect(entries.map((e) => [e.token.id, e.quantity])).toEqual([
      ['c', 1],
      ['a', 2],
      ['b', 1],
    ]);
  });

  it('folds conditions together and lists finishes by copies', () => {
    const [entry] = tokenEntries([row('a', 1), row('a', 1, 'nonfoil', 'LP'), row('a', 5, 'foil')], [printing('a', 'Treasure')]);
    expect(entry?.quantity).toBe(7);
    expect(entry?.copies).toEqual([
      { finish: 'foil', quantity: 5 },
      { finish: 'nonfoil', quantity: 2 },
    ]);
  });

  it('leaves out a printing with no copies and a copy with no printing', () => {
    expect(tokenEntries([row('gone', 1)], [printing('a', 'Treasure')])).toEqual([]);
  });
});
