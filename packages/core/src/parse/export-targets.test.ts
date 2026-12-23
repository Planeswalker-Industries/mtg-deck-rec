import { describe, expect, it } from 'vitest';
import type { Finish } from '../contract';
import { parseCollectionText } from './collection';
import type { CollectionExportRow } from './collection-export';
import { conditionGrade } from './conditions';
import { parseDecklist } from './decklist';
import { EXPORT_BOARD, type DeckExportEntry } from './decklist-export';
import { decklistFromFile } from './decklist-file';
import {
  cardsWithoutPrinting,
  COLLECTION_EXPORT_TARGETS,
  DECK_EXPORT_TARGETS,
  type CollectionExportTargetId,
  type DeckExportTargetId,
} from './export-targets';

const card = (
  name: string,
  printing?: [setCode: string, collectorNumber: string],
  more: Partial<DeckExportEntry> = {},
): DeckExportEntry => ({
  name,
  quantity: 1,
  commander: false,
  ...(printing ? { setCode: printing[0], collectorNumber: printing[1] } : {}),
  ...more,
});

/** The cards Moxfield and Archidekt were given on 2026-12-23. */
const DECK: DeckExportEntry[] = [
  card('Thrasios, Triton Hero', ['SPG', '16'], { commander: true }),
  card('Tymna the Weaver', ['FCA', '18'], { commander: true }),
  card('Lurrus of the Dream-Den', ['IKO', '355'], { companion: true }),
  card('Cori Mountain Monastery', ['PTDM', '252p']),
  card('Counterspell', ['PLST', 'CMR-395']),
  card('Delver of Secrets // Insectile Aberration', ['MID', '47']),
  card('Fire // Ice', ['DMR', '215']),
  card('Sol Ring', ['CMM', '703'], { finish: 'foil' }),
  card('Swords to Plowshares', ['STA', '10'], { finish: 'etched' }),
  card('Island', undefined, { quantity: 3 }),
];

const target = <Id extends string, T extends { id: Id }>(targets: readonly T[], id: Id): T => {
  const found = targets.find((t) => t.id === id);
  if (!found) throw new Error(`No target ${id}`);
  return found;
};
const deckFor = (id: DeckExportTargetId, entries = DECK) => target(DECK_EXPORT_TARGETS, id).format(entries);
const collectionFor = (id: CollectionExportTargetId, rows = ROWS) => target(COLLECTION_EXPORT_TARGETS, id).format(rows);

describe('DECK_EXPORT_TARGETS', () => {
  it('writes what Moxfield and Archidekt accepted', () => {
    const accepted = [
      'Commander',
      '1 Thrasios, Triton Hero (SPG) 16',
      '1 Tymna the Weaver (FCA) 18',
      '',
      'Deck',
      '1 Cori Mountain Monastery (PTDM) 252p',
      '1 Counterspell (PLST) CMR-395',
      '1 Delver of Secrets // Insectile Aberration (MID) 47',
      '1 Fire // Ice (DMR) 215',
      '3 Island',
      '1 Sol Ring (CMM) 703 *F*',
      '1 Swords to Plowshares (STA) 10 *E*',
      '',
      'Sideboard',
      '1 Lurrus of the Dream-Den (IKO) 355',
      '',
    ].join('\n');
    expect(deckFor('moxfield')).toBe(accepted);
    expect(deckFor('archidekt')).toBe(accepted);
  });

  it("writes ManaBox's comment headings", () => {
    expect(
      deckFor('manabox')
        .split('\n')
        .filter((line) => line.startsWith('//')),
    ).toEqual(['// COMMANDER', '// MAINBOARD', '// SIDEBOARD']);
  });

  it('writes names only for MTGGoldfish', () => {
    expect(deckFor('mtggoldfish')).not.toMatch(/[(*]/);
  });

  it('leaves out the heading of an empty block', () => {
    expect(deckFor('moxfield', [card('Sol Ring')])).toBe('Deck\n1 Sol Ring\n');
  });

  const PRINTINGS: readonly DeckExportTargetId[] = ['moxfield', 'archidekt', 'manabox', 'csv'];
  const FINISHES: readonly DeckExportTargetId[] = ['moxfield', 'archidekt', 'manabox'];
  const OWN: readonly DeckExportTargetId[] = ['txt', 'csv'];

  it.each(DECK_EXPORT_TARGETS)('$label reads back as the same deck', ({ id, format }) => {
    const { lines } = parseDecklist(decklistFromFile(format(DECK)));
    const back = new Map(lines.map((line) => [line.name, line]));
    expect(back.size).toBe(DECK.length);
    for (const entry of DECK) {
      const companion = OWN.includes(id) ? EXPORT_BOARD.companion : 'sideboard';
      const line = back.get(entry.name);
      expect(line).toMatchObject({
        quantity: entry.quantity,
        section: entry.commander ? 'commander' : entry.companion ? companion : 'main',
      });
      const printing = PRINTINGS.includes(id) ? [entry.setCode, entry.collectorNumber] : [undefined, undefined];
      expect([line?.setCode, line?.collectorNumber]).toEqual(printing);
      expect(line?.finish).toBe(FINISHES.includes(id) ? entry.finish : undefined);
    }
  });
});

const row = (name: string, printing: [string, string] | null, more: Partial<CollectionExportRow> = {}): CollectionExportRow => ({
  name,
  setCode: printing?.[0] ?? null,
  collectorNumber: printing?.[1] ?? null,
  finish: 'nonfoil',
  quantity: 1,
  scryfallId: null,
  condition: 'NM',
  lang: 'en',
  ...more,
});

const ROWS: CollectionExportRow[] = [
  row('Arcane Signet', null, { quantity: 2 }),
  row('Counterspell', ['PLST', 'CMR-395'], { condition: 'good', lang: 'es' }),
  row('Delver of Secrets // Insectile Aberration', ['MID', '47'], { condition: 'Heavily Played', lang: 'zhs' }),
  row('Sol Ring', ['C21', '263'], { quantity: 4, scryfallId: '4cbc6901-6a4a-4d0a-83ea-7eefa3b35021', condition: 'near_mint', lang: 'ja' }),
  row('Swords to Plowshares', ['STA', '10'], { finish: 'etched', condition: 'Damaged', lang: 'zht' }),
  row('Thrasios, Triton Hero', ['SPG', '16'], { finish: 'foil', condition: 'MP', lang: 'de' }),
];

const TOKENS: CollectionExportRow[] = [
  row('Incubator // Phyrexian', ['TFRC', '13'], { scryfallId: '7b7f2e3a-ec43-4408-affd-a09338566ce3' }),
  row('Treasure', ['TFRA', '15'], { finish: 'foil', quantity: 3, scryfallId: '03992f88-7a15-4234-9bed-b7617d7ff09c' }),
];

describe('cardsWithoutPrinting', () => {
  it('counts each card with neither a set nor a printing once', () => {
    const rows = [
      ...ROWS,
      row('Arcane Signet', null, { finish: 'foil' }),
      row('Island', null),
      row('Forest', null, { scryfallId: 'an-id' }),
    ];
    expect(cardsWithoutPrinting(rows)).toBe(2);
  });
});

describe('COLLECTION_EXPORT_TARGETS', () => {
  it("writes Moxfield's own columns, conditions and languages", () => {
    expect(collectionFor('moxfield').split('\r\n')).toEqual([
      'Count,Name,Edition,Condition,Language,Foil,Collector Number',
      '2,Arcane Signet,,Near Mint,English,,',
      '1,Counterspell,PLST,Good (Lightly Played),Spanish,,CMR-395',
      '1,Delver of Secrets // Insectile Aberration,MID,Heavily Played,Chinese,,47',
      '4,Sol Ring,C21,Near Mint,Japanese,,263',
      '1,Swords to Plowshares,STA,Damaged,Traditional Chinese,etched,10',
      '1,"Thrasios, Triton Hero",SPG,Played,German,foil,16',
      '',
    ]);
  });

  it("writes ManaBox's columns and words", () => {
    const lines = collectionFor('manabox').split('\r\n');
    expect(lines[0]).toBe('Name,Set code,Collector number,Foil,Quantity,Scryfall ID,Condition,Language');
    expect(lines[4]).toBe('Sol Ring,C21,263,normal,4,4cbc6901-6a4a-4d0a-83ea-7eefa3b35021,near_mint,ja');
    expect(lines[5]).toBe('Swords to Plowshares,STA,10,etched,1,,poor,zh_TW');
  });

  it("gives Archidekt every column of ManaBox's export, in its order", () => {
    const lines = collectionFor('archidekt').split('\r\n');
    expect(lines[0]).toBe(
      'Binder Name,Binder Type,Name,Set code,Set name,Collector number,Foil,Rarity,Quantity,ManaBox ID,Scryfall ID,Purchase price,Misprint,Altered,Signed,Condition,Language,Proxy,Purchase price currency,Added',
    );
    expect(lines[6]).toBe(',,"Thrasios, Triton Hero",SPG,,16,foil,,1,,,,false,false,false,light_played,de,false,,');
  });

  it.each(['moxfield', 'archidekt', 'manabox'] as const)('%s never carries a condition or language it has no word for', (id) => {
    const csv = collectionFor(id, [row('Sol Ring', ['C21', '263'], { condition: '=HYPERLINK("x")', lang: '-x' })]);
    expect(csv).not.toMatch(/HYPERLINK|-x/);
    expect(parseCollectionText(csv)).toMatchObject([{ name: 'Sol Ring', quantity: 1 }]);
    expect(conditionGrade(parseCollectionText(csv)[0]?.condition ?? '')).toBe('near_mint');
  });

  it.each(COLLECTION_EXPORT_TARGETS)('$label reads back as the same copies', ({ id, format }) => {
    const back = parseCollectionText(format(ROWS));
    const kept = (name: string, setCode: string | undefined, collectorNumber: string | undefined, finish: Finish, quantity: number) => ({
      name,
      setCode,
      collectorNumber,
      finish,
      quantity,
    });
    expect(back.map((r) => kept(r.name ?? '', r.setCode, r.collectorNumber, r.finish ?? 'nonfoil', r.quantity))).toEqual(
      ROWS.map((r) => kept(r.name, r.setCode ?? undefined, r.collectorNumber ?? undefined, r.finish, r.quantity)),
    );
    if (id === 'txt') return;
    expect(back.map((r) => r.lang)).toEqual(ROWS.map((r) => r.lang));
    expect(back.map((r) => conditionGrade(r.condition ?? ''))).toEqual(ROWS.map((r) => conditionGrade(r.condition)));
  });

  // A token matches by its id or its set and number, never by name, so a format without them would lose it.
  it.each(COLLECTION_EXPORT_TARGETS)('$label names the printing of a token', ({ format }) => {
    const back = parseCollectionText(format(TOKENS));
    expect(back.map((r) => [r.name, r.setCode, r.collectorNumber, r.finish ?? 'nonfoil', r.quantity])).toEqual([
      ['Incubator // Phyrexian', 'TFRC', '13', 'nonfoil', 1],
      ['Treasure', 'TFRA', '15', 'foil', 3],
    ]);
    expect(cardsWithoutPrinting(TOKENS)).toBe(0);
  });
});
