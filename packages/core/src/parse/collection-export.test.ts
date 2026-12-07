import { describe, expect, it } from 'vitest';
import { parseCollectionText as parseCollection } from './collection';
import { collectionCsv, collectionText, type CollectionExportRow } from './collection-export';

const rows: CollectionExportRow[] = [
  {
    name: 'Sol Ring',
    setCode: 'C21',
    collectorNumber: '263',
    finish: 'nonfoil',
    quantity: 4,
    scryfallId: 'fc817e07-c1f3-469f-9cf7-0945dea7400f',
    condition: 'NM',
    lang: 'en',
  },
  {
    name: 'Arcane Signet',
    setCode: null,
    collectorNumber: null,
    finish: 'nonfoil',
    quantity: 2,
    scryfallId: null,
    condition: 'NM',
    lang: 'en',
  },
  {
    name: 'Page, Loose Leaf',
    setCode: 'GRN',
    collectorNumber: '248',
    finish: 'foil',
    quantity: 1,
    scryfallId: null,
    condition: 'LP',
    lang: 'en',
  },
  {
    name: 'Sol Ring',
    setCode: 'CMM',
    collectorNumber: '410',
    finish: 'etched',
    quantity: 1,
    scryfallId: null,
    condition: '=HYPERLINK("x")',
    lang: 'de',
  },
];

describe('collectionCsv', () => {
  it('writes headers our own import reads, sorted by name, CRLF lines', () => {
    const csv = collectionCsv(rows);
    const lines = csv.trimEnd().split('\r\n');
    expect(lines[0]).toBe('Name,Set code,Collector number,Foil,Quantity,Scryfall ID,Condition,Language');
    expect(lines[1]).toBe('Arcane Signet,,,normal,2,,NM,en');
    expect(lines[2]).toBe('"Page, Loose Leaf",GRN,248,foil,1,,LP,en');
  });
  it('defuses a spreadsheet formula in the condition, which came from an import', () => {
    expect(collectionCsv(rows)).toContain(`"'=HYPERLINK(""x"")"`);
  });
  it('re-imports as the same copies', () => {
    const back = parseCollection(collectionCsv(rows));
    expect(back.map((r) => [r.name, r.setCode, r.collectorNumber, r.finish ?? 'nonfoil', r.quantity])).toEqual([
      ['Arcane Signet', undefined, undefined, 'nonfoil', 2],
      ['Page, Loose Leaf', 'GRN', '248', 'foil', 1],
      ['Sol Ring', 'C21', '263', 'nonfoil', 4],
      ['Sol Ring', 'CMM', '410', 'etched', 1],
    ]);
  });
});

describe('collectionText', () => {
  it('writes one line per printing with set, number and finish marks', () => {
    expect(collectionText(rows).split('\n')).toEqual([
      '2 Arcane Signet',
      '1 Page, Loose Leaf (GRN) 248 *F*',
      '4 Sol Ring (C21) 263',
      '1 Sol Ring (CMM) 410 *E*',
      '',
    ]);
  });
  it('re-imports as the same copies', () => {
    const back = parseCollection(collectionText(rows));
    expect(back.map((r) => [r.name, r.quantity, r.finish ?? 'nonfoil'])).toEqual([
      ['Arcane Signet', 2, 'nonfoil'],
      ['Page, Loose Leaf', 1, 'foil'],
      ['Sol Ring', 4, 'nonfoil'],
      ['Sol Ring', 1, 'etched'],
    ]);
  });
});
