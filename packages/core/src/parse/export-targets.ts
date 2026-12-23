import type { Finish } from '../contract';
import { collectionCsv, collectionText, FINISH_WORD, sortedRows, type CollectionExportRow } from './collection-export';
import { conditionGrade, type ConditionGrade } from './conditions';
import {
  boardEntries,
  csvField,
  decklistCsv,
  decklistText,
  EXPORT_BOARD,
  FINISH_MARK,
  nameLine,
  printingLine,
  type DeckExportEntry,
  type ExportBoard,
} from './decklist-export';
import { languageCode } from './languages';

/** Where a deck or a collection can go, and the format that place reads. `txt` and `csv` are files for anywhere else. */
export interface ExportTarget<Id extends string, Row> {
  id: Id;
  label: string;
  /** Text the player copies and pastes there, or a file they download and pick there. */
  delivery: 'copy' | 'file';
  /** The file name's extension; for copied text, the one it has when it is downloaded instead. */
  extension: 'txt' | 'csv';
  /** The page to take it to. */
  importUrl?: string;
  /** `importUrl` is a guide that shows where Import is, not the import itself: ManaBox is an app. */
  importIsGuide?: true;
  /** What the player picks there as the file's format, when that isn't the site's own name. */
  importAs?: string;
  /** The site can't place a row that names no printing: it refuses the row or asks about it. Such rows are still written. */
  needsPrinting?: boolean;
  format: (rows: readonly Row[]) => string;
}

type DeckLine = (entry: DeckExportEntry) => string;

const withFinish: DeckLine = (e) => printingLine(e) + FINISH_MARK[e.finish ?? 'nonfoil'];

/** The blocks a site's list is written in. The companion goes in the sideboard: neither Moxfield nor Archidekt reads "Companion". */
const SITE_BLOCKS: readonly (readonly [title: string, board: ExportBoard])[] = [
  ['Commander', EXPORT_BOARD.commander],
  ['Deck', EXPORT_BOARD.main],
  ['Sideboard', EXPORT_BOARD.companion],
];

/** ManaBox's own text export writes its headings as comments. */
const MANABOX_BLOCKS: typeof SITE_BLOCKS = [
  ['// COMMANDER', EXPORT_BOARD.commander],
  ['// MAINBOARD', EXPORT_BOARD.main],
  ['// SIDEBOARD', EXPORT_BOARD.companion],
];

const deckText = (blocks: typeof SITE_BLOCKS, line: DeckLine) => (entries: readonly DeckExportEntry[]) => {
  const written = blocks.map(([title, board]) => [title, ...boardEntries(entries, board).map(line)]);
  return written.flatMap((lines) => (lines.length > 1 ? [`${lines.join('\n')}\n`] : [])).join('\n');
};

export type DeckExportTargetId = 'moxfield' | 'archidekt' | 'manabox' | 'mtggoldfish' | 'txt' | 'csv';

export const DECK_EXPORT_TARGETS: readonly ExportTarget<DeckExportTargetId, DeckExportEntry>[] = [
  {
    // Accepted by the site, 2026-12-23: one commander and a partner pair, two-faced, split, foil and etched cards, a
    // PLST and a "252p" number, each as the printing named. It drops the foil mark of a commander, and leaves out a
    // card whose set or number it doesn't know without saying so.
    id: 'moxfield',
    label: 'Moxfield',
    delivery: 'copy',
    extension: 'txt',
    importUrl: 'https://moxfield.com/decks/personal',
    format: deckText(SITE_BLOCKS, withFinish),
  },
  {
    // Accepted by the site's sandbox, 2026-12-23, with the same cards. It names any printing it can't find.
    id: 'archidekt',
    label: 'Archidekt',
    delivery: 'copy',
    extension: 'txt',
    importUrl: 'https://archidekt.com/sandbox',
    format: deckText(SITE_BLOCKS, withFinish),
  },
  {
    // Not tried in the app. Its guide documents "3 Verdant Catacombs (MH2) 260"; the headings and finish marks are the
    // ones its own text export writes, as open-source readers of those files show.
    id: 'manabox',
    label: 'ManaBox',
    delivery: 'copy',
    extension: 'txt',
    importUrl: 'https://manabox.app/guides/decks/import-export/',
    importIsGuide: true,
    format: deckText(MANABOX_BLOCKS, withFinish),
  },
  {
    // Read by the site's deck editor, 2026-12-23, in its preview only: headings, names and two-faced cards. Names only,
    // because it failed on "(PLST) CMR-395", "(PTDM) 252p" and a foil mark. Not known: whether it takes the commander
    // from the heading, since the editor has a field for it.
    id: 'mtggoldfish',
    label: 'MTGGoldfish',
    delivery: 'copy',
    extension: 'txt',
    importUrl: 'https://www.mtggoldfish.com/decks/new',
    format: deckText(SITE_BLOCKS, nameLine),
  },
  { id: 'txt', label: 'Text', delivery: 'file', extension: 'txt', format: (entries) => decklistText(entries) },
  { id: 'csv', label: 'CSV', delivery: 'file', extension: 'csv', format: decklistCsv },
];

/** How many different cards have neither a set nor a printing's id: what a target with `needsPrinting` may not place. */
export const cardsWithoutPrinting = (rows: readonly Pick<CollectionExportRow, 'name' | 'setCode' | 'scryfallId'>[]): number =>
  new Set(rows.filter((r) => !r.setCode && !r.scryfallId).map((r) => r.name)).size;

/** A column of a site's file: its header, and the cell for a row. */
type CsvColumn = readonly [header: string, cell: (row: CollectionExportRow) => string];

/** CRLF line ends, as `collectionCsv` writes. Every value is the catalog's or one of the words below, so none can run as a formula. */
const siteCsv = (columns: readonly CsvColumn[]) => (rows: readonly CollectionExportRow[]) =>
  [
    columns.map(([header]) => header).join(','),
    ...sortedRows(rows).map((row) => columns.map(([, cell]) => csvField(cell(row))).join(',')),
    '',
  ].join('\r\n');

/** What we store for a card imported without a condition, so also the answer for one we can't place. */
const DEFAULT_GRADE: ConditionGrade = 'near_mint';
const gradeOf = (row: CollectionExportRow): ConditionGrade => conditionGrade(row.condition) ?? DEFAULT_GRADE;

/** The site's word for a language; an empty cell for one it doesn't have. */
const languageIn = (words: Readonly<Record<string, string>>) => (row: CollectionExportRow) => words[languageCode(row.lang) ?? ''] ?? '';

/** Moxfield has no Excellent; the step below is the one that doesn't overstate the card. */
const MOXFIELD_CONDITION: Record<ConditionGrade, string> = {
  mint: 'Mint',
  near_mint: 'Near Mint',
  excellent: 'Good (Lightly Played)',
  good: 'Good (Lightly Played)',
  light_played: 'Played',
  played: 'Heavily Played',
  poor: 'Damaged',
};

const MOXFIELD_FINISH: Record<Finish, string> = { nonfoil: '', foil: 'foil', etched: 'etched' };

const MOXFIELD_LANGUAGE = {
  en: 'English',
  es: 'Spanish',
  fr: 'French',
  de: 'German',
  it: 'Italian',
  pt: 'Portuguese',
  ja: 'Japanese',
  ko: 'Korean',
  ru: 'Russian',
  zhs: 'Chinese',
  zht: 'Traditional Chinese',
  he: 'Hebrew',
  la: 'Latin',
  grc: 'Ancient Greek',
  ar: 'Arabic',
  sa: 'Sanskrit',
  ph: 'Phyrexian',
};

/** The languages seen in ManaBox's own exports. */
const MANABOX_LANGUAGE = {
  en: 'en',
  es: 'es',
  fr: 'fr',
  de: 'de',
  it: 'it',
  pt: 'pt',
  ja: 'ja',
  ko: 'ko',
  ru: 'ru',
  zhs: 'zh_CN',
  zht: 'zh_TW',
};

const MOXFIELD_COLUMNS: readonly CsvColumn[] = [
  ['Count', (r) => String(r.quantity)],
  ['Name', (r) => r.name],
  ['Edition', (r) => r.setCode ?? ''],
  ['Condition', (r) => MOXFIELD_CONDITION[gradeOf(r)]],
  ['Language', languageIn(MOXFIELD_LANGUAGE)],
  ['Foil', (r) => MOXFIELD_FINISH[r.finish]],
  ['Collector Number', (r) => r.collectorNumber ?? ''],
];

const blank = () => '';
const no = () => 'false';

/** Every column of ManaBox's own export, in its order (a real one, 2026-11). */
const MANABOX_ALL_COLUMNS: readonly CsvColumn[] = [
  ['Binder Name', blank],
  ['Binder Type', blank],
  ['Name', (r) => r.name],
  ['Set code', (r) => r.setCode ?? ''],
  ['Set name', blank],
  ['Collector number', (r) => r.collectorNumber ?? ''],
  ['Foil', (r) => FINISH_WORD[r.finish]],
  ['Rarity', blank],
  ['Quantity', (r) => String(r.quantity)],
  ['ManaBox ID', blank],
  ['Scryfall ID', (r) => r.scryfallId ?? ''],
  ['Purchase price', blank],
  ['Misprint', no],
  ['Altered', no],
  ['Signed', no],
  ['Condition', gradeOf],
  ['Language', languageIn(MANABOX_LANGUAGE)],
  ['Proxy', no],
  ['Purchase price currency', blank],
  ['Added', blank],
];

/** The ones its import guide documents that we have a value for; it finds them by name. */
const MANABOX_HEADERS = new Set(['Name', 'Set code', 'Collector number', 'Foil', 'Quantity', 'Scryfall ID', 'Condition', 'Language']);
const MANABOX_COLUMNS = MANABOX_ALL_COLUMNS.filter(([header]) => MANABOX_HEADERS.has(header));

export type CollectionExportTargetId = 'moxfield' | 'archidekt' | 'manabox' | 'txt' | 'csv';

/**
 * None of these files has been tried on the real site: that adds to someone's collection. Every one of them names the
 * printing, so tokens go in all of them, under Scryfall's token sets (TFRA). ManaBox writes them so in its own export;
 * whether Moxfield and Archidekt take such a row isn't known. MTGGoldfish is left out: by
 * open-source notes on its import, that is for Premium members, takes Magic Online's set codes (PLIST for PLST), which
 * we don't keep, and has no condition or language.
 */
export const COLLECTION_EXPORT_TARGETS: readonly ExportTarget<CollectionExportTargetId, CollectionExportRow>[] = [
  {
    // Matches the format on moxfield.com/help ("Importing a Collection"), where column names must be exact and only
    // Name is required. The condition and language words are its own export's, which it reads back (MtgCsvHelper).
    id: 'moxfield',
    label: 'Moxfield',
    delivery: 'file',
    extension: 'csv',
    importUrl: 'https://moxfield.com/collection',
    format: siteCsv(MOXFIELD_COLUMNS),
  },
  {
    // Archidekt goes by column position, from a list of other sites' exports or as the player sets them, and has no
    // choice for its own export (its importer news, MtgCsvHelper). So this is ManaBox's export, to import as ManaBox.
    // Its import page needs a sign-in, so whether that choice expects today's ManaBox columns isn't known.
    id: 'archidekt',
    label: 'Archidekt',
    delivery: 'file',
    extension: 'csv',
    importUrl: 'https://archidekt.com/collections/import',
    importAs: 'ManaBox',
    needsPrinting: true,
    format: siteCsv(MANABOX_ALL_COLUMNS),
  },
  {
    // Matches ManaBox's import guide, which wants a set or a Scryfall ID with every name. The words are its own export's.
    id: 'manabox',
    label: 'ManaBox',
    delivery: 'file',
    extension: 'csv',
    importUrl: 'https://manabox.app/guides/collection/import-export/',
    importIsGuide: true,
    needsPrinting: true,
    format: siteCsv(MANABOX_COLUMNS),
  },
  { id: 'txt', label: 'Text', delivery: 'file', extension: 'txt', format: collectionText },
  { id: 'csv', label: 'CSV', delivery: 'file', extension: 'csv', format: collectionCsv },
];
