import { normalizeName } from './normalize';

/**
 * How a name can name a card (`card_names.kind`), strongest first: a card's full name beats a face's (Demonic Tutor the
 * card, not the back face of Emeritus of Woe // Demonic Tutor), which beats a flavor or an Alchemy name.
 */
export const NAME_KINDS = ['full', 'face', 'flavor', 'alchemy'] as const;

/** A kind the list doesn't know ranks after every kind it does. */
const rankOf = (kind: string): number => {
  const i = (NAME_KINDS as readonly string[]).indexOf(kind);
  return i === -1 ? NAME_KINDS.length : i;
};

/**
 * A resolver from card names (`card_names` rows: normalized name, kind, and the card it names) to the one card a name
 * means. It looks only at the strongest kind that matches the name, and answers there only when exactly one card has
 * the name at that kind; otherwise null. So "Demonic Tutor" is the card, though a face of another card shares the name.
 */
export function nameResolver<T>(rows: Iterable<{ name: string; kind: string; id: T }>): (name: string) => T | null {
  const best = new Map<string, { rank: number; ids: Set<T> }>();
  for (const row of rows) {
    const rank = rankOf(row.kind);
    const entry = best.get(row.name);
    if (!entry || rank < entry.rank) best.set(row.name, { rank, ids: new Set([row.id]) });
    else if (rank === entry.rank) entry.ids.add(row.id);
  }
  return (name) => {
    const entry = best.get(normalizeName(name));
    return entry && entry.ids.size === 1 ? ([...entry.ids][0] ?? null) : null;
  };
}
