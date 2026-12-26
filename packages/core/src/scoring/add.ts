import type { CardCategory, CardTypeFilter } from '../contract';
import type { RoleTarget } from './cut';

/**
 * The type a card is filed under when it has several, first match wins: a land first, as the rules play it (Urza's Saga,
 * an artifact land and Dryad Arbor are lands), then an artifact creature is a creature. Mirrored in order by
 * `public.card_category` in Postgres (the check-rules mirror `card-category`).
 */
export const CATEGORY_PRECEDENCE: readonly CardCategory[] = [
  'land',
  'creature',
  'planeswalker',
  'battle',
  'instant',
  'sorcery',
  'artifact',
  'enchantment',
];

const clamp01 = (n: number) => Math.min(1, Math.max(0, n));

/**
 * Each type line's category once worked out: the mana base asks for every card each time it is read, which was half of a
 * Fix plan's time. Bounded by the catalog's distinct type lines.
 */
const categories = new Map<string, CardCategory>();

/** Category from the front face's card types (subtypes ignored), so a spell with a land back face is a spell. */
export function cardCategory(typeLine: string): CardCategory {
  const known = categories.get(typeLine);
  if (known !== undefined) return known;
  const front = typeLine.split(' // ')[0] ?? typeLine;
  const types = (front.split('—')[0] ?? front).toLowerCase();
  const category = CATEGORY_PRECEDENCE.find((c) => types.includes(c)) ?? 'artifact';
  categories.set(typeLine, category);
  return category;
}

/**
 * Whether a card is a land: its front face has the type (a modal land on its back doesn't make it one). The repo's one
 * land test; every group, count and score that asks reads it.
 */
export const isFrontLand = (typeLine: string): boolean => cardCategory(typeLine) === 'land';

/**
 * What the deckbuilder's type filter can require, in the order `cardTypes` lists them: the decklist order, not the
 * filing precedence, so a land creature carries creature then land. The literal tuple the search input's zod enum reads.
 */
export const TYPE_FILTERS = [
  'legendary',
  'creature',
  'planeswalker',
  'battle',
  'instant',
  'sorcery',
  'artifact',
  'enchantment',
  'land',
] as const satisfies readonly CardTypeFilter[];

/**
 * Every card type on the front face, plus the legendary supertype (subtypes ignored): an artifact creature is both,
 * a legendary creature carries legendary too. What the deckbuilder's type filter matches, where a card must carry
 * every type picked. Mirrors `public.card_types` in Postgres.
 */
export function cardTypes(typeLine: string): CardTypeFilter[] {
  const front = typeLine.split(' // ')[0] ?? typeLine;
  const types = (front.split('—')[0] ?? front).toLowerCase();
  return TYPE_FILTERS.filter((type) => types.includes(type));
}

/** How short the deck is in each role: 0 at or above its target, 1 with none at all. */
export function roleShortfalls(deckRoleCounts: ReadonlyMap<string, number>, targets: readonly RoleTarget[]): Map<string, number> {
  return new Map(targets.map((t) => [t.roleId, t.target > 0 ? clamp01((t.target - (deckRoleCounts.get(t.roleId) ?? 0)) / t.target) : 0]));
}

/** The largest shortfall among the card's roles, and the short roles it fills, most needed first. */
export function roleGap(cardRoleIds: readonly string[], shortfalls: ReadonlyMap<string, number>): { gap: number; roleIds: string[] } {
  const filled = [...new Set(cardRoleIds)]
    .filter((role) => (shortfalls.get(role) ?? 0) > 0)
    .sort((a, b) => (shortfalls.get(b) ?? 0) - (shortfalls.get(a) ?? 0));
  return { gap: shortfalls.get(filled[0] ?? '') ?? 0, roleIds: filled };
}
