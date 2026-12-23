import { describe, expect, it } from 'vitest';
import type { CardSummary, ResolvedLine } from '../contract';
import { parseDecklist } from './decklist';
import { applyLineFixes, decklistOf, skippedLines } from './line-fixes';

/** The text's lines as the server answers them, with the lines named in `bad` matching no card. */
const resolve = (text: string, bad: readonly string[] = []): ResolvedLine[] =>
  parseDecklist(text).lines.map((line) => ({
    line,
    resolution: bad.includes(line.name)
      ? { status: 'unresolved', suggestions: [] }
      : { status: 'resolved', card: { name: line.name } as CardSummary, via: 'exact' },
  }));
const lineNo = (lines: readonly ResolvedLine[], name: string) => lines.find((l) => l.line.name === name)!.line.lineNo;
const read = (text: string) => parseDecklist(text, { askForCommander: true }).lines.map((l) => `${l.section}: ${l.quantity} ${l.name}`);

describe('applyLineFixes', () => {
  it("keeps a fixed line's quantity and section and drops its printing", () => {
    const lines = resolve('Commander\n1 Chulane, Teler of Tales (ELD) 326\n\nDeck\n4 Fier (DMR) 215 *F*\n1 Sol Ring (CMM) 400 *F*', [
      'Chulane, Teler of Tales',
      'Fier',
    ]);
    const fixes = new Map([
      [lineNo(lines, 'Chulane, Teler of Tales'), 'Chulane, Teller of Tales'],
      [lineNo(lines, 'Fier'), 'Fire // Ice'],
    ]);
    expect(applyLineFixes(lines, fixes)).toBe('Commander\n1 Chulane, Teller of Tales\n\nDeck\n4 Fire // Ice\n1 Sol Ring (CMM) 400 *F*\n');
  });

  it('leaves skipped lines out', () => {
    const lines = resolve('Commander\n1 Chulane, Teller of Tales\n\nDeck\n1 qwerty\n1 Sol Ring', ['qwerty']);
    const fixes = new Map([[lineNo(lines, 'qwerty'), null]]);
    expect(read(applyLineFixes(lines, fixes))).toEqual(['commander: 1 Chulane, Teller of Tales', 'main: 1 Sol Ring']);
    expect(skippedLines(lines, fixes)).toEqual(['1 qwerty']);
  });

  it('never puts the next card in the place of a skipped commander', () => {
    const lines = resolve('1 Chulane, Teler of Tales\n1 Thrasios, Triton Hero\n1 Sol Ring', ['Chulane, Teler of Tales']);
    expect(lines[0]?.line.section).toBe('commander');
    const text = applyLineFixes(lines, new Map([[lineNo(lines, 'Chulane, Teler of Tales'), null]]));
    expect(read(text)).toEqual(['main: 1 Thrasios, Triton Hero', 'main: 1 Sol Ring']);
  });

  it('does not let a mark on another line bring a commander back', () => {
    const lines = resolve('Commander\n1 qwerty\n\nDeck\n1 Thrasios, Triton Hero *CMDR*\n1 Sol Ring [Commander{top}]', ['qwerty']);
    expect(read(applyLineFixes(lines, new Map([[lineNo(lines, 'qwerty'), null]])))).toEqual([
      'main: 1 Thrasios, Triton Hero',
      'main: 1 Sol Ring',
    ]);
  });

  it('keeps every section, whatever put a card there', () => {
    const text =
      '1 Chulane, Teller of Tales *CMDR*\n1 Sol Rnig\n1 Opt [Maybeboard{noDeck}]\nSB: 1 Counterspell\n\nCompanion\n1 Lurrus of the Dream-Den';
    const lines = resolve(text, ['Sol Rnig']);
    expect(read(applyLineFixes(lines, new Map([[lineNo(lines, 'Sol Rnig'), 'Sol Ring']])))).toEqual([
      'commander: 1 Chulane, Teller of Tales',
      'companion: 1 Lurrus of the Dream-Den',
      'main: 1 Sol Ring',
      'sideboard: 1 Counterspell',
      'maybeboard: 1 Opt',
    ]);
  });

  it('gives a card typed without a quantity its one copy, so it is not taken for a heading again', () => {
    const lines = resolve('Commander\n1 Chulane, Teller of Tales\n\nDeck\n1 Opt\nSol Ring\n1 Sol Rnig', ['Sol Rnig']);
    expect(applyLineFixes(lines, new Map([[lineNo(lines, 'Sol Rnig'), null]]))).toContain('1 Opt\n1 Sol Ring\n');
  });
});

describe('decklistOf', () => {
  it('leaves an unread line as it was typed', () => {
    expect(decklistOf(resolve('Commander\n1 Chulane, Teller of Tales\nDeck\n2x Sol Rnig (CMM) 400', ['Sol Rnig']))).toBe(
      'Commander\n1 Chulane, Teller of Tales\n\nDeck\n2x Sol Rnig (CMM) 400\n',
    );
  });
});
