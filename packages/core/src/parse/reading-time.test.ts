import { describe, expect, it } from 'vitest';
import type { ResolvedLine } from '../contract';
import { parseCollectionExport } from './collection';
import { readCsvExport } from './collection-csv';
import { looksLikeCsv, parseCsvExport } from './csv';
import { parseDecklist } from './decklist';
import { decklistFromFile } from './decklist-file';
import { parseDek } from './dek';
import { applyLineFixes, skippedLines } from './line-fixes';

/** The longest decklist the server takes (`parseDeckInputSchema`). */
const PASTE_CHARS = 20_000;
/** A big collection file. */
const FILE_CHARS = 2_000_000;
/** Far above what reading either takes, and far below what a pattern that backtracks takes. */
const MAX_READ_MS = 1_000;

const filled = (unit: string, chars: number) => unit.repeat(Math.ceil(chars / unit.length)).slice(0, chars);
const elapsed = (read: () => unknown) => {
  const start = performance.now();
  read();
  return performance.now() - start;
};

/** Runs a pattern tries again from each of its characters, and marks that open and never close. */
const RUNS = [
  ' ',
  '\t',
  '\r',
  'a',
  'a ',
  '1',
  ' x1',
  '[',
  '[a]',
  '[{',
  '(',
  '(1',
  ' (AB) 1',
  '*F*',
  ' ^',
  ' ^a^',
  ' #',
  '<',
  '<1>',
  '//',
  '(foil) ',
];

describe('reading time', () => {
  it.each(RUNS)('a pasted line of %j', (unit) => {
    for (const start of ['a', '1 a', '1 a [', '1 a [x{']) {
      const text = `${start}${filled(unit, PASTE_CHARS)}1`;
      expect(elapsed(() => parseDecklist(text))).toBeLessThan(MAX_READ_MS);
    }
  });

  it('a pasted list of nothing but headings', () => {
    for (const unit of ['a (2)\n', 'a:\n\n', '1 a\nb\n\n', 'Tokens\n']) {
      expect(elapsed(() => parseDecklist(filled(unit, PASTE_CHARS)))).toBeLessThan(MAX_READ_MS);
    }
  });

  it.each([' ', '\t', '"', ',', '{', '0', '.0'])('a CSV file of %j', (unit) => {
    const run = filled(unit, FILE_CHARS);
    for (const text of [
      run,
      `sep=,\n${run}!`,
      `Name,Quantity,Category,Number\nSol Ring,1,${run}!`,
      `Name,Quantity,Category,Number\nSol Ring,1,,${run}!`,
    ]) {
      expect(elapsed(() => looksLikeCsv(text, () => true))).toBeLessThan(MAX_READ_MS);
      expect(elapsed(() => parseCsvExport(text))).toBeLessThan(MAX_READ_MS);
      expect(elapsed(() => readCsvExport(text))).toBeLessThan(MAX_READ_MS);
      expect(elapsed(() => decklistFromFile(text))).toBeLessThan(MAX_READ_MS);
    }
  });

  it.each(['<Cards ', '<Cards "', `<Cards "" '`, '<Cards Name="a" ', 'a', 'a=', ' ', '&a'])('a .dek file of %j', (unit) => {
    const run = filled(unit, FILE_CHARS);
    for (const text of [`<Deck>${run}`, `<Deck><Cards ${run}>`, `<Deck><Cards Name="${run}" />`]) {
      expect(elapsed(() => parseDek(text))).toBeLessThan(MAX_READ_MS);
      expect(elapsed(() => decklistFromFile(text))).toBeLessThan(MAX_READ_MS);
    }
  });

  it.each([' ', 'a ', '[a]', '(1'])('a collection file of one line of %j', (unit) => {
    const text = `a${filled(unit, FILE_CHARS)}1`;
    expect(elapsed(() => parseCollectionExport(text))).toBeLessThan(MAX_READ_MS);
  });

  it('fixes and skips in a paste of the shortest lines', () => {
    const lines = parseDecklist(filled('1 a\n', PASTE_CHARS)).lines.map((line): ResolvedLine => ({
      line,
      resolution: { status: 'unresolved', suggestions: [] },
    }));
    const fixes = new Map(lines.map(({ line }) => [line.lineNo, line.lineNo % 2 ? null : 'Sol Ring']));
    expect(elapsed(() => [applyLineFixes(lines, fixes), skippedLines(lines, fixes)])).toBeLessThan(MAX_READ_MS);
  });
});
