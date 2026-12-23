import { isKnownCollectionHeader, readCsvExport } from './collection-csv';
import { looksLikeCsv } from './csv';
import { looksLikeDek, parseDek } from './dek';

/** The blocks of the decklist text, in the order they are written. Each title is one `parseDecklist` reads. */
const BLOCKS = ['Commander', 'Companion', 'Deck', 'Sideboard', 'Maybeboard'] as const;
type Block = (typeof BLOCKS)[number];

/** Columns naming a card's board: "Board" in our own export and TappedOut's, a category in Archidekt's. */
const BOARD_HEADERS = ['board', 'section', 'category', 'categories'] as const;
/** TappedOut marks the commander in a column of its own. */
const COMMANDER_HEADER = 'commander';

/** The block for each board or category name; null is a token, which no deck counts. Any other name is a card of the deck. */
const BLOCK_OF: ReadonlyMap<string, Block | null> = new Map<string, Block | null>([
  ['commander', 'Commander'],
  ['commanders', 'Commander'],
  ['command zone', 'Commander'],
  ['companion', 'Companion'],
  ['companions', 'Companion'],
  ['side', 'Sideboard'],
  ['sideboard', 'Sideboard'],
  ['maybe', 'Maybeboard'],
  ['maybeboard', 'Maybeboard'],
  ['considering', 'Maybeboard'],
  // TappedOut's list of cards still to get.
  ['acquire', 'Maybeboard'],
  ['acquireboard', 'Maybeboard'],
  ['token', null],
  ['tokens', null],
  ['tokens & extras', null],
]);

/** Archidekt's mark on a category that doesn't count toward the deck: "Wishlist{noDeck}". */
const OUTSIDE_DECK_MARK = /\{noDeck\}/i;

/** A Magic Online Commander deck keeps its commanders in the sideboard; a sideboard this small, of single copies, is that. */
const MAX_COMMANDERS = 2;

/** What `parseDecklist` reads as a collector number; a printing written any other way would end up in the card's name. */
const COLLECTOR_NUMBER = /^[A-Za-z0-9★†Φ-]+$/;

/** How much of an unreadable quantity to show: enough to find it in the file. */
const MAX_QUANTITY_TEXT_CHARS = 20;

/** The block a board cell puts a card in. A card in several Archidekt categories lives in the first, but a commander is one in any. */
function blockOf(cell: string | undefined): Block | null {
  const categories = (cell ?? '').split(/[,;|]/).map((category) => category.trim());
  const blocks = categories.map((category) => {
    const known = BLOCK_OF.get(
      category
        .replace(/\{[^{}]*\}/g, '')
        .trim()
        .toLowerCase(),
    );
    return known === undefined && OUTSIDE_DECK_MARK.test(category) ? 'Maybeboard' : known;
  });
  const [first] = blocks;
  if (first !== undefined) return first;
  return blocks.includes('Commander') ? 'Commander' : 'Deck';
}

interface DeckRow {
  block: Block;
  name: string;
  quantity: number;
  /** What the quantity said, when it can't be read. */
  quantityText?: string | undefined;
  /** "(C21) 263", when the export names the printing. */
  printing?: string | undefined;
}

/**
 * Decklist text for the rows. Copies of a card on separate rows of a block (foil and non-foil, two printings) are added
 * together under the first printing named, since a deck keeps one printing per card. A list with nothing outside the
 * main deck has no headers, like the plain lists the sites export.
 *
 * A row whose quantity can't be read stays a line of its own that matches no card, so the player is shown it.
 */
function deckText(rows: readonly DeckRow[]): string {
  const cards = new Map<string, DeckRow>();
  const unreadable: DeckRow[] = [];
  for (const row of rows) {
    if (row.quantityText !== undefined) {
      unreadable.push(row);
      continue;
    }
    const key = `${row.block}\u0000${row.name}`;
    const seen = cards.get(key);
    cards.set(key, seen ? { ...seen, quantity: seen.quantity + row.quantity, printing: seen.printing ?? row.printing } : row);
  }
  const line = ({ name, quantity, quantityText, printing }: DeckRow) =>
    quantityText === undefined
      ? `${quantity} ${name}${printing ? ` ${printing}` : ''}`
      : `1 ${name} (quantity "${quantityText.replace(/\s+/g, ' ').slice(0, MAX_QUANTITY_TEXT_CHARS)}" unreadable)`;
  const all = [...cards.values(), ...unreadable];
  const blocks = BLOCKS.map((block) => ({ block, lines: all.filter((row) => row.block === block).map(line) })).filter(
    ({ lines }) => lines.length > 0,
  );
  if (blocks.every(({ block }) => block === 'Deck')) return blocks.flatMap(({ lines }) => lines).join('\n');
  return blocks.map(({ block, lines }) => [block, ...lines].join('\n')).join('\n\n');
}

function csvRows(text: string): DeckRow[] {
  return readCsvExport(text).flatMap(({ row, quantityText, field }) => {
    const block = field(COMMANDER_HEADER)?.toLowerCase() === 'true' ? 'Commander' : blockOf(field(...BOARD_HEADERS));
    if (!row.name || block === null) return [];
    const { name, quantity, setCode, collectorNumber } = row;
    const printing = setCode && collectorNumber && COLLECTOR_NUMBER.test(collectorNumber) ? `(${setCode}) ${collectorNumber}` : undefined;
    // A quoted cell can hold a line break, which would split the line.
    return [{ block, name: name.replace(/\s+/g, ' '), quantity, quantityText, printing }];
  });
}

function dekRows(text: string): DeckRow[] {
  const cards = parseDek(text).filter((card) => card.quantity !== 0);
  const side = cards.filter((card) => card.sideboard);
  const commandZone = side.length <= MAX_COMMANDERS && side.every((card) => card.quantity === 1);
  return cards.map(({ name, quantity, quantityText, sideboard }) => ({
    block: !sideboard ? 'Deck' : commandZone ? 'Commander' : 'Sideboard',
    name,
    quantity: quantity ?? 1,
    quantityText: quantity === null ? quantityText : undefined,
  }));
}

/**
 * Decklist text from an uploaded or pasted export, whichever shape it came in.
 *
 * A **CSV** (or semicolon or tab separated) deck export, and a Magic Online **`.dek`** file, become a line per card
 * with its quantity and, when the file names one, its printing. Cards the file puts on a board of their own come out
 * under that board's header, so the commander survives and a maybeboard card stays out of the deck.
 *
 * **Text** is already a decklist and is returned untouched, so its sections, its commander block and its own
 * formatting survive to the decklist parser.
 */
export function decklistFromFile(text: string): string {
  if (looksLikeCsv(text, isKnownCollectionHeader)) return deckText(csvRows(text));
  return looksLikeDek(text) ? deckText(dekRows(text)) : text;
}
