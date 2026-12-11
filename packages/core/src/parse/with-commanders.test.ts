import { describe, expect, it } from 'vitest';
import type { CardId, CardSummary, DeckSection, ResolvedLine } from '../contract';
import { withCommanders } from './with-commanders';

const line = (id: number, name: string, section: DeckSection, quantity = 1): ResolvedLine => ({
  line: { lineNo: id, raw: `${quantity} ${name}`, quantity, name, section, flags: [] },
  resolution: { status: 'resolved', card: { id: id as CardId, name } as CardSummary, via: 'exact' },
});
const sections = (lines: ResolvedLine[]) => lines.map((l) => [l.line.name, l.line.section, l.line.quantity]);

describe('withCommanders', () => {
  it('puts the picked card in the command zone and the guessed one back in the deck', () => {
    const lines = [line(1, 'Sol Ring', 'commander'), line(2, 'Arcane Signet', 'main'), line(3, 'Chulane, Teller of Tales', 'main')];
    expect(sections(withCommanders(lines, [3 as CardId]))).toEqual([
      ['Chulane, Teller of Tales', 'commander', 1],
      ['Sol Ring', 'main', 1],
      ['Arcane Signet', 'main', 1],
    ]);
  });

  it('keeps the full quantity of a card that goes back to the deck', () => {
    const lines = [line(1, 'Island', 'commander', 5), line(2, 'Chulane, Teller of Tales', 'main')];
    expect(sections(withCommanders(lines, [2 as CardId]))[1]).toEqual(['Island', 'main', 5]);
  });

  it('takes a pair in the order picked and leaves the companion and sideboard where they were', () => {
    const lines = [
      line(1, 'Sol Ring', 'main'),
      line(2, 'Tymna the Weaver', 'main'),
      line(3, 'Thrasios, Triton Hero', 'main'),
      line(4, 'Lurrus of the Dream-Den', 'companion'),
      line(5, 'Counterspell', 'sideboard'),
    ];
    expect(sections(withCommanders(lines, [3 as CardId, 2 as CardId]))).toEqual([
      ['Thrasios, Triton Hero', 'commander', 1],
      ['Tymna the Weaver', 'commander', 1],
      ['Sol Ring', 'main', 1],
      ['Lurrus of the Dream-Den', 'companion', 1],
      ['Counterspell', 'sideboard', 1],
    ]);
  });
});
