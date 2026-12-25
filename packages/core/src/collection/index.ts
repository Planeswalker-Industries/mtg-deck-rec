import type { CardSet, ColorIdentity } from '../contract';
import { cardCategory } from '../scoring/add';

/**
 * The collection view's groups, in the order they're shown. A card goes in the first that fits: an artifact creature
 * is a creature, a legendary creature is filed apart from the rest because it can lead a Commander deck.
 */
export const COLLECTION_GROUPS = [
  'legendary_creature',
  'creature',
  'planeswalker',
  'battle',
  'instant',
  'sorcery',
  'artifact',
  'enchantment',
  'land',
] as const;

export type CollectionGroup = (typeof COLLECTION_GROUPS)[number];

export const COLLECTION_GROUP_LABELS: Record<CollectionGroup, string> = {
  legendary_creature: 'Legendary creatures',
  creature: 'Creatures',
  planeswalker: 'Planeswalkers',
  battle: 'Battles',
  instant: 'Instants',
  sorcery: 'Sorceries',
  artifact: 'Artifacts',
  enchantment: 'Enchantments',
  land: 'Lands',
};

/** The group a card is shown under, from its front face's types. */
export function collectionGroup(typeLine: string): CollectionGroup {
  const category = cardCategory(typeLine);
  if (category !== 'creature') return category;
  const front = typeLine.split(' // ')[0] ?? typeLine;
  const supertypes = (front.split('—')[0] ?? front).toLowerCase();
  return supertypes.includes('legendary') ? 'legendary_creature' : 'creature';
}

export const MANA_COLORS = ['W', 'U', 'B', 'R', 'G'] as const;
export type ManaColor = (typeof MANA_COLORS)[number];

/** A card needs at least this many colours to count as multicolour. */
const MULTICOLOR_MIN_COLORS = 2;

export interface ColorFilter {
  colors: ReadonlySet<ManaColor>;
  colorless: boolean;
  multicolor: boolean;
}

export const NO_COLOR_FILTER: ColorFilter = { colors: new Set(), colorless: false, multicolor: false };

/**
 * Whether a card's colour identity passes the colour toggles (owner decisions, 2026-09-21):
 *
 * - Nothing toggled: every card.
 * - Multicolor off: the card's colours must all be among the toggled ones. Red + White shows mono-red, mono-white and
 *   red-white cards, not red-black. Colorless adds the cards with no colours.
 * - Multicolor on: only multicolour cards, and each must include every toggled colour. Multicolor + Red + White +
 *   Black shows cards with at least those three; red-white alone is out. Multicolor with no colours toggled shows every
 *   multicolour card. Colorless still adds the colourless cards.
 */
export function matchesColors(identity: ColorIdentity, filter: ColorFilter): boolean {
  const { colors, colorless, multicolor } = filter;
  if (colors.size === 0 && !colorless && !multicolor) return true;
  if (identity === '') return colorless;
  const own = [...identity] as ManaColor[];
  if (multicolor) return own.length >= MULTICOLOR_MIN_COLORS && [...colors].every((c) => own.includes(c));
  return colors.size > 0 && own.every((c) => colors.has(c));
}

/**
 * Whether a card's mana value passes the mana value pips: nothing picked shows every card, picks widen (any one).
 * `top` is the last pip, which takes that mana value and above; fractional values (Little Girl) round down.
 */
export function matchesManaValue(manaValue: number, picked: ReadonlySet<number>, top: number): boolean {
  if (picked.size === 0) return true;
  return picked.has(Math.min(top, Math.max(0, Math.floor(manaValue))));
}

/** What the search box reads of a card. */
export interface SearchableCard {
  name: string;
  typeLine: string;
  keywords?: readonly string[];
  /** The card's own functional tag labels. */
  tags?: readonly string[];
  oracleText?: string;
}

/** Apostrophes join a word ("Cultivator's" reads as one); every other run of non-letters, digits aside, splits words. */
const APOSTROPHES = /['’]/g;
const WORD = /[\p{L}\p{N}]+/gu;

const words = (text: string): string[] => text.toLowerCase().replace(APOSTROPHES, '').match(WORD) ?? [];

/**
 * A card's searchable words in one string, each after a space, built once per card: a search then only asks whether
 * " " + word occurs in it, which is a word-start match ("elf" finds "Elf Warrior", not "mill-self").
 */
export function cardSearchText(card: SearchableCard): string {
  const parts = [card.name, card.typeLine, ...(card.keywords ?? []), ...(card.tags ?? []), card.oracleText ?? ''];
  return ` ${parts.flatMap(words).join(' ')}`;
}

/**
 * Whether a card matches the search box: every word must start a word somewhere in the card (name, type line,
 * keywords, its own tags or its rules text), so "draw instant" finds instants that draw and "vehicle" finds Vehicles.
 * Case-insensitive; an empty query matches everything. `text` comes from cardSearchText.
 */
export function matchesSearchText(text: string, query: string): boolean {
  return words(query).every((word) => text.includes(` ${word}`));
}

/** Scryfall set types that count as major releases; everything else (promos, Secret Lair, tokens) is "Other". */
export const MAJOR_SET_TYPES: ReadonlySet<string> = new Set(['expansion', 'core', 'masters', 'draft_innovation', 'commander']);

/** The set filter: every card, one major set, or anything printed only outside the major sets. */
export type SetFilter = { kind: 'all' } | { kind: 'set'; code: string } | { kind: 'other' };

/**
 * Whether a card passes the set filter, from the sets of the printings owned. A card owned in several printings
 * matches each of their sets. A card matched by name alone has no printing and so matches only "all sets".
 */
export function matchesSet(setCodes: readonly string[], filter: SetFilter, majorCodes: ReadonlySet<string>): boolean {
  if (filter.kind === 'all') return true;
  if (filter.kind === 'set') return setCodes.includes(filter.code);
  return setCodes.some((code) => !majorCodes.has(code));
}

/** Major sets from those given, newest first, for the set filter's list. */
export function majorSetsNewestFirst(sets: readonly CardSet[]): CardSet[] {
  return sets
    .filter((s) => MAJOR_SET_TYPES.has(s.setType))
    .toSorted((a, b) => (b.releasedAt ?? '').localeCompare(a.releasedAt ?? '') || a.name.localeCompare(b.name));
}
export * from './edit';
export * from './shortfall';
export * from './availability';
export * from './coverage';
export * from './printings';
export * from './tokens';
export * from './new-cards';
export * from './game-night';
