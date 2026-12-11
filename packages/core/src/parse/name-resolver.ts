import { normalizeName } from './normalize';

/**
 * How a name can name a card (`card_names.kind`), strongest first: a card's full name beats a face's (Demonic Tutor the
 * card, not the back face of Emeritus of Woe // Demonic Tutor), which beats a flavor name, then a printing's printed
 * name, then an Alchemy name.
 */
export const NAME_KINDS = ['full', 'face', 'flavor', 'printed', 'alchemy'] as const;

/**
 * What the loose tier strips from a normalized name, so `________ Goblin` meets `_____ Goblin` and `With Great
 * Power...` meets `With Great Power . . .`. Mirrors `card_names.name_loose` (`20260914000100_loose_name_matching.sql`).
 */
const LOOSE_KEY_PATTERN = /[^a-z0-9]+/g;

const looseKey = (normalized: string): string => normalized.replace(LOOSE_KEY_PATTERN, '');

/** A kind the list doesn't know ranks after every kind it does. */
const rankOf = (kind: string): number => {
  const i = (NAME_KINDS as readonly string[]).indexOf(kind);
  return i === -1 ? NAME_KINDS.length : i;
};

/** The cards a key names at its strongest kind, each with whether it is legal in Commander. */
interface Entry<T> {
  rank: number;
  legal: Map<T, boolean>;
}

function addRow<T>(index: Map<string, Entry<T>>, key: string, rank: number, id: T, legal: boolean): void {
  const entry = index.get(key);
  if (!entry || rank < entry.rank) index.set(key, { rank, legal: new Map([[id, legal]]) });
  else if (rank === entry.rank) entry.legal.set(id, (entry.legal.get(id) ?? false) || legal);
}

/** The one card an entry means: its only card, else the only one of its cards legal in Commander, else none. */
function pick<T>(entry: Entry<T>): T | null {
  const ids = [...entry.legal.keys()];
  if (ids.length === 1) return ids[0] ?? null;
  const legal = ids.filter((id) => entry.legal.get(id));
  return legal.length === 1 ? (legal[0] ?? null) : null;
}

/**
 * A resolver from card names (`card_names` rows: normalized name, kind, the card it names, and whether that card is
 * legal in Commander) to the one card a name means. It shares the paste path's `resolve_card_names` kind order, loose
 * key and legality preference, but stricter: where that SQL still picks a card from a tie (by release date), this
 * answers null, and its loose tier ranks every kind rather than tying flavor, printed and alchemy.
 *
 * It tries the exact normalized name first, then, when no row has it, the loose key (letters and digits only). Each
 * tier looks only at the strongest kind that holds the name, and answers there when one card has it, or when exactly
 * one of the cards that do is legal in Commander; otherwise null. So "Demonic Tutor" is the card, though a face of
 * another card shares the name, and "Pick Your Poison" is the legal sorcery, not the playtest card. A row without
 * `legal` counts as not legal, so such a tie stays null.
 */
export function nameResolver<T>(rows: Iterable<{ name: string; kind: string; id: T; legal?: boolean }>): (name: string) => T | null {
  const exact = new Map<string, Entry<T>>();
  const loose = new Map<string, Entry<T>>();
  for (const row of rows) {
    const rank = rankOf(row.kind);
    const legal = row.legal ?? false;
    addRow(exact, row.name, rank, row.id, legal);
    const key = looseKey(row.name);
    if (key) addRow(loose, key, rank, row.id, legal);
  }
  return (name) => {
    const normalized = normalizeName(name);
    const hit = exact.get(normalized);
    if (hit) return pick(hit);
    const key = looseKey(normalized);
    const looseHit = key ? loose.get(key) : undefined;
    return looseHit ? pick(looseHit) : null;
  };
}
