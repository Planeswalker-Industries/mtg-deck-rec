import { COMMANDER_DECK_SIZE } from '../formats/commander/validate';

/** A preconstructed Commander deck as MTGJSON publishes it, its cards by oracle id. */
export interface MtgjsonPrecon {
  slug: string;
  name: string;
  setCode: string;
  /** YYYY-MM-DD. */
  releasedOn: string;
  sourceUrl: string | null;
  /** Oracle ids; each is among `cards` too. */
  commanders: string[];
  cards: { oracleId: string; name: string; quantity: number }[];
}

export type MtgjsonDeckResult = { kind: 'precon'; precon: MtgjsonPrecon } | { kind: 'other' } | { kind: 'malformed'; why: string };

/** MTGJSON's `type` for the paper decks sold ready to play. Its MTGO copies repeat them. */
const COMMANDER_DECK = 'Commander Deck';

const record = (value: unknown): Record<string, unknown> | null =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
const filled = (value: unknown): value is string => typeof value === 'string' && value !== '';

const slugOf = (name: string, setCode: string) =>
  `${name} ${setCode}`
    .normalize('NFD')
    .replace(/[\u0300-\u036f'’]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');

/** A precon's slug without its dashes: what its slug and its file's name have in common. */
export const preconKey = (slug: string) => slug.replaceAll('-', '');
/**
 * The key of the deck a file of the archive holds ("AllDeckFiles/WeAreTheBorg_TRC.json"). The archive names each file by
 * its deck and set, so a file that can't be read still says whose it is.
 */
export const deckFileKey = (fileName: string) => preconKey(slugOf(fileName.replace(/^.*\//, '').replace(/\.json$/i, ''), ''));

/**
 * One deck file of MTGJSON's `AllDeckFiles`: a Commander precon, some other product, or one we can't read. Only a file
 * that names another type is another product: a missing type is a broken file, not a deck that stopped being a precon.
 */
export function mtgjsonDeck(file: unknown): MtgjsonDeckResult {
  const deck = record(record(file)?.data);
  if (!deck || !filled(deck.type)) return { kind: 'malformed', why: 'no deck type' };
  if (deck.type !== COMMANDER_DECK) return { kind: 'other' };
  const { name, code, releaseDate, source } = deck;
  if (!filled(name) || !filled(code)) return { kind: 'malformed', why: 'no name or set code' };
  if (!filled(releaseDate) || !/^\d{4}-\d{2}-\d{2}$/.test(releaseDate)) return { kind: 'malformed', why: `${name}: no release date` };

  const cards = new Map<string, { oracleId: string; name: string; quantity: number }>();
  const read = (list: unknown): string[] | null => {
    if (!Array.isArray(list)) return null;
    const ids: string[] = [];
    for (const item of list) {
      const card = record(item);
      const oracleId = record(card?.identifiers)?.scryfallOracleId;
      const count = card?.count;
      if (!card || !filled(oracleId) || !filled(card.name) || typeof count !== 'number' || !Number.isInteger(count) || count < 1)
        return null;
      const held = cards.get(oracleId);
      // The same basic land in two printings is two entries.
      if (held) held.quantity += count;
      else cards.set(oracleId, { oracleId, name: card.name, quantity: count });
      ids.push(oracleId);
    }
    return ids;
  };
  const commanders = read(deck.commander);
  if (!commanders || !read(deck.mainBoard)) return { kind: 'malformed', why: `${name}: a card without an id, a name or a count` };
  if (commanders.length < 1 || commanders.length > 2) return { kind: 'malformed', why: `${name}: ${commanders.length} commanders` };
  const size = [...cards.values()].reduce((sum, card) => sum + card.quantity, 0);
  if (size !== COMMANDER_DECK_SIZE) return { kind: 'malformed', why: `${name}: ${size} cards` };
  return {
    kind: 'precon',
    precon: {
      slug: slugOf(name, code),
      name,
      setCode: code.toLowerCase(),
      releasedOn: releaseDate,
      sourceUrl: filled(source) && source.startsWith('https://') ? source : null,
      commanders,
      cards: [...cards.values()],
    },
  };
}

/** One deck a list: a set's Collector's Edition repeats the plain deck card for card, and the shorter name is the plain one. */
export function withoutRepeats(precons: readonly MtgjsonPrecon[]): MtgjsonPrecon[] {
  const kept = new Map<string, MtgjsonPrecon>();
  for (const precon of precons) {
    const cards = precon.cards.map((card) => `${card.oracleId}:${card.quantity}`).sort();
    const key = `${precon.setCode}|${cards.join()}`;
    const other = kept.get(key);
    if (!other || precon.name.length < other.name.length) kept.set(key, precon);
  }
  return [...kept.values()];
}
