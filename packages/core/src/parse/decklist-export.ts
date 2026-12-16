/** One card of a deck being exported. A deck is oracle-level, so the printing fields are optional hints. */
export interface DeckExportEntry {
  name: string;
  quantity: number;
  commander: boolean;
  /** The deck's companion (T126): its own block, beside the 100. */
  companion?: boolean;
  /** The printing the site shows for the card, when known. Import tools use it to pick the same art. */
  setCode?: string;
  collectorNumber?: string;
}

/** Board values in the CSV's Board column. `decklistFromFile` reads the same words back. */
export const EXPORT_BOARD = { commander: 'commander', companion: 'companion', main: 'mainboard' } as const;

/** The CSV's header row, in column order. Every name is one `parseCollectionCsv` already recognises, plus Board. */
const CSV_HEADER = ['Quantity', 'Name', 'Set code', 'Collector number', 'Board'] as const;

const byName = (a: DeckExportEntry, b: DeckExportEntry) => a.name.localeCompare(b.name);

type ExportBoard = (typeof EXPORT_BOARD)[keyof typeof EXPORT_BOARD];

const BOARD_ORDER: readonly ExportBoard[] = [EXPORT_BOARD.commander, EXPORT_BOARD.companion, EXPORT_BOARD.main];

const boardOf = (e: DeckExportEntry): ExportBoard =>
  e.commander ? EXPORT_BOARD.commander : e.companion ? EXPORT_BOARD.companion : EXPORT_BOARD.main;

/** Commanders first, then the companion, then the rest, each alphabetical, so an export reads the same every time. */
function ordered(entries: readonly DeckExportEntry[]): DeckExportEntry[] {
  return BOARD_ORDER.flatMap((board) => entries.filter((e) => boardOf(e) === board).sort(byName));
}

/**
 * A deck as decklist text: a `Commander` block, a blank line, a `Companion` block when the deck has one, then a `Deck`
 * block, one `quantity name` per line.
 *
 * The same shape the deck tool reopens a saved deck in, and one Moxfield, Archidekt and ManaBox all accept on paste,
 * so an export can be pasted straight back into any of them. Names only: set codes in text would give every
 * importer's name matching more ways to fail. `withPrintings` (the tool's own box, v51) writes an entry's set code and
 * collector number after its name, "1 Sol Ring (C21) 263", so a printing the player listed survives a rewrite.
 */
export function decklistText(entries: readonly DeckExportEntry[], { withPrintings = false }: { withPrintings?: boolean } = {}): string {
  const line = (e: DeckExportEntry) =>
    withPrintings && e.setCode && e.collectorNumber ? `${e.quantity} ${e.name} (${e.setCode}) ${e.collectorNumber}` : `${e.quantity} ${e.name}`;
  const lines = (board: ExportBoard) =>
    ordered(entries)
      .filter((e) => boardOf(e) === board)
      .map(line);
  const companion = lines(EXPORT_BOARD.companion);
  return [
    'Commander',
    ...lines(EXPORT_BOARD.commander),
    '',
    ...(companion.length > 0 ? ['Companion', ...companion, ''] : []),
    'Deck',
    ...lines(EXPORT_BOARD.main),
    '',
  ].join('\n');
}

/**
 * Quotes a CSV field when it has to be: card names carry commas ("Page, Loose Leaf") and quotes.
 *
 * No spreadsheet-formula escaping (a leading `'`): every value here is a catalog card name or a Scryfall set code,
 * never user-written text, and escaping would corrupt a real name like "+2 Mace" on the way back in.
 */
export function csvField(value: string): string {
  return /[",\r\n]|^\s|\s$/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

/**
 * A deck as CSV: quantity, name, the printing the site shows, and which board the card is on.
 *
 * Headers are ones the app's own CSV import recognises, so an export re-imports as the same deck with its commander
 * intact. Lines end in CRLF, as RFC 4180 asks and spreadsheet apps expect.
 */
export function decklistCsv(entries: readonly DeckExportEntry[]): string {
  const rows = ordered(entries).map((e) => [String(e.quantity), e.name, e.setCode ?? '', e.collectorNumber ?? '', boardOf(e)]);
  return [[...CSV_HEADER], ...rows].map((row) => row.map(csvField).join(',')).join('\r\n') + '\r\n';
}
