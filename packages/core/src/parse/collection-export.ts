import type { Finish } from '../contract';
import { csvField } from './decklist-export';

/** One stored collection row as an export writes it: a card in one printing, finish, condition and language. */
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

/** ManaBox's finish words, which every importer we know reads (ours included). */
const FINISH_WORD: Record<Finish, string> = { nonfoil: 'normal', foil: 'foil', etched: 'etched' };
/** The decklist text marks for a finish, as the decklist parser reads them. */
const FINISH_MARK: Record<Finish, string> = { nonfoil: '', foil: ' *F*', etched: ' *E*' };
/** A cell starting with one of these runs as a formula in a spreadsheet. */
const FORMULA_START = /^[=+\-@\t\r]/;

const byName = (rows: readonly CollectionExportRow[]) =>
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
 * A collection as CSV in ManaBox's column names, which our own import, ManaBox, Moxfield and Archidekt all read. One
 * line per printing, finish, condition and language; CRLF line ends, as RFC 4180 asks and spreadsheet apps expect.
 */
export function collectionCsv(rows: readonly CollectionExportRow[]): string {
  const header = ['Name', 'Set code', 'Collector number', 'Foil', 'Quantity', 'Scryfall ID', 'Condition', 'Language'];
  const lines = byName(rows).map((r) =>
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
 * A collection as decklist-style text, one line per printing and finish ("4 Sol Ring (C21) 263 *F*"): what most deck
 * sites take on paste, and what our own import reads. Conditions and languages don't fit the format and are left out.
 */
export function collectionText(rows: readonly CollectionExportRow[]): string {
  const merged = new Map<string, CollectionExportRow>();
  for (const r of rows) {
    const key = `${r.name}\u0000${r.setCode ?? ''}\u0000${r.collectorNumber ?? ''}\u0000${r.finish}`;
    const seen = merged.get(key);
    merged.set(key, seen ? { ...seen, quantity: seen.quantity + r.quantity } : r);
  }
  const lines = byName([...merged.values()]).map((r) => {
    const printing = r.setCode ? ` (${r.setCode})${r.collectorNumber ? ` ${r.collectorNumber}` : ''}` : '';
    return `${r.quantity} ${r.name}${printing}${FINISH_MARK[r.finish]}`;
  });
  return [...lines, ''].join('\n');
}
