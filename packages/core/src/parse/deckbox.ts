import { htmlText, linkedDecklist, mainDeckSize, type LinkedCard } from './linked-deck';

/** The main deck's table. The sideboard has a table of its own; an inventory or wishlist page has neither. */
const MAIN_TABLE = /<table\b[^>]*\bclass="set_cards\b[^"]*\bmain\b[^"]*"[^>]*>([\s\S]*?)<\/table>/i;
/** "Main Deck - 100 cards, 82 distinct" */
const MAIN_SIZE = /\bid="deck_main"[^>]*>[^<]*?(\d+)\s+cards?\b/i;
const CARD_ROW = /<tr\b([^>]*\bdata-id="[^>]*)>([\s\S]*?)<\/tr>/gi;
const COMMANDER_ROW = /\bdata-is-(?:commander|partner)="1"/i;
const COUNT = /\bclass="card_count\b[^"]*"[^>]*>\s*(\d+)\s*</i;
const NAME = /\bclass="card_name\b[^"]*"[^>]*>\s*<a\b[^>]*>([^<]+)<\/a>/i;

/** Decklist text for a Deckbox deck page (https://deckbox.org/sets/:id), or null when it doesn't look like one. */
export function deckboxDecklist(html: string): string | null {
  const table = MAIN_TABLE.exec(html)?.[1];
  const size = MAIN_SIZE.exec(html)?.[1];
  if (!table || !size) return null;

  const cards: LinkedCard[] = [];
  for (const [, attributes = '', row = ''] of table.matchAll(CARD_ROW)) {
    const count = COUNT.exec(row)?.[1];
    const name = NAME.exec(row)?.[1];
    if (!count || !name) return null;
    cards.push({ name: htmlText(name), quantity: Number(count), board: COMMANDER_ROW.test(attributes) ? 'commander' : 'main' });
  }
  return mainDeckSize(cards) < Number(size) ? null : linkedDecklist(cards);
}
