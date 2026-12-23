import { readQuantity } from './quantity';

/** One `<Cards … />` entry of a Magic Online deck file. */
export interface DekCard {
  name: string;
  /** Null when the entry's quantity can't be read; `quantityText` then holds what it said. */
  quantity: number | null;
  quantityText: string;
  sideboard: boolean;
}

/** Each `<Cards …>` tag's attributes. Quoted values may hold a `>`. */
const CARD_TAG = /<Cards\b((?:"[^"]*"|'[^']*'|[^>"'])*)>/gi;
const ATTRIBUTE = /([\w:]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;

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
  for (const [, attributes = ''] of text.matchAll(CARD_TAG)) {
    const values = new Map<string, string>();
    for (const [, key = '', double, single] of attributes.matchAll(ATTRIBUTE)) {
      values.set(key.toLowerCase(), decode(double ?? single ?? '').trim());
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
