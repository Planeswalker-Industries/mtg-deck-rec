import type { CardId } from '../../contract';
import { isFrontLand } from '../../scoring/add';

/**
 * Companion deckbuilding conditions (Ikoria's ten; eight can be one in Commander). In Commander the commander is part of
 * the starting deck, so it is checked like any card; the companion itself is outside the deck and isn't.
 */

/** Scryfall's keyword on every companion. */
export const COMPANION_KEYWORD = 'Companion';

/** Lurrus: each permanent card has mana value 2 or less. */
const LURRUS_MAX_MANA_VALUE = 2;
/** Keruga: each nonland card has mana value 3 or greater. */
const KERUGA_MIN_MANA_VALUE = 3;

/** Kaheera's creature types. */
const KAHEERA_TYPES: ReadonlySet<string> = new Set(['Cat', 'Elemental', 'Nightmare', 'Dinosaur', 'Beast']);

/** Card types a permanent card has (CR 110.4). */
const PERMANENT_TYPES: ReadonlySet<string> = new Set(['Artifact', 'Battle', 'Creature', 'Enchantment', 'Land', 'Planeswalker']);

/** Every card type, in the order a tie for Umori's shared type is broken. Tribal is read as Kindred. */
const CARD_TYPES = ['Creature', 'Artifact', 'Enchantment', 'Instant', 'Sorcery', 'Planeswalker', 'Battle', 'Kindred', 'Land'] as const;
export type CompanionCardType = (typeof CARD_TYPES)[number];

/** Basic land types: a land with one has that type's mana ability, though its rules text only shows it as reminder text. */
const BASIC_LAND_TYPES: ReadonlySet<string> = new Set(['Plains', 'Island', 'Swamp', 'Mountain', 'Forest']);

/**
 * Keywords that are activated abilities written without a colon (Zirda). Typed cycling (Swampcycling, Landcycling) is
 * matched by its "cycling" ending instead.
 */
const ACTIVATED_KEYWORDS: ReadonlySet<string> = new Set([
  'equip',
  'cycling',
  'crew',
  'reconfigure',
  'ninjutsu',
  'commander ninjutsu',
  'unearth',
  'level up',
  'outlast',
  'scavenge',
  'fortify',
  'embalm',
  'eternalize',
  'transmute',
  'transfigure',
  'encore',
  'reinforce',
  'craft',
  'station',
  'saddle',
  'aura swap',
]);

/** The card facts the conditions read. */
export interface CompanionCardFacts {
  id: CardId;
  /** Whole type line; a double-faced or split card's faces joined by " // ". The front is judged. */
  typeLine: string;
  manaValue: number;
  /** Printed cost in Scryfall's notation: a split card's halves joined by " // ", a double-faced card's front. */
  manaCost: string;
  /** The front face's rules text. Read only by rules with `needsRulesText`; absent reads as none. */
  oracleText?: string;
  keywords: readonly string[];
}

export type CompanionId = 'gyruda' | 'obosh' | 'keruga' | 'lurrus' | 'jegantha' | 'kaheera' | 'umori' | 'zirda' | 'lutri' | 'yorion';

export interface CompanionRule {
  id: CompanionId;
  /** The card's name. */
  name: string;
  /** How messages name it. */
  short: string;
  /** The condition in a few words, for issue messages. */
  condition: string;
  /**
   * False for Yorion (it asks for 20 cards over the minimum, and a Commander deck is always exactly 100) and Lutri (on
   * the Commander banned list as a companion only, which Scryfall's legality can't show).
   */
  qualifies: boolean;
  /** The rule reads `oracleText` (Zirda's activated abilities, Kaheera's "is every creature type"). */
  needsRulesText: boolean;
}

const RULES: readonly CompanionRule[] = [
  {
    id: 'gyruda',
    name: 'Gyruda, Doom of Depths',
    short: 'Gyruda',
    condition: 'every card has an even mana value',
    qualifies: true,
    needsRulesText: false,
  },
  {
    id: 'obosh',
    name: 'Obosh, the Preypiercer',
    short: 'Obosh',
    condition: 'every nonland card has an odd mana value',
    qualifies: true,
    needsRulesText: false,
  },
  {
    id: 'keruga',
    name: 'Keruga, the Macrosage',
    short: 'Keruga',
    condition: `every nonland card has mana value ${KERUGA_MIN_MANA_VALUE} or more`,
    qualifies: true,
    needsRulesText: false,
  },
  {
    id: 'lurrus',
    name: 'Lurrus of the Dream-Den',
    short: 'Lurrus',
    condition: `every permanent has mana value ${LURRUS_MAX_MANA_VALUE} or less`,
    qualifies: true,
    needsRulesText: false,
  },
  {
    id: 'jegantha',
    name: 'Jegantha, the Wellspring',
    short: 'Jegantha',
    condition: 'no mana cost repeats a symbol',
    qualifies: true,
    needsRulesText: false,
  },
  {
    id: 'kaheera',
    name: 'Kaheera, the Orphanguard',
    short: 'Kaheera',
    condition: 'every creature is a Cat, Elemental, Nightmare, Dinosaur or Beast',
    qualifies: true,
    needsRulesText: true,
  },
  {
    id: 'umori',
    name: 'Umori, the Collector',
    short: 'Umori',
    condition: 'every nonland card shares a card type',
    qualifies: true,
    needsRulesText: false,
  },
  {
    id: 'zirda',
    name: 'Zirda, the Dawnwaker',
    short: 'Zirda',
    condition: 'every permanent has an activated ability',
    qualifies: true,
    needsRulesText: true,
  },
  {
    id: 'lutri',
    name: 'Lutri, the Spellchaser',
    short: 'Lutri',
    condition: "it's banned as a companion",
    qualifies: false,
    needsRulesText: false,
  },
  {
    id: 'yorion',
    name: 'Yorion, Sky Nomad',
    short: 'Yorion',
    condition: 'a deck 20 cards over the minimum, which Commander never allows',
    qualifies: false,
    needsRulesText: false,
  },
];
const RULE_BY_NAME = new Map(RULES.map((r) => [r.name, r]));

const frontOf = (text: string) => text.split(' // ')[0] ?? text;

/** Whether a card is a companion (Scryfall's Companion keyword). */
export function isCompanionCard(keywords: readonly string[]): boolean {
  return keywords.includes(COMPANION_KEYWORD);
}

/** The rule for a companion, by its name or its front face's; null for any other card. */
export function companionRule(name: string): CompanionRule | null {
  return RULE_BY_NAME.get(frontOf(name)) ?? null;
}

/** The front face's card types and subtypes. */
function frontTypes(typeLine: string): { types: Set<CompanionCardType>; subtypes: string[] } {
  const [left = '', right = ''] = frontOf(typeLine).split(' — ');
  const words = left.split(/\s+/).map((w) => (w === 'Tribal' ? 'Kindred' : w));
  const types = new Set(CARD_TYPES.filter((t) => words.includes(t)));
  return { types, subtypes: right.split(/\s+/).filter(Boolean) };
}

const isPermanent = (card: CompanionCardFacts) => [...frontTypes(card.typeLine).types].some((t) => PERMANENT_TYPES.has(t));

/** A mana cost repeats a symbol: {R}{R}, {R/G}{R/G}, {X}{X}. Each half of a split card is read on its own. */
function repeatsSymbol(manaCost: string): boolean {
  return manaCost.split(' // ').some((half) => {
    const symbols = half.match(/\{[^}]+\}/g) ?? [];
    return new Set(symbols).size < symbols.length;
  });
}

/**
 * The keywords the front face has. Scryfall lists every face's keywords together, so a double-faced card's keyword counts
 * only when the front face's rules text names it; without rules text all are kept.
 */
function frontKeywords(card: CompanionCardFacts): string[] {
  const text = card.oracleText?.toLowerCase();
  if (text === undefined || !card.typeLine.includes(' // ')) return card.keywords.map((k) => k.toLowerCase());
  return card.keywords.map((k) => k.toLowerCase()).filter((k) => text.includes(k));
}

/** Changeling, or a card whose own text makes it every creature type (Mistform Ultimus). */
const isEveryCreatureType = (card: CompanionCardFacts) =>
  frontKeywords(card).includes('changeling') || /\bis every creature type\b/i.test(card.oracleText ?? '');

/**
 * Whether a card has an activated ability: a cost-colon line of its own (granted abilities in quotes and reminder text
 * don't count; loyalty abilities do), a keyword that is one, or a basic land type's mana ability.
 */
function hasActivatedAbility(card: CompanionCardFacts): boolean {
  if (frontTypes(card.typeLine).subtypes.some((s) => BASIC_LAND_TYPES.has(s))) return true;
  if (frontKeywords(card).some((k) => ACTIVATED_KEYWORDS.has(k) || k.endsWith('cycling'))) return true;
  const own = (card.oracleText ?? '').replace(/"[^"]*"/g, '').replace(/\([^)]*\)/g, '');
  return own.split('\n').some((line) => /^[^.:]*:\s/.test(line.trim()));
}

/** The deck the condition is checked against: the commanders and the 99, each card once. */
export interface CompanionDeck {
  commanders: readonly CompanionCardFacts[];
  cards: readonly CompanionCardFacts[];
}

/**
 * Umori's type: the card type most nonland cards have, among those every nonland commander has (a commander without it
 * would break the condition). When the commanders share none, among every type. Null with no nonland cards.
 */
export function umoriSharedType(deck: CompanionDeck): CompanionCardType | null {
  const nonland = [...deck.commanders, ...deck.cards].filter((c) => !isFrontLand(c.typeLine));
  if (nonland.length === 0) return null;
  const commanderTypes = deck.commanders.filter((c) => !isFrontLand(c.typeLine)).map((c) => frontTypes(c.typeLine).types);
  const shared = CARD_TYPES.filter((t) => t !== 'Land' && commanderTypes.every((types) => types.has(t)));
  const candidates = shared.length > 0 ? shared : CARD_TYPES.filter((t) => t !== 'Land');
  const count = (t: CompanionCardType) => nonland.filter((c) => frontTypes(c.typeLine).types.has(t)).length;
  return candidates.reduce((best, t) => (count(t) > count(best) ? t : best));
}

/**
 * The companion's condition as a test: true when a card breaks it. Umori's type is read from the deck once, so the test
 * also judges cards not yet in it (recommendation candidates).
 */
export function companionTest(rule: CompanionRule, deck: CompanionDeck): (card: CompanionCardFacts) => boolean {
  switch (rule.id) {
    case 'gyruda':
      return (c) => c.manaValue % 2 !== 0;
    case 'obosh':
      return (c) => !isFrontLand(c.typeLine) && c.manaValue % 2 === 0;
    case 'keruga':
      return (c) => !isFrontLand(c.typeLine) && c.manaValue < KERUGA_MIN_MANA_VALUE;
    case 'lurrus':
      return (c) => isPermanent(c) && c.manaValue > LURRUS_MAX_MANA_VALUE;
    case 'jegantha':
      return (c) => repeatsSymbol(c.manaCost);
    case 'kaheera':
      return (c) => {
        const { types, subtypes } = frontTypes(c.typeLine);
        return types.has('Creature') && !isEveryCreatureType(c) && !subtypes.some((s) => KAHEERA_TYPES.has(s));
      };
    case 'umori': {
      const shared = umoriSharedType(deck);
      return (c) => shared !== null && !isFrontLand(c.typeLine) && !frontTypes(c.typeLine).types.has(shared);
    }
    case 'zirda':
      return (c) => isPermanent(c) && !hasActivatedAbility(c);
    case 'lutri':
    case 'yorion':
      return () => false;
  }
}

/** The commanders and cards that break the condition, commanders first, each once. */
export function companionBreaks(rule: CompanionRule, deck: CompanionDeck): CardId[] {
  const breaks = companionTest(rule, deck);
  return [...new Set([...deck.commanders, ...deck.cards].filter(breaks).map((c) => c.id))];
}
