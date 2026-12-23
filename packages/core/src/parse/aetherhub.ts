import { htmlText, linkedDecklist, mainDeckSize, type LinkedCard } from './linked-deck';

/** The page lists the deck three times (images, by mana value, as a table); the table is the one with quantities. */
const TABLE_TAB = /\bid="tab_full_\d+"[^>]*>([\s\S]*?)(?=\bid="tab_tools|$)/i;
/** "<h5>Main 99 cards (85 distinct) </h5>" */
const BOARD_HEADING = /<h5>\s*([^<]*?)\s+(\d+)\s+cards?\b[^<]*<\/h5>/gi;
/** A quantity, then the card's link, whose own text is the full name ("Wear // Tear") ahead of a hover image. */
const CARD = /\bclass="hover-imglink"[^>]*>\s*(\d+)\s*<a\b[^>]*\bclass="cardLink"[^>]*>([^<]+)</gi;

const BOARDS: Readonly<Record<string, LinkedCard['board']>> = { main: 'main', commander: 'commander', companion: 'companion' };

/** Decklist text for an AetherHub deck page (https://aetherhub.com/Deck/:slug), or null when it doesn't look like one. */
export function aetherhubDecklist(html: string): string | null {
  const tab = TABLE_TAB.exec(html)?.[1];
  if (!tab) return null;
  const headings = [...tab.matchAll(BOARD_HEADING)];

  const cards: LinkedCard[] = [];
  for (const [i, heading] of headings.entries()) {
    const board = BOARDS[(heading[1] ?? '').toLowerCase()];
    if (!board) continue;
    const section = tab.slice(heading.index, headings[i + 1]?.index);
    const listed = [...section.matchAll(CARD)].map(([, count, name]) => ({ name: htmlText(name ?? ''), quantity: Number(count), board }));
    // Fewer cards than the heading counts means the rows changed: part of a deck is never imported.
    if (mainDeckSize(listed.map((card) => ({ ...card, board: 'main' as const }))) < Number(heading[2])) return null;
    cards.push(...listed);
  }
  return linkedDecklist(cards);
}
