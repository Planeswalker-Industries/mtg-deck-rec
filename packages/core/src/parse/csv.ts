/**
 * A small RFC 4180 CSV reader, because collection exports carry card names with commas in them.
 *
 * "Page, Loose Leaf" and "Silverquill, the Disputant" are real cards, and a naive split on commas turns both into
 * two broken fields. Quoted fields, doubled quotes inside them (`""`) and newlines inside quotes are all handled.
 *
 * Deliberately not a dependency: the rules fit in a page, this runs on user files in the browser, and a parser we
 * own is a parser we can fix when an export surprises us.
 */

/** What exports put between columns: commas, semicolons (spreadsheets in much of Europe) or tabs. A tie goes to the first. */
const DELIMITERS = [',', ';', '\t'] as const;

/** A first line of "sep=,": a note to Excel about the delimiter (Dragon Shield writes it, in quotes), not a row. */
const SEP_LINE = /^\uFEFF?\s*"?sep=[^\n]*(?:\n|$)/i;

/** The first line that names the columns: past a `sep=` line and any blank ones. */
function headerLine(text: string): string | undefined {
  const rest = text.replace(SEP_LINE, '');
  // Found from its first character, not by a pattern for the whole line, which would try a long blank line once per space.
  const at = rest.search(/\S/);
  if (at < 0) return undefined;
  const start = Math.max(rest.lastIndexOf('\n', at), rest.lastIndexOf('\r', at)) + 1;
  const length = rest.slice(at).search(/[\r\n]/);
  return rest.slice(start, length < 0 ? undefined : at + length);
}

/** The delimiter that splits a header row into the most columns. */
function delimiterOf(header: string): string {
  let best: string = DELIMITERS[0];
  let most = 0;
  for (const delimiter of DELIMITERS) {
    const columns = parseCsv(header, delimiter)[0]?.length ?? 0;
    if (columns > most) [best, most] = [delimiter, columns];
  }
  return best;
}

/** An export's rows, header first, whichever delimiter it uses. A leading `sep=` line is left out. */
export function parseCsvExport(text: string): string[][] {
  const header = headerLine(text);
  return header === undefined ? [] : parseCsv(text.replace(SEP_LINE, ''), delimiterOf(header));
}

/** Splits CSV text into rows of fields. Rows keep their fields verbatim, trimmed of surrounding whitespace. */
export function parseCsv(text: string, delimiter = ','): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  let sawField = false;

  // Strip a UTF-8 BOM: Excel writes one, and it would otherwise become part of the first header's name.
  const src = text.replace(/^﻿/, '');

  const endField = () => {
    row.push(field.trim());
    field = '';
    sawField = false;
  };
  const endRow = () => {
    endField();
    // A trailing newline must not produce a row of one empty field.
    if (row.length > 1 || row[0] !== '') rows.push(row);
    row = [];
  };

  for (let i = 0; i < src.length; i++) {
    const ch = src[i];

    if (quoted) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          quoted = false;
        }
      } else {
        field += ch;
      }
      continue;
    }

    // A quote only opens a quoted field at the start of one; mid-field quotes are literal (5" binder).
    if (ch === '"' && !sawField && field.trim() === '') {
      quoted = true;
      sawField = true;
      field = '';
      continue;
    }
    if (ch === delimiter) {
      endField();
      continue;
    }
    if (ch === '\r') continue;
    if (ch === '\n') {
      endRow();
      continue;
    }
    field += ch;
    sawField = true;
  }

  // Whatever is left is a final row without a trailing newline.
  if (field !== '' || row.length > 0) endRow();
  return rows;
}

/**
 * Whether text looks like a CSV export rather than a decklist.
 *
 * Decided on the **header row**, not on its delimiters: "Page, Loose Leaf" is a perfectly good decklist line, and a
 * collection export's first row always names its columns. Two or more known column names is the bar — one could be
 * a card called "Name".
 */
export function looksLikeCsv(text: string, knownHeader: (field: string) => boolean): boolean {
  const header = headerLine(text);
  if (header === undefined) return false;
  const fields = parseCsv(header, delimiterOf(header))[0] ?? [];
  return fields.filter(knownHeader).length >= 2;
}
