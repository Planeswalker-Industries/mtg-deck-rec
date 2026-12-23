import { cut, isObject, linkedDecklist, parseJson, piecesAfter, type LinkedCard } from './linked-deck';

/**
 * The page's data arrives in script tags, each pushing one piece of a single text as a JSON string. The visible list is
 * not read: its class names change with every build of their site.
 */
const PIECE_START = 'self.__next_f.push([1,';
const PIECE_END = '])</script>';
/** The deck, as an object in that text. "recs" is their name for its cards. */
const DECK_START = '"decklist":{';
const COMMANDER_ROLE = 'commander';

/** The whole text, or null when any piece can't be read: a gap could fall inside the deck. */
function pageData(html: string): string | null {
  let data = '';
  for (const piece of piecesAfter(html, PIECE_START)) {
    const text = parseJson(cut(piece, PIECE_END)?.[0] ?? '');
    if (typeof text !== 'string') return null;
    data += text;
  }
  return data;
}

/** The JSON object that opens at `start`, up to its closing brace. */
function objectAt(text: string, start: number): unknown {
  let depth = 0;
  let inString = false;
  for (let i = start; i < text.length; i++) {
    const char = text[i];
    if (inString) {
      if (char === '\\') i++;
      else if (char === '"') inString = false;
    } else if (char === '"') inString = true;
    else if (char === '{') depth++;
    else if (char === '}' && --depth === 0) return parseJson(text.slice(start, i + 1));
  }
  return null;
}

/**
 * Decklist text for an EDHREC average-deck page (https://edhrec.com/commanders/:slug/average-deck), or null when it
 * doesn't look like one. Only names and quantities are read: EDHREC's numbers are never shown (CLAUDE.md).
 */
export function edhrecAverageDecklist(html: string): string | null {
  const data = pageData(html);
  const start = data?.indexOf(DECK_START) ?? -1;
  if (data === null || start < 0) return null;
  const deck = objectAt(data, start + DECK_START.length - 1);
  if (!isObject(deck) || !Array.isArray(deck.recs)) return null;

  const cards: LinkedCard[] = [];
  for (const rec of deck.recs) {
    // "$…" is a pointer to another part of the page's data, not a name.
    if (!isObject(rec) || typeof rec.name !== 'string' || rec.name.startsWith('$') || typeof rec.count !== 'number') return null;
    cards.push({ name: rec.name, quantity: rec.count, board: rec.role === COMMANDER_ROLE ? 'commander' : 'main' });
  }
  return linkedDecklist(cards);
}
