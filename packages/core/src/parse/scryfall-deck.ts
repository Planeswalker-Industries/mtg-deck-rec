import type { Finish } from '../contract';
import { isObject, linkedDecklist, parseJson, type LinkedCard } from './linked-deck';

const COMMANDERS = 'commanders';
const COMPANION = 'companion';
/** Scryfall's sections that aren't the deck. The rest (nonlands, lands, a player's own columns) are. */
const OUTSIDE_DECK: ReadonlySet<string> = new Set(['sideboard', 'maybeboard', 'outside']);
const LEADING_QUANTITY = /^\d+\s*x?\s+/i;

const boardOf = (section: string): LinkedCard['board'] =>
  section === COMMANDERS ? 'commander' : section === COMPANION ? 'companion' : 'main';

/** Decklist text for a Scryfall deck's JSON export (https://api.scryfall.com/decks/:id/export/json), or null when it isn't one. */
export function scryfallDecklist(body: string): string | null {
  const deck = parseJson(body);
  if (!isObject(deck) || deck.object !== 'deck' || !isObject(deck.entries)) return null;

  const cards: LinkedCard[] = [];
  for (const [section, entries] of Object.entries(deck.entries)) {
    if (OUTSIDE_DECK.has(section)) continue;
    if (!Array.isArray(entries)) return null;
    for (const entry of entries) {
      if (!isObject(entry) || typeof entry.count !== 'number' || typeof entry.raw_text !== 'string') return null;
      const card = isObject(entry.card_digest) ? entry.card_digest : null;
      // A line Scryfall didn't recognise keeps its own words, so the player is asked about it; a blank one is nothing.
      const name = typeof card?.name === 'string' ? card.name : entry.raw_text.replace(LEADING_QUANTITY, '').trim();
      if (name === '') continue;
      const chosen = entry.printing_specified === true && typeof card?.set === 'string' && typeof card.collector_number === 'string';
      const finish: Finish | null = entry.finish === 'foil' || entry.finish === 'etched' ? entry.finish : null;
      cards.push({
        name,
        quantity: entry.count,
        board: boardOf(section),
        ...(chosen ? { setCode: card.set as string, collectorNumber: card.collector_number as string } : {}),
        ...(finish ? { finish } : {}),
      });
    }
  }
  return linkedDecklist(cards);
}
