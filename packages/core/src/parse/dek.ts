import { readQuantity } from './quantity';

/** One `<Cards … />` entry of a Magic Online deck file. */
export interface DekCard {
  name: string;
  /** Null when the entry's quantity can't be read; `quantityText` then holds what it said. */
  quantity: number | null;
  quantityText: string;
  sideboard: boolean;
}

const CARD_TAG_START = /<Cards\b/gi;
/** What ends a stretch of a tag outside quotes. */
const TAG_BREAK = /["'<>]/g;
/** An attribute, or a word that is none, taken whole so that it isn't tried again from each of its letters. */
const ATTRIBUTE = /([\w:]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'))?/g;

/**
 * Each `<Cards …>` tag's attributes. Quoted values may hold a `>`. A tag that never closes is passed over at the next
 * `<`, so a broken file of any size is read once.
 */
function* cardTags(text: string): Generator<string> {
  // Copies: a pattern with "g" keeps its place in the text on itself.
  const starts = new RegExp(CARD_TAG_START);
  const breaks = new RegExp(TAG_BREAK);
  while (starts.exec(text)) {
    const from = starts.lastIndex;
    breaks.lastIndex = from;
    for (let found = breaks.exec(text); found; found = breaks.exec(text)) {
      const [mark] = found;
      if (mark === '<') break;
      if (mark === '>') {
        yield text.slice(from, found.index);
        starts.lastIndex = breaks.lastIndex;
        break;
      }
      const close = text.indexOf(mark, breaks.lastIndex);
      if (close < 0) break;
      breaks.lastIndex = close + 1;
    }
  }
}

const ENTITIES: ReadonlyMap<string, string> = new Map(Object.entries({ amp: '&', quot: '"', apos: "'", lt: '<', gt: '>' }));

const decode = (value: string): string =>
  value.replace(/&(?:#x([0-9a-f]{1,6})|#(\d{1,7})|([a-z]+));/gi, (entity, hex?: string, decimal?: string, name?: string) => {
    if (name !== undefined) return ENTITIES.get(name.toLowerCase()) ?? entity;
    const code = hex !== undefined ? Number.parseInt(hex, 16) : Number(decimal);
    return code <= 0x10ffff ? String.fromCodePoint(code) : entity;
  });

/** Magic Online writes a split card's halves with a bare slash ("Refuse/Cooperate"); the catalog has "Refuse // Cooperate". */
const cardName = (name: string): string => name.replace(/^([^/]+)\/([^/]+)$/, (_, a: string, b: string) => `${a.trim()} // ${b.trim()}`);

/** Whether text is a Magic Online deck file: XML with a `Deck` root and `Cards` entries. */
export const looksLikeDek = (text: string): boolean => /<Deck[\s>]/i.test(text) && /<Cards\s/i.test(text);

/**
 * The cards of a Magic Online `.dek` file, in file order. Reads the entries' attributes rather than the XML: the format
 * is one flat list, and an XML parser would be a dependency (or browser-only) for that.
 */
export function parseDek(text: string): DekCard[] {
  const cards: DekCard[] = [];
  for (const attributes of cardTags(text)) {
    const values = new Map<string, string>();
    for (const [, key = '', double, single] of attributes.matchAll(ATTRIBUTE)) {
      const value = double ?? single;
      if (value !== undefined) values.set(key.toLowerCase(), decode(value).trim());
    }
    const name = values.get('name');
    if (!name) continue;
    const quantityText = values.get('quantity') ?? '';
    cards.push({
      name: cardName(name),
      quantity: quantityText === '' ? 1 : readQuantity(quantityText),
      quantityText,
      sideboard: values.get('sideboard')?.toLowerCase() === 'true',
    });
  }
  return cards;
}
