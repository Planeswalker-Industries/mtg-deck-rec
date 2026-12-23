import type { CollectionRowInput } from '../contract';
import { isKnownCollectionHeader, readCsvExport } from './collection-csv';
import { looksLikeCsv } from './csv';
import { parseDecklist } from './decklist';
import { looksLikeDek, parseDek } from './dek';
import { UNREADABLE_QUANTITY } from './quantity';

export interface CollectionExport {
  rows: CollectionRowInput[];
  /** Rows of ManaBox lists, kept apart: a list is often a wish list, so the player says whether these count. */
  listRows: CollectionRowInput[];
}

/**
 * Collection rows from a pasted or uploaded export, in any shape the collection apps offer.
 *
 * **CSV** ("Name,Set code,...,Scryfall ID,...") is recognised by its header row and read by `readCsvExport`,
 * which carries the Scryfall id through — the most exact key `resolve_collection_rows` has.
 *
 * **Magic Online** files (`.dek`) carry names and quantities only.
 *
 * **Text** ("4 Sol Ring (C21) 263 *F*") is the same format the apps use for deck exports, so it goes through the
 * decklist parser. Every section counts: a sideboard or maybeboard card is still a card the user owns.
 */
export function parseCollectionExport(text: string): CollectionExport {
  if (looksLikeCsv(text, isKnownCollectionHeader)) {
    const rows = readCsvExport(text);
    return { rows: rows.filter((r) => !r.onList).map((r) => r.row), listRows: rows.filter((r) => r.onList).map((r) => r.row) };
  }
  if (looksLikeDek(text)) {
    const rows = parseDek(text).flatMap(({ name, quantity }, index) =>
      quantity === 0 ? [] : [{ rowNo: index + 1, name, quantity: quantity ?? UNREADABLE_QUANTITY }],
    );
    return { rows, listRows: [] };
  }

  const rows = parseDecklist(text).lines.map((line) => {
    const row: CollectionRowInput = { rowNo: line.lineNo, name: line.name, quantity: line.quantity };
    if (line.setCode) row.setCode = line.setCode;
    if (line.collectorNumber) row.collectorNumber = line.collectorNumber;
    if (line.finish) row.finish = line.finish;
    return row;
  });
  return { rows, listRows: [] };
}

/** The rows of a pasted or uploaded export that count as owned: `parseCollectionExport` without its ManaBox lists. */
export const parseCollectionText = (text: string): CollectionRowInput[] => parseCollectionExport(text).rows;
