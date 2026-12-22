import type { CardId, TagId, TagRef } from '../contract';

/**
 * The two jobs counted inside Removal: board wipes and targeted removal. They are read from a card's Tagger tags,
 * matched by UUID (never slug or label). The tags come with their parents, so a one-sided sweeper carries the sweeper
 * tag. A card can do both (Cyclonic Rift) and some removal does neither, so the two never add up to Removal's count.
 * For display only: ranking reads none of this.
 */

export type CoverageKey = 'boardWipes' | 'targetedRemoval';

export interface CoverageKind {
  key: CoverageKey;
  label: string;
  /** One of them in a sentence: "your last board wipe". */
  one: string;
  tagId: TagId;
  /** The parent role's id. */
  roleId: string;
}

/** The Removal role's id (its Tagger tag), the parent of both kinds. */
const REMOVAL_ROLE_ID = '444f824c-f910-4530-9dbe-ede7a84cd7f9';
/** Scryfall Tagger's `sweeper` tag. */
export const SWEEPER_TAG_ID = '3fb7e4fd-5304-4120-b7c4-8a89f70ad3f0' as TagId;
/** Scryfall Tagger's `spot-removal` tag. */
export const SPOT_REMOVAL_TAG_ID = 'cc12d27d-1d0e-4849-9551-71caead74d24' as TagId;

/** Board wipes first: it is the more specific job, so it names a pair of cards that shares both. */
export const COVERAGE: readonly CoverageKind[] = [
  { key: 'boardWipes', label: 'Board wipes', one: 'board wipe', tagId: SWEEPER_TAG_ID, roleId: REMOVAL_ROLE_ID },
  { key: 'targetedRemoval', label: 'Targeted removal', one: 'targeted removal card', tagId: SPOT_REMOVAL_TAG_ID, roleId: REMOVAL_ROLE_ID },
];

/** A card's tags. `undefined`: not loaded; `null` or empty: it has none. */
export type TagsOf = (id: CardId) => readonly TagRef[] | null | undefined;

export interface CoverageCounts {
  counts: Record<CoverageKey, number>;
  /** Copies in both. */
  both: number;
}

export interface CoverageChange {
  key: CoverageKey;
  from: number;
  to: number;
  /** The deck goes from one card with this job to none, and no commander does it. */
  lostLast: boolean;
  /** The deck goes from no card with this job to one, and no commander already did it. */
  gainedFirst: boolean;
}

type Entry = { cardId: CardId; quantity: number };

const carries = (tags: ReturnType<TagsOf>, kind: CoverageKind): boolean => tags?.some((t) => t.id === kind.tagId) ?? false;

const allLoaded = (ids: readonly CardId[], tagsOf: TagsOf): boolean => ids.every((id) => tagsOf(id) !== undefined);

/**
 * Copies doing each job among `entries`, the cards Removal's own count takes (the main deck, so no commander). Null
 * until every entry's tags are loaded: a partial count would read as a real one.
 */
export function coverageCounts(entries: readonly Entry[], tagsOf: TagsOf): CoverageCounts | null {
  if (
    !allLoaded(
      entries.map((e) => e.cardId),
      tagsOf,
    )
  )
    return null;
  const counts: Record<CoverageKey, number> = { boardWipes: 0, targetedRemoval: 0 };
  let both = 0;
  for (const { cardId, quantity } of entries) {
    const tags = tagsOf(cardId);
    const kinds = COVERAGE.filter((kind) => carries(tags, kind));
    for (const kind of kinds) counts[kind.key] += quantity;
    if (kinds.length === COVERAGE.length) both += quantity;
  }
  return { counts, both };
}

/**
 * The counts that move when one copy of `out` leaves `entries` and one of `cardIn` joins (either may be null), in
 * `COVERAGE` order; a swap of one board wipe for another moves nothing. `entries` is the deck before the trade, with
 * `out` still in it: a card the deck doesn't hold can't leave it. Null until the tags of every entry, commander and
 * traded card are loaded.
 */
export function coverageChanges(
  entries: readonly Entry[],
  commanderIds: readonly CardId[],
  out: CardId | null,
  cardIn: CardId | null,
  tagsOf: TagsOf,
): CoverageChange[] | null {
  const others = [...commanderIds, out, cardIn].filter((id): id is CardId => id !== null);
  const before = coverageCounts(entries, tagsOf);
  if (before === null || !allLoaded(others, tagsOf)) return null;

  const leaving = entries.some((e) => e.cardId === out && e.quantity > 0) ? out : null;
  return COVERAGE.flatMap((kind) => {
    const does = (id: CardId | null) => id !== null && carries(tagsOf(id), kind);
    const from = before.counts[kind.key];
    const to = from - (does(leaving) ? 1 : 0) + (does(cardIn) ? 1 : 0);
    if (from === to) return [];
    const commanderDoes = commanderIds.some(does);
    return [{ key: kind.key, from, to, lostLast: to === 0 && from === 1 && !commanderDoes, gainedFirst: from === 0 && !commanderDoes }];
  });
}

/** The job both cards do, board wipes first; null when they share none or either card's tags aren't loaded. */
export function sharedCoverage(a: CardId, b: CardId, tagsOf: TagsOf): CoverageKind | null {
  return COVERAGE.find((kind) => carries(tagsOf(a), kind) && carries(tagsOf(b), kind)) ?? null;
}
