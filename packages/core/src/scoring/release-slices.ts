/**
 * Release slices (T119 step 1b, design "Release slices"): the cold-start yardstick. For a release month m, the base is
 * what was known before (or just after) m, and the graded decks are later player decks running m's new cards. This is
 * the one authoritative implementation; `eval:ranker --release-slices` reads every count from it.
 *
 * Months are 'YYYY-MM' (a deck's `updated_month`, a card's first-printed month), compared as strings.
 */
import { sample, seededRandom, stableUnit } from './evaluate';

export const RELEASE_SLICE_ARMS = ['day0', 'lagged'] as const;
export type ReleaseSliceArm = (typeof RELEASE_SLICE_ARMS)[number];

/** Older cards hidden beside the new ones: the normal hold-out's 10, so ranking every new card high can't win alone. */
export const RELEASE_SLICE_OLDER_HIDDEN = 10;
/** The lagged arm's base runs one month past m; its graded decks start two months after m. */
const LAGGED_BASE_MONTHS_AFTER = 1;
const LAGGED_GRADED_MONTHS_AFTER = 2;
const MONTHS_PER_YEAR = 12;
/** Salts the hiding draw, so it never shares a stream with the hold-out's split or hiding. */
const HIDE_SALT = 'release-slice-hide';
/** stableUnit's [0, 1) scaled to a 32-bit seed. */
const UINT32_RANGE = 2 ** 32;

export interface SliceDeck {
  id: string;
  /** The month that decides the deck's side (for a cross-posted copy, its first copy's). */
  month: string;
  commanderIds: readonly number[];
  /** Non-basic cards in the 99. */
  cardIds: readonly number[];
  /** A player deck (TopDeck's tournament decks are not). */
  player: boolean;
}

export interface SliceCardFacts {
  /** First-printed month; null when unknown, which counts as older than any slice. */
  releaseMonth: string | null;
  /** `legal_commander = 'legal'`. */
  legal: boolean;
  nonland: boolean;
}

export interface ReleaseSliceOptions {
  seed: number;
  olderHidden?: number;
}

export interface GradedSliceDeck<D extends SliceDeck> {
  deck: D;
  /** The deck's new cards, all hidden. */
  newCards: number[];
  /** The new cards, then the older nonland cards drawn to hide with them. */
  hidden: number[];
}

export interface ReleaseSlice<D extends SliceDeck> {
  month: string;
  arm: ReleaseSliceArm;
  /** The base's last month, inclusive. */
  baseThrough: string;
  /** The graded decks' first month, inclusive (no upper bound). */
  gradedFrom: string;
  /** Base player decks, each stripped of cards first printed after `baseThrough` (previews). */
  base: D[];
  graded: GradedSliceDeck<D>[];
  /** Legal nonland cards first printed in m. */
  newCards: ReadonlySet<number>;
}

/** 'YYYY-MM' moved by a number of months. */
export function addMonths(month: string, months: number): string {
  const [year, mon] = month.split('-').map(Number);
  const index = (year ?? 0) * MONTHS_PER_YEAR + ((mon ?? 1) - 1) + months;
  const y = Math.floor(index / MONTHS_PER_YEAR);
  const m = index - y * MONTHS_PER_YEAR + 1;
  return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}`;
}

/**
 * One release month's arm:
 * - day 0: base month < m, graded month > m, so m itself is in neither and every new card has no base decks;
 * - lagged: base month ≤ m + 1, graded month ≥ m + 2.
 *
 * Graded decks are player decks running at least one new card, with no commander first printed in m, and at least
 * `olderHidden` older nonland cards to hide (as the hold-out skips decks too short to hide its 10). Hidden cards are the
 * deck's new cards plus `olderHidden` of its nonland cards first printed before m, drawn per deck from the seed.
 */
export function releaseSlice<D extends SliceDeck>(
  decks: readonly D[],
  cards: ReadonlyMap<number, SliceCardFacts>,
  m: string,
  arm: ReleaseSliceArm,
  { seed, olderHidden = RELEASE_SLICE_OLDER_HIDDEN }: ReleaseSliceOptions,
): ReleaseSlice<D> {
  const baseThrough = arm === 'day0' ? addMonths(m, -1) : addMonths(m, LAGGED_BASE_MONTHS_AFTER);
  const gradedFrom = arm === 'day0' ? addMonths(m, 1) : addMonths(m, LAGGED_GRADED_MONTHS_AFTER);
  const newCards = new Set<number>();
  for (const [id, c] of cards) if (c.releaseMonth === m && c.legal && c.nonland) newCards.add(id);
  const releaseOf = (id: number) => cards.get(id)?.releaseMonth ?? null;
  const releasedBy = (id: number, last: string) => {
    const month = releaseOf(id);
    return month === null || month <= last;
  };
  const isOlder = (id: number) => (cards.get(id)?.nonland ?? false) && releasedBy(id, addMonths(m, -1));

  const base: D[] = [];
  const graded: GradedSliceDeck<D>[] = [];
  for (const d of decks) {
    if (!d.player) continue;
    if (d.month <= baseThrough) {
      base.push({ ...d, cardIds: d.cardIds.filter((id) => releasedBy(id, baseThrough)) });
      continue;
    }
    if (d.month < gradedFrom) continue;
    if (d.commanderIds.some((id) => releaseOf(id) === m)) continue;
    const deckNew = d.cardIds.filter((id) => newCards.has(id));
    if (deckNew.length === 0) continue;
    const older = d.cardIds.filter(isOlder);
    if (older.length < olderHidden) continue;
    const random = seededRandom(Math.floor(stableUnit(`${seed}:${HIDE_SALT}:${m}:${d.id}`) * UINT32_RANGE));
    graded.push({ deck: d, newCards: deckNew, hidden: [...deckNew, ...sample(older, olderHidden, random)] });
  }
  return { month: m, arm, baseThrough, gradedFrom, base, graded, newCards };
}
