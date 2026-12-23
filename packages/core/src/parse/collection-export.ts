import type { Finish } from '../contract';
import { csvField, FINISH_MARK } from './decklist-export';

/**
 * One stored collection row as an export writes it: a card (or a token, in its printing) in one finish, condition and
 * language. A token's name alone matches nothing on import, so a format that leaves printings out must leave tokens out.
 */
export interface CollectionExportRow {
  name: string;
  /** Upper case; null for copies matched by name alone. */
  setCode: string | null;
  collectorNumber: string | null;
  finish: Finish;
  quantity: number;
  /** The printing's Scryfall id; null for copies matched by name alone. */
  scryfallId: string | null;
  condition: string;
  lang: string;
}

/** ManaBox's finish words, which our own import reads too. */
export const FINISH_WORD: Record<Finish, string> = { nonfoil: 'normal', foil: 'foil', etched: 'etched' };
/** A cell starting with one of these runs as a formula in a spreadsheet. */
const FORMULA_START = /^[=+\-@\t\r]/;

/** Rows by name, set, number and finish, so an export reads the same every time. */
export const sortedRows = (rows: readonly CollectionExportRow[]) =>
  rows.toSorted(
    (a, b) =>
      a.name.localeCompare(b.name) ||
      (a.setCode ?? '').localeCompare(b.setCode ?? '') ||
      (a.collectorNumber ?? '').localeCompare(b.collectorNumber ?? '', undefined, { numeric: true }) ||
      a.finish.localeCompare(b.finish),
  );

/**
 * Text the player brought in themselves (a condition from an import), defused for spreadsheets: a leading `'` keeps
 * a value like `=HYPERLINK(…)` from running as a formula. Catalog values (names, set codes) are never touched.
 */
const userField = (value: string) => csvField(FORMULA_START.test(value) ? `'${value}` : value);

/**
 * A collection as CSV for our own import and for spreadsheets, with conditions and languages as we store them. One
 * line per printing, finish, condition and language; CRLF line ends, as RFC 4180 asks and spreadsheet apps expect.
 *
 * The column names are ManaBox's, but the conditions and languages may not be its words, and Moxfield's own format asks
 * for other column names: a file meant for a site goes through `COLLECTION_EXPORT_TARGETS`.
 */
export function collectionCsv(rows: readonly CollectionExportRow[]): string {
  const header = ['Name', 'Set code', 'Collector number', 'Foil', 'Quantity', 'Scryfall ID', 'Condition', 'Language'];
  const lines = sortedRows(rows).map((r) =>
    [
      csvField(r.name),
      csvField(r.setCode ?? ''),
      csvField(r.collectorNumber ?? ''),
      FINISH_WORD[r.finish],
      String(r.quantity),
      r.scryfallId ?? '',
      userField(r.condition),
      userField(r.lang),
    ].join(','),
  );
  return [header.join(','), ...lines, ''].join('\r\n');
}

/**
 * A collection as decklist-style text, one line per printing and finish ("4 Sol Ring (C21) 263 *F*"), which our own
 * import reads. Conditions and languages don't fit the format and are left out.
 */
export function collectionText(rows: readonly CollectionExportRow[]): string {
  const merged = new Map<string, CollectionExportRow>();
  for (const r of rows) {
    const key = `${r.name}\u0000${r.setCode ?? ''}\u0000${r.collectorNumber ?? ''}\u0000${r.finish}`;
    const seen = merged.get(key);
    merged.set(key, seen ? { ...seen, quantity: seen.quantity + r.quantity } : r);
  }
  const lines = sortedRows([...merged.values()]).map((r) => {
    const printing = r.setCode ? ` (${r.setCode})${r.collectorNumber ? ` ${r.collectorNumber}` : ''}` : '';
    return `${r.quantity} ${r.name}${printing}${FINISH_MARK[r.finish]}`;
  });
  return [...lines, ''].join('\n');
}
