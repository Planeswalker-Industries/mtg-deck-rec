import { elementBody, isObject, linkedDecklist, mainDeckSize, parseJson, type LinkedCard } from './linked-deck';

/** The deck page carries its whole state as JSON in one script tag, which has this attribute. */
const PAGE_STATE = 'data-page="app"';

/** Where an entry's zone puts it; the others (sideboard, maybeboard, tokens) aren't the deck. */
const BOARDS: Readonly<Record<string, LinkedCard['board']>> = { main: 'main', commander: 'commander', companion: 'companion' };

/** Decklist text for a Deckstats deck page (https://deckstats.net/decks/:id-:slug), or null when it doesn't look like one. */
export function deckstatsDecklist(html: string): string | null {
  const page = parseJson(elementBody(html, 'script', (attributes) => attributes.includes(PAGE_STATE)) ?? '');
  const props = isObject(page) && isObject(page.props) ? page.props : null;
  if (!props || !isObject(props.deck) || !Array.isArray(props.entries)) return null;

  const cards: LinkedCard[] = [];
  for (const entry of props.entries) {
    if (!isObject(entry) || typeof entry.zone !== 'string' || typeof entry.name !== 'string' || typeof entry.amount !== 'number')
      return null;
    const board = BOARDS[entry.zone];
    if (!board) continue;
    const { set_abbr: setCode, collector_number: collectorNumber } = isObject(entry.printing) ? entry.printing : {};
    cards.push({
      name: entry.name,
      quantity: entry.amount,
      board: entry.is_commander === true ? 'commander' : board,
      ...(typeof setCode === 'string' && typeof collectorNumber === 'string' ? { setCode, collectorNumber } : {}),
      ...(entry.is_foil === true ? { finish: 'foil' as const } : {}),
    });
  }
  // Fewer cards than the page counts means a zone was renamed: part of a deck is never imported.
  const size = props.deck.number_cards_main;
  if (typeof size !== 'number' || mainDeckSize(cards) < size) return null;
  return linkedDecklist(cards);
}
