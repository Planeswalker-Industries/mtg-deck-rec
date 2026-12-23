import { cut, elementBody, htmlText, linkedDecklist, mainDeckSize, piecesAfter, type LinkedCard } from './linked-deck';

/** Above the main deck's table: "Main Deck - 100 cards, 82 distinct". */
const MAIN_TITLE = 'id="deck_main"';
const SIZE = /\b(\d+)\s+cards?\b/i;
const DIGITS = /^\d+$/;
/** A card's row, and the mark on a commander's. */
const CARD_ROW = 'data-id="';
const COMMANDER_ROWS = ['data-is-commander="1"', 'data-is-partner="1"'];

/** The main deck's table. The sideboard has a table of its own; an inventory or wishlist page has neither. */
function isMainTable(attributes: string): boolean {
  const classes = cut(cut(attributes, 'class="')?.[1] ?? '', '"')?.[0].split(/\s+/) ?? [];
  return classes.includes('set_cards') && classes.includes('main');
}

/** What is inside the row's cell of this class. */
const cell = (row: string, name: string): string | null => cut(cut(row, `class="${name}`)?.[1] ?? '', '>')?.[1] ?? null;

function readRow(html: string): LinkedCard | null {
  const [attributes, row] = cut(html, '>') ?? ['', ''];
  const count = cut(cell(row, 'card_count') ?? '', '<')?.[0].trim() ?? '';
  const link = cell(row, 'card_name')?.trimStart() ?? '';
  const name = link.startsWith('<a ') ? cut(cut(link, '>')?.[1] ?? '', '<')?.[0] : undefined;
  if (!DIGITS.test(count) || !name) return null;
  const isCommander = COMMANDER_ROWS.some((mark) => attributes.includes(mark));
  return { name: htmlText(name), quantity: Number(count), board: isCommander ? 'commander' : 'main' };
}

/** Decklist text for a Deckbox deck page (https://deckbox.org/sets/:id), or null when it doesn't look like one. */
export function deckboxDecklist(html: string): string | null {
  const table = elementBody(html, 'table', isMainTable);
  const title = cut(cut(cut(html, MAIN_TITLE)?.[1] ?? '', '>')?.[1] ?? '', '<')?.[0];
  const size = SIZE.exec(title ?? '')?.[1];
  if (!table || !size) return null;

  const cards: LinkedCard[] = [];
  for (const row of piecesAfter(table, '<tr')) {
    if (!cut(row, '>')?.[0].includes(CARD_ROW)) continue;
    const card = readRow(row);
    if (!card) return null;
    cards.push(card);
  }
  return mainDeckSize(cards) < Number(size) ? null : linkedDecklist(cards);
}
