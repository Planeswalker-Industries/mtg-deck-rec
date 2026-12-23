import { cut, htmlText, linkedDecklist, piecesAfter, type LinkedCard } from './linked-deck';

/** The page lists the deck three times (images, by mana value, as a table); the table is the one with quantities. */
const TABLE_TAB = /\bid="tab_full_\d+"/;
const TABLE_TAB_END = 'id="tab_tools';
/** "Main 99 cards (85 distinct)", between <h5> tags, its spaces made single. */
const BOARD_HEADING = /^(\w+) (\d+) cards?\b/i;
/** Ahead of a card: its quantity, then its link, whose own text is the full name ("Wear // Tear"). */
const CARD = 'class="hover-imglink"';
const CARD_LINK = 'class="cardLink"';
const DIGITS = /^\d+$/;

const BOARDS: Readonly<Record<string, LinkedCard['board']>> = { main: 'main', commander: 'commander', companion: 'companion' };

function readCard(html: string, board: LinkedCard['board']): LinkedCard | null {
  const [count, link] = cut(cut(html, '>')?.[1] ?? '', '<a ') ?? ['', ''];
  const [attributes, text] = cut(link, '>') ?? ['', ''];
  const name = cut(text, '<')?.[0];
  if (!DIGITS.test(count.trim()) || !attributes.includes(CARD_LINK) || !name) return null;
  return { name: htmlText(name), quantity: Number(count), board };
}

/** Decklist text for an AetherHub deck page (https://aetherhub.com/Deck/:slug), or null when it doesn't look like one. */
export function aetherhubDecklist(html: string): string | null {
  const start = TABLE_TAB.exec(html)?.index;
  if (start === undefined) return null;
  const rest = html.slice(start);
  const tab = cut(rest, TABLE_TAB_END)?.[0] ?? rest;

  const cards: LinkedCard[] = [];
  for (const section of piecesAfter(tab, '<h5>')) {
    const [title, rows] = cut(section, '</h5>') ?? ['', ''];
    const [, name = '', size] = BOARD_HEADING.exec(title.replace(/\s+/g, ' ').trim()) ?? [];
    const board = BOARDS[name.toLowerCase()];
    if (!board) continue;
    const listed = piecesAfter(rows, CARD).flatMap((row) => readCard(row, board) ?? []);
    // Fewer cards than the heading counts means the rows changed: part of a deck is never imported.
    if (listed.reduce((sum, card) => sum + card.quantity, 0) < Number(size)) return null;
    cards.push(...listed);
  }
  return linkedDecklist(cards);
}
