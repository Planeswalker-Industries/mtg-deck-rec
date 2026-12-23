import type { CollectionRowInput, Finish } from '../contract';
import { parseCsvExport } from './csv';
import { languageCode } from './languages';
import { readQuantity, UNREADABLE_QUANTITY } from './quantity';

/**
 * The columns we take from a collection CSV, and every header name we've seen for each.
 *
 * Matched by **header name, not by app**: every collection app exports the same facts under different labels, some let
 * the player pick the columns, and an app we've never seen usually picks a label from this list too. Anything not listed here —
 * purchase price, rarity, tags, date added — is ignored rather than guessed at, so a new column can't break an import.
 *
 * **Order within a field is preference, not position.** An export can carry two columns we both recognise, and the
 * better one is not always the leftmost: TCGplayer writes `Name` as "Sol Ring (Foil)" and `Simple Name` as
 * "Sol Ring", and its `Set` is a set *name* while `Set Code` beside it is the code. So each field takes the first
 * name in its own list that the header has, whatever order the columns appear in.
 */
const COLUMNS = {
  scryfallId: ['scryfall id', 'scryfallid', 'scryfall_id'],
  // "tcgid" is EchoMTG's; Delver Lens writes "TCGPlayer productID".
  tcgplayerId: ['product id', 'productid', 'tcgplayer id', 'tcgplayer product id', 'tcgplayer productid', 'tcgid'],
  // "Reg Qty" sits beside a "Foil Qty" (EchoMTG). "QuantityX" is Delver Lens's, written "2x".
  quantity: ['reg qty', 'regular qty', 'quantity', 'count', 'qty', 'card count', 'quantityx'],
  foilQuantity: ['foil qty', 'foil quantity', 'foil count'],
  // "Simple Name" is TCGplayer's name without its set and finish suffix, so it beats that export's own "Name".
  // "Card" is MTGGoldfish's.
  name: ['simple name', 'card name', 'name', 'product name', 'card'],
  // "Set ID" is MTGGoldfish's code, beside its "Set Name".
  setCode: ['set code', 'setcode', 'set id', 'edition code', 'edition', 'set'],
  // "Collector's number" is Delver Lens's, "Set Number" TappedOut's.
  collectorNumber: ['collector number', 'collectornumber', "collector's number", 'card number', 'set number', 'number'],
  finish: ['foil', 'finish', 'printing', 'foiling'],
  // TappedOut has written "Languange".
  lang: ['language', 'lang', 'languange'],
  condition: ['condition'],
} as const;

/** TappedOut's "Printing" is a set code, beside a "Foil" column. Everywhere else the word names the finish. */
const PRINTING_HEADER = 'printing';
/** ManaBox's column for what holds the row: a binder, a deck or a list. */
const BINDER_TYPE_HEADER = 'binder type';
/** A ManaBox list is often a wish list, so its cards may not be the player's. */
const LIST_BINDER_TYPE = 'list';

type Column = keyof typeof COLUMNS;

const ALL_HEADERS: ReadonlySet<string> = new Set<string>(Object.values(COLUMNS).flat());

/** Whether a CSV header is one we know how to read. Used to tell a CSV export from a decklist. */
export const isKnownCollectionHeader = (field: string): boolean => ALL_HEADERS.has(field.trim().toLowerCase());

/** Ways to say foil that don't contain the word: a yes, or TappedOut's "pre" for a prerelease promo. */
const FOIL_WORDS: ReadonlySet<string> = new Set(['true', 'yes', '1', 'pre']);
/** "nonfoil", "Non-Foil", "not foil". */
const NOT_FOIL = /^(?:non|not)[\s-]*foil/;

/**
 * Finish names differ per app: ManaBox writes `normal`/`foil`, TCGplayer writes `Normal`/`Foil`, Moxfield writes an
 * empty cell or `foil`, Archidekt writes `Normal`/`Foil`/`Etched`, MTGGoldfish `REGULAR`/`FOIL`/`FOIL_ETCHED`, Dragon
 * Shield names the treatment ("Rainbow Foil"). Anything we don't recognise means non-foil, because a wrong finish is a
 * wrong printing and the row is better matched loosely than wrongly.
 */
function toFinish(value: string | undefined): Finish | undefined {
  const v = (value ?? '').trim().toLowerCase();
  if (v.includes('etched')) return 'etched';
  if (NOT_FOIL.test(v)) return undefined;
  return v.includes('foil') || FOIL_WORDS.has(v) ? 'foil' : undefined;
}

/** A collector number can arrive as `117`, `117a`, `★117` or, from a spreadsheet, `117.0`. */
const cleanCollectorNumber = (value: string): string => value.trim().replace(/\.0+$/, '');

const SCRYFALL_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** One row of a CSV export, with what a deck import or the ManaBox list rule needs besides the card itself. */
export interface CsvExportRow {
  row: CollectionRowInput;
  /** What the quantity cell says when it can't be read; the row's quantity is then `UNREADABLE_QUANTITY`. */
  quantityText?: string;
  /** From a ManaBox list rather than a binder or a deck. */
  onList: boolean;
  /** The row's value in the first of these columns the export has, by lower-case header name. */
  field: (...headers: readonly string[]) => string | undefined;
}

/**
 * The rows of a CSV export, whichever delimiter it uses.
 *
 * Every column beyond quantity and name is a **hint**: it is used when it is readable and dropped when it is not, so
 * a malformed set code or an unparseable finish can never cost the user a card. The richest key present wins later,
 * in `resolve_collection_rows` — a Scryfall id matches an exact printing, a name alone still finds the card.
 *
 * A quantity is not a hint. No quantity column, or an empty cell, means one copy; zero means none, so no row; anything
 * else that isn't a number comes back as `UNREADABLE_QUANTITY`, for the caller to report. An export that counts foils
 * in a column of their own (EchoMTG) gives a row for each count, with the same `rowNo`.
 *
 * `rowNo` counts data rows from 1, so it lines up with what the user sees under the header.
 */
export function readCsvExport(text: string): CsvExportRow[] {
  const [header, ...rows] = parseCsvExport(text);
  if (!header) return [];

  // Which CSV column index holds each field we care about, by preference rather than by column position.
  const headerAt = new Map<string, number>();
  header.forEach((field, index) => {
    const name = field.trim().toLowerCase();
    if (!headerAt.has(name)) headerAt.set(name, index);
  });
  const firstOf = (names: readonly string[]) => names.map((name) => headerAt.get(name)).find((index) => index !== undefined);
  const at = {} as Record<Column, number | undefined>;
  for (const [column, names] of Object.entries(COLUMNS) as [Column, readonly string[]][]) at[column] = firstOf(names);
  const printingAt = headerAt.get(PRINTING_HEADER);
  if (at.setCode === undefined && at.finish !== printingAt) at.setCode = printingAt;

  const valueAt = (row: string[], index: number | undefined): string | undefined =>
    (index === undefined ? undefined : row[index]?.trim()) || undefined;
  const cell = (row: string[], column: Column) => valueAt(row, at[column]);

  const out: CsvExportRow[] = [];
  rows.forEach((row, index) => {
    const name = cell(row, 'name');
    const scryfallId = cell(row, 'scryfallId');
    // Without a name or an id there is nothing to match, so the row is not worth carrying.
    if (name === undefined && scryfallId === undefined) return;

    const card: Omit<CollectionRowInput, 'quantity' | 'finish'> = { rowNo: index + 1 };
    if (name !== undefined) card.name = name;
    // A malformed id is dropped rather than sent: it would only ever fail to match.
    if (scryfallId !== undefined && SCRYFALL_ID.test(scryfallId)) card.scryfallId = scryfallId;

    const tcgplayerId = Number.parseInt(cell(row, 'tcgplayerId') ?? '', 10);
    if (Number.isFinite(tcgplayerId) && tcgplayerId > 0) card.tcgplayerId = tcgplayerId;

    const setCode = cell(row, 'setCode');
    // Some exports put the set's full name here ("Secrets of Strixhaven"); only a real code is usable.
    if (setCode !== undefined && /^[A-Za-z0-9]{2,6}$/.test(setCode)) card.setCode = setCode.toUpperCase();

    const collectorNumber = cell(row, 'collectorNumber');
    if (collectorNumber !== undefined) card.collectorNumber = cleanCollectorNumber(collectorNumber);

    const lang = languageCode(cell(row, 'lang') ?? '');
    if (lang !== undefined) card.lang = lang;

    const condition = cell(row, 'condition');
    if (condition !== undefined) card.condition = condition;

    const onList = valueAt(row, headerAt.get(BINDER_TYPE_HEADER))?.toLowerCase() === LIST_BINDER_TYPE;
    const field = (...headers: readonly string[]) => valueAt(row, firstOf(headers));
    const add = (quantityText: string, finish: Finish | undefined) => {
      const quantity = readQuantity(quantityText);
      if (quantity === 0) return;
      const entry: CollectionRowInput = { ...card, quantity: quantity ?? UNREADABLE_QUANTITY };
      if (finish !== undefined) entry.finish = finish;
      out.push({ row: entry, onList, field, ...(quantity === null ? { quantityText } : {}) });
    };

    const finish = toFinish(cell(row, 'finish'));
    const quantity = cell(row, 'quantity');
    const foils = cell(row, 'foilQuantity');
    if (foils === undefined) return add(quantity ?? '1', finish);
    if (quantity !== undefined) add(quantity, undefined);
    add(foils, finish ?? 'foil');
  });
  return out;
}

/** Collection rows from a CSV export, every row of it: see `readCsvExport`. */
export const parseCollectionCsv = (text: string): CollectionRowInput[] => readCsvExport(text).map(({ row }) => row);
