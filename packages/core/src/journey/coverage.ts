import type { CardId, TagId, TagRef } from '../contract';
import { sweeperAmount, type Sweeper, type SweeperKind } from './sweepers';

/**
 * The two jobs counted inside Removal: mass removal and targeted removal. They are read from a card's Tagger tags,
 * matched by UUID (never slug or label). The tags come with their parents, so a one-sided sweeper carries the sweeper
 * tag. A card can do both (Cyclonic Rift) and some removal does neither, so the two never add up to Removal's count.
 * Mass removal is further told apart by kind, from the card's text (`sweepers.ts`): only some of it is a board wipe.
 * For display only: ranking reads none of this.
 */

export type CoverageKey = 'massRemoval' | 'targetedRemoval';
/** The kinds with a name of their own; an "unclear" card shows only in mass removal's total. */
export type WipeKind = Exclude<SweeperKind, 'unclear'>;

interface Words {
  label: string;
  /** One of them in a sentence: "your last board wipe". */
  one: string;
}

export interface CoverageKind extends Words {
  key: CoverageKey;
  tagId: TagId;
  /** The parent role's id. */
  roleId: string;
}

/** The Removal role's id (its Tagger tag), the parent of both kinds. */
export const REMOVAL_ROLE_ID = '444f824c-f910-4530-9dbe-ede7a84cd7f9';
/** Scryfall Tagger's `sweeper` tag. */
export const SWEEPER_TAG_ID = '3fb7e4fd-5304-4120-b7c4-8a89f70ad3f0' as TagId;
/** Scryfall Tagger's `spot-removal` tag. */
export const SPOT_REMOVAL_TAG_ID = 'cc12d27d-1d0e-4849-9551-71caead74d24' as TagId;

/** Mass removal first: it is the more specific job, so it names a pair of cards that shares both. */
export const COVERAGE: readonly CoverageKind[] = [
  { key: 'massRemoval', label: 'Mass removal', one: 'mass removal card', tagId: SWEEPER_TAG_ID, roleId: REMOVAL_ROLE_ID },
  { key: 'targetedRemoval', label: 'Targeted removal', one: 'targeted removal card', tagId: SPOT_REMOVAL_TAG_ID, roleId: REMOVAL_ROLE_ID },
];

/** Mass removal's kinds, in the order they are listed. */
export const WIPE_KINDS: readonly (Words & { key: WipeKind })[] = [
  { key: 'broad', label: 'Board wipes', one: 'board wipe' },
  { key: 'selective', label: 'Selective wipes', one: 'selective wipe' },
  { key: 'damage', label: 'Damage-based sweepers', one: 'damage-based sweeper' },
  { key: 'bounce', label: 'Mass bounce', one: 'mass bounce card' },
];

/** A row's words, whether it is one of the two jobs or a kind of mass removal. */
export const coverageWordsFor = (key: CoverageKey | WipeKind): Words => [...COVERAGE, ...WIPE_KINDS].find((entry) => entry.key === key)!;

/** A card's tags. `undefined`: not loaded; `null` or empty: it has none. */
export type TagsOf = (id: CardId) => readonly TagRef[] | null | undefined;
/** What a sweeper-tagged card does; undefined while its text isn't loaded. Only ever asked about tagged cards. */
export type SweeperOf = (id: CardId) => Sweeper | undefined;

export interface WipeCounts {
  counts: Record<WipeKind, number>;
  /** The damage-based ones' numbers, one a copy ("13 damage"), where the text gives one. */
  amounts: string[];
}

export interface CoverageCounts {
  counts: Record<CoverageKey, number>;
  /** Copies in both. */
  both: number;
  /** Mass removal by kind; null until the text of every card in its total is loaded. */
  kinds: WipeCounts | null;
}

export interface CoverageChange {
  key: CoverageKey | WipeKind;
  from: number;
  to: number;
  /**
   * The deck goes from one card of this row to none, and no commander is one. Of the kinds that are not the whole of
   * mass removal's move, only board wipes are ever "the last".
   */
  lostLast: boolean;
  /** The deck goes from none of this row to one, and no commander already was one. */
  gainedFirst: boolean;
  /** With the last board wipe gone, the other mass removal that stays: how much, and the card when it is just one. */
  stays?: { count: number; only: Sweeper | null };
}

type Entry = { cardId: CardId; quantity: number };

const carries = (tags: ReturnType<TagsOf>, kind: CoverageKind): boolean => tags?.some((t) => t.id === kind.tagId) ?? false;

export const isSweeper = (tags: ReturnType<TagsOf>): boolean => tags?.some((t) => t.id === SWEEPER_TAG_ID) ?? false;

const allLoaded = (ids: readonly CardId[], tagsOf: TagsOf): boolean => ids.every((id) => tagsOf(id) !== undefined);

function wipeCounts(entries: readonly Entry[], tagsOf: TagsOf, sweeperOf: SweeperOf): WipeCounts | null {
  const counts: Record<WipeKind, number> = { broad: 0, selective: 0, damage: 0, bounce: 0 };
  const amounts: string[] = [];
  for (const { cardId, quantity } of entries) {
    if (!isSweeper(tagsOf(cardId))) continue;
    const sweeper = sweeperOf(cardId);
    if (!sweeper) return null;
    if (sweeper.kind === 'unclear') continue;
    counts[sweeper.kind] += quantity;
    const amount = sweeper.kind === 'damage' ? sweeperAmount(sweeper) : null;
    if (amount !== null) amounts.push(...Array<string>(quantity).fill(amount));
  }
  return { counts, amounts };
}

/**
 * Copies doing each job among `entries`, the cards Removal's own count takes (the main deck, so no commander). Null
 * until every entry's tags are loaded: a partial count would read as a real one. The totals don't wait for the texts
 * the kinds are read from.
 */
export function coverageCounts(entries: readonly Entry[], tagsOf: TagsOf, sweeperOf?: SweeperOf): CoverageCounts | null {
  if (
    !allLoaded(
      entries.map((e) => e.cardId),
      tagsOf,
    )
  )
    return null;
  const counts: Record<CoverageKey, number> = { massRemoval: 0, targetedRemoval: 0 };
  let both = 0;
  for (const { cardId, quantity } of entries) {
    const tags = tagsOf(cardId);
    const kinds = COVERAGE.filter((kind) => carries(tags, kind));
    for (const kind of kinds) counts[kind.key] += quantity;
    if (kinds.length === COVERAGE.length) both += quantity;
  }
  return { counts, both, kinds: sweeperOf ? wipeCounts(entries, tagsOf, sweeperOf) : null };
}

interface Trade {
  entries: readonly Entry[];
  commanderIds: readonly CardId[];
  /** Null when the deck doesn't hold it: a card can't leave a deck it isn't in. */
  leaving: CardId | null;
  cardIn: CardId | null;
}

/**
 * The rows for mass removal: its total and the kinds that move, never two that say the same thing. `waiting` while a
 * text that bears on the kinds isn't in.
 */
function massChanges(
  { entries, commanderIds, leaving, cardIn }: Trade,
  tagsOf: TagsOf,
  sweeperOf: SweeperOf,
): { rows: CoverageChange[]; waiting: boolean } {
  const swept = (id: CardId | null): id is CardId => id !== null && isSweeper(tagsOf(id));
  const total = entries.reduce((n, e) => n + (swept(e.cardId) ? e.quantity : 0), 0);
  const after = total - (swept(leaving) ? 1 : 0) + (swept(cardIn) ? 1 : 0);
  const commanders = commanderIds.filter(swept);
  const parent: CoverageChange | null =
    total === after
      ? null
      : {
          key: 'massRemoval',
          from: total,
          to: after,
          lostLast: after === 0 && total === 1 && commanders.length === 0,
          gainedFirst: total === 0 && commanders.length === 0,
        };

  const held = [...commanderIds, ...entries.map((e) => e.cardId), cardIn, leaving].filter(swept);
  const known = new Map(held.map((id) => [id, sweeperOf(id)]));
  // A kind is only told once every text that bears on it is in.
  if ([...known.values()].some((s) => s === undefined)) return { rows: parent ? [parent] : [], waiting: true };
  const kindOf = (id: CardId | null): SweeperKind | null => (swept(id) ? known.get(id)!.kind : null);

  /** The deck's mass removal once traded, commanders included, a card for each copy. */
  const left = [...commanderIds, ...entries.flatMap((e) => Array<CardId>(e.quantity).fill(e.cardId))].filter(swept);
  if (swept(leaving)) left.splice(left.lastIndexOf(leaving), 1);
  if (swept(cardIn)) left.push(cardIn);
  // One that is unclear may be a board wipe too, so none is called the last or the first beside it.
  const unsure = (ids: readonly CardId[]) => ids.some((id) => kindOf(id) === 'unclear');

  const rows = WIPE_KINDS.flatMap(({ key }): CoverageChange[] => {
    const from = entries.reduce((n, e) => n + (kindOf(e.cardId) === key ? e.quantity : 0), 0);
    const to = from - (kindOf(leaving) === key ? 1 : 0) + (kindOf(cardIn) === key ? 1 : 0);
    if (from === to) return [];
    const commander = commanders.some((id) => kindOf(id) === key);
    const whole = parent?.from === from && parent.to === to;
    const row: CoverageChange = {
      key,
      from,
      to,
      lostLast: whole && parent.lostLast,
      gainedFirst: whole && parent.gainedFirst,
    };
    if (key !== 'broad' || commander) return [row];
    if (to === 0 && from === 1 && !row.lostLast && left.length > 0 && !unsure(left)) {
      return [{ ...row, lostLast: true, stays: { count: left.length, only: left.length === 1 ? known.get(left[0]!)! : null } }];
    }
    return [{ ...row, gainedFirst: from === 0 && !unsure([...commanderIds, ...entries.map((e) => e.cardId)]) }];
  });

  const said = parent && rows.some((row) => row.from === parent.from && row.to === parent.to);
  return { rows: parent && !said ? [parent, ...rows] : rows, waiting: false };
}

/**
 * The counts that move when one copy of `out` leaves `entries` and one of `cardIn` joins (either may be null): mass
 * removal and its kinds, then targeted removal. A swap of one board wipe for another moves nothing. `entries` is the
 * deck before the trade, with `out` still in it. Null until the tags of every entry, commander and traded card are
 * loaded, and while a text that isn't in may yet show that something moves.
 */
export function coverageChanges(
  entries: readonly Entry[],
  commanderIds: readonly CardId[],
  out: CardId | null,
  cardIn: CardId | null,
  tagsOf: TagsOf,
  sweeperOf: SweeperOf = () => undefined,
): CoverageChange[] | null {
  const others = [...commanderIds, out, cardIn].filter((id): id is CardId => id !== null);
  const before = coverageCounts(entries, tagsOf);
  if (before === null || !allLoaded(others, tagsOf)) return null;

  const leaving = entries.some((e) => e.cardId === out && e.quantity > 0) ? out : null;
  const does = (id: CardId | null, kind: CoverageKind) => id !== null && carries(tagsOf(id), kind);
  const targeted = COVERAGE.filter((kind) => kind.key === 'targetedRemoval').flatMap((kind): CoverageChange[] => {
    const from = before.counts[kind.key];
    const to = from - (does(leaving, kind) ? 1 : 0) + (does(cardIn, kind) ? 1 : 0);
    if (from === to) return [];
    const commanderDoes = commanderIds.some((id) => does(id, kind));
    return [{ key: kind.key, from, to, lostLast: to === 0 && from === 1 && !commanderDoes, gainedFirst: from === 0 && !commanderDoes }];
  });
  const mass = massChanges({ entries, commanderIds, leaving, cardIn }, tagsOf, sweeperOf);
  const changes = [...mass.rows, ...targeted];
  // Swapping one sweeper for another can turn a board wipe into one damage without moving any total.
  const unread = mass.waiting && [leaving, cardIn].some((id) => id !== null && isSweeper(tagsOf(id)));
  return changes.length === 0 && unread ? null : changes;
}

/**
 * The job both cards do, mass removal first, named by their kind when they are of the same known one; null when they
 * share none or either card's tags aren't loaded.
 */
export function sharedCoverage(a: CardId, b: CardId, tagsOf: TagsOf, sweeperOf?: SweeperOf): (CoverageKind & Words) | null {
  const shared = COVERAGE.find((kind) => carries(tagsOf(a), kind) && carries(tagsOf(b), kind));
  if (!shared) return null;
  if (shared.key !== 'massRemoval') return shared;
  const kind = sweeperOf?.(a)?.kind;
  const same = WIPE_KINDS.find((wipe) => wipe.key === kind && sweeperOf?.(b)?.kind === kind);
  return same ? { ...shared, label: same.label, one: same.one } : shared;
}
