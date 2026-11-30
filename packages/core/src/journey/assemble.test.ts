import { describe, expect, it } from 'vitest';
import type { CardId } from '../contract';
import { checklistProgress, parseFoundIds, serializeFoundIds, toggleFoundId } from './assemble';

const id = (n: number) => n as CardId;
const DECK = new Set([id(1), id(2), id(3)]);

describe('parseFoundIds', () => {
  it('reads nothing found from an empty or missing value', () => {
    expect(parseFoundIds(null, DECK)).toEqual([]);
    expect(parseFoundIds('', DECK)).toEqual([]);
  });

  it('reads nothing found from a damaged or foreign value', () => {
    expect(parseFoundIds('[1,', DECK)).toEqual([]);
    expect(parseFoundIds('{"found":[1]}', DECK)).toEqual([]);
    expect(parseFoundIds('"1"', DECK)).toEqual([]);
  });

  it('keeps ids in the deck, in stored order, once each', () => {
    expect(parseFoundIds('[3,1,3,"2",9,null]', DECK)).toEqual([id(3), id(1)]);
  });

  it('round-trips through serializeFoundIds', () => {
    expect(parseFoundIds(serializeFoundIds([id(2), id(1)]), DECK)).toEqual([id(2), id(1)]);
  });
});

describe('toggleFoundId', () => {
  it('finds a card, then unfinds it', () => {
    const found = toggleFoundId([id(1)], id(2));
    expect(found).toEqual([id(1), id(2)]);
    expect(toggleFoundId(found, id(1))).toEqual([id(2)]);
  });
});

describe('checklistProgress', () => {
  it('counts copies, so a line of four finds four', () => {
    const lines = [
      { id: id(1), quantity: 1 },
      { id: id(2), quantity: 4 },
      { id: id(3), quantity: 1 },
    ];
    expect(checklistProgress(lines, new Set([id(2)]))).toEqual({ found: 4, total: 6 });
    expect(checklistProgress(lines, new Set())).toEqual({ found: 0, total: 6 });
    expect(checklistProgress([], new Set())).toEqual({ found: 0, total: 0 });
  });
});
