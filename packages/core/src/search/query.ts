/**
 * Card search codes (`t:dragon id:gruul mv<=5`), from text to the tree `search_cards_query` reads.
 *
 * A text is a code search only when it holds a known code with its operator attached. Anything else is a card name and
 * is searched as it always was, typos included, so `Summon: Anima` and `Circle of Protection: Red` stay names.
 *
 * Pure, never throws, and bounded in length, terms and depth. What it can't use is listed with a plain reason rather
 * than dropped in silence.
 */

import type { CardPageSort } from '../contract/cards';
import type { PricedStore } from '../contract/shop';
import { normalizeName } from '../parse/normalize';

/** Longest code search read; the rest is listed as ignored. Longer than a name box, since codes add up quickly. */
export const MAX_CODE_SEARCH_CHARS = 200;
/** Terms read in one search. The database function refuses a tree far past this. */
export const MAX_SEARCH_TERMS = 20;
/** Brackets inside brackets: deeper than anybody types, shallow enough to walk. */
export const MAX_SEARCH_DEPTH = 5;
/** Symbols in one mana cost term; no printed cost has this many. */
const MAX_MANA_SYMBOLS = 30;
/** Generic mana past this is a typo, and the database refuses it. */
const MAX_GENERIC_MANA = 1000;
/** A set code is three to five characters today; the room is for Scryfall adding longer ones. */
const SET_CODE = /^[a-z0-9]{2,6}$/;
/** Tagger slugs are lower-case words joined by dashes. */
const TAG_SLUG = /^[a-z0-9-]+$/;
/** A plain number, small enough to mean something: up to four digits and two decimals. */
const NUMBER = /^-?(\d{1,4}(\.\d{1,2})?|\.\d{1,2})$/;
/** How much of a long leftover is shown back in the ignored list. */
const IGNORED_PREVIEW_CHARS = 30;

export type Comparison = '=' | '!=' | '<' | '<=' | '>' | '>=';
export type NumberStat = 'power' | 'toughness' | 'loyalty';

/** The words `is:` and `not:` know. */
export const IS_WORDS = [
  'commander',
  'gamechanger',
  'partner',
  'background',
  'companion',
  'reserved',
  'dfc',
  'mdfc',
  'permanent',
  'spell',
  'historic',
  'vanilla',
  'frenchvanilla',
  'modal',
  'hybrid',
  'phyrexian',
  'party',
  'outlaw',
  'bear',
] as const;
export type IsWord = (typeof IS_WORDS)[number];

/**
 * The names deck builders give land cycles, each with the Tagger tags that hold exactly those cards (by id, as tags are
 * always keyed). A tag of that name alone often holds more: every land that fetches, or every land that gains life.
 */
export const LAND_NICKNAMES = {
  fetchland: { words: 'a fetch land', tags: ['7ee96234-63a9-47f8-940f-7e8c45ca1dd5'] },
  shockland: { words: 'a shock land', tags: ['55d05953-f418-47d4-8ea0-b2d26328449e'] },
  dual: { words: 'an original dual land', tags: ['340771f1-b0f6-4db8-99d3-3b65797baf88'] },
  checkland: { words: 'a check land', tags: ['092b7ada-e36d-48d7-ac9d-3c970ded11ae'] },
  fastland: { words: 'a fast land', tags: ['9414b763-e2dc-49fa-8aa2-a7cbb1dc5363'] },
  painland: { words: 'a pain land', tags: ['f658c311-203f-4c92-a500-ce5c10ca3ec3'] },
  filterland: { words: 'a filter land', tags: ['70f26273-d251-4cdb-b15f-3b7c69c3fb04', 'bab5b996-c5a5-46d0-b81e-a63581d01824'] },
  bounceland: { words: 'a bounce land', tags: ['7a468894-584e-4ac4-9065-f5340efbea37'] },
  karoo: { words: 'a bounce land', tags: ['7a468894-584e-4ac4-9065-f5340efbea37'] },
  gainland: { words: 'a gain land', tags: ['b2d58b9d-c21b-4b47-aa9f-53a77e3d82a6', '46506ea7-aa71-4461-9a45-f1d245396fbc'] },
  scryland: { words: 'a scry land', tags: ['bfd65956-615f-4ce0-b38f-59cbcb6efb18'] },
  surveilland: {
    words: 'a surveil land',
    tags: ['5e7352cf-37af-49a5-bf31-cf8eb29db12a', '76c4f74a-330d-48d7-87eb-91eea69a2f00', 'da692602-a01a-400c-8365-47b1600dc0da'],
  },
  triome: { words: 'a triome', tags: ['ce5f53d6-26b9-42d2-94ac-318e4b508d35', 'ca6fc591-dbed-4bd5-9226-085b44d96849'] },
  creatureland: { words: 'a creature land', tags: ['b519fddd-6819-486e-83c2-280c45a59263'] },
  manland: { words: 'a creature land', tags: ['b519fddd-6819-486e-83c2-280c45a59263'] },
  slowland: { words: 'a slow land', tags: ['9bc730a6-a6ee-4c0d-a90e-dc81b27db385'] },
  bondland: { words: 'a bond land', tags: ['06b5faea-1043-477d-9c36-f331ee386c24'] },
  pathway: { words: 'a pathway', tags: ['19828ae2-f6c3-445b-acb5-3b6de5816eba'] },
  canopyland: { words: 'a canopy land', tags: ['95f4a6d5-880d-4a9d-a6a4-40208e042389'] },
} as const satisfies Record<string, { words: string; tags: readonly string[] }>;
export type LandNickname = keyof typeof LAND_NICKNAMES;

/** printings.rarity, lowest first: a card's rarity is its number here, from 1. */
export const RARITIES = ['common', 'uncommon', 'rare', 'special', 'mythic', 'bonus'] as const;

export type ManaComparison = '=' | '<' | '<=' | '>' | '>=';

export type SearchTerm =
  | { f: 'name'; v: string; exact?: true }
  | { f: 'type' | 'oracle' | 'fulltext' | 'keyword' | 'otag' | 'set' | 'in_set'; v: string }
  /** `v` is a colour mask, W=1 U=2 B=4 R=8 G=16. */
  | { f: 'color' | 'identity'; cmp: Comparison; v: number }
  | { f: 'color_count' | 'identity_count'; cmp: Comparison; v: number }
  | { f: 'mv' | 'usd'; cmp: Comparison; v: number }
  | { f: NumberStat; cmp: Comparison; v: number }
  | { f: NumberStat; cmp: Comparison; other: NumberStat }
  /** Power and toughness added together. */
  | { f: 'pt'; cmp: Comparison; v: number }
  | { f: 'mv_parity'; v: 'even' | 'odd' }
  /** `v` holds one symbol per copy, braces and all; `generic` the numbered mana. */
  | { f: 'mana'; cmp: ManaComparison; v: string[]; generic: number }
  /** `v` is printings.rarity (`RARITIES`, from 1). `rarity` judges one printing; `in_rarity` any the card has had. */
  | { f: 'rarity'; cmp: Comparison; v: number }
  | { f: 'in_rarity'; v: number }
  /** A land nickname: cards under any of these tags. */
  | { f: 'tags'; v: string[]; nickname: LandNickname }
  | { f: 'is'; v: IsWord }
  | { f: 'produces'; v: string[] }
  | { f: 'legal'; v: 'legal' | 'banned' };

export type SearchNode = { op: 'and' | 'or'; of: SearchNode[] } | { op: 'not'; of: SearchNode } | SearchTerm;

/** A part of the search that wasn't used, as typed, with why. */
export interface IgnoredTerm {
  text: string;
  reason: string;
}

export type ParsedSearch =
  | { kind: 'name'; name: string }
  | {
      kind: 'query';
      /** Null when nothing could be used: that finds no cards, never every card. */
      tree: SearchNode | null;
      ignored: IgnoredTerm[];
      /** What was searched, in words; empty when the tree is null. */
      sentence: string;
    };

export interface ParseSearchOptions {
  /** The player is still typing: a last code with no value yet (`t:`) or half of one (`is:comm`) is no complaint. */
  typing?: boolean;
  /** The search covers every card (a collection), so the sentence doesn't say Commander-legal. */
  allCards?: boolean;
}

// --- Codes --------------------------------------------------------------------------------------------------------

type Key =
  | 'name'
  | 'type'
  | 'oracle'
  | 'fulltext'
  | 'identity'
  | 'color'
  | 'mv'
  | 'mana'
  | NumberStat
  | 'pt'
  | 'in'
  | 'keyword'
  | 'rarity'
  | 'set'
  | 'is'
  | 'not'
  | 'produces'
  | 'format'
  | 'banned'
  | 'usd'
  | 'otag';

const KEYS = new Map<string, Key>(
  (
    [
      ['name', ['name']],
      ['type', ['t', 'type']],
      ['oracle', ['o', 'oracle']],
      ['fulltext', ['fo', 'fulloracle']],
      ['identity', ['id', 'identity', 'ci']],
      ['color', ['c', 'color', 'colour', 'colors']],
      ['mv', ['mv', 'cmc', 'manavalue']],
      ['mana', ['m', 'mana']],
      ['power', ['pow', 'power']],
      ['toughness', ['tou', 'toughness']],
      ['loyalty', ['loy', 'loyalty']],
      ['pt', ['pt', 'powtou']],
      ['in', ['in']],
      ['keyword', ['kw', 'keyword']],
      ['rarity', ['r', 'rarity']],
      ['set', ['s', 'set', 'e', 'edition']],
      ['is', ['is']],
      ['not', ['not']],
      ['produces', ['produces']],
      ['format', ['f', 'format', 'legal']],
      ['banned', ['banned']],
      ['usd', ['usd']],
      ['otag', ['otag', 'function', 'oracletag']],
    ] as const
  ).flatMap(([key, aliases]) => aliases.map((alias): [string, Key] => [alias, key])),
);

const NO_ART_TAGS = 'SpellChasm can’t search by what the art shows.';
const SORT_MENU = 'Use the Sort menu.';
const NO_PRINTING_DETAIL = 'SpellChasm can’t search by that printing detail.';
const ONE_PER_CARD = 'Each card is listed once.';
const US_DOLLARS = 'Prices are searched in US dollars: use usd.';
const NO_RELEASE_DATE = 'SpellChasm can’t search by release date.';

/** Codes Scryfall has that we don't: they still make a text a code search, so they are answered, not read as a name. */
const UNSUPPORTED = new Map<string, string>([
  ['a', 'SpellChasm can’t search by artist.'],
  ['artist', 'SpellChasm can’t search by artist.'],
  ['art', NO_ART_TAGS],
  ['atag', NO_ART_TAGS],
  ['arttag', NO_ART_TAGS],
  ['ft', 'SpellChasm can’t search flavor text.'],
  ['flavor', 'SpellChasm can’t search flavor text.'],
  ['wm', NO_PRINTING_DETAIL],
  ['watermark', NO_PRINTING_DETAIL],
  ['frame', NO_PRINTING_DETAIL],
  ['border', NO_PRINTING_DETAIL],
  ['stamp', NO_PRINTING_DETAIL],
  ['cn', NO_PRINTING_DETAIL],
  ['number', NO_PRINTING_DETAIL],
  ['st', 'SpellChasm can’t search by kind of set.'],
  ['cube', 'SpellChasm has no cube lists.'],
  ['lang', 'Only English cards are listed.'],
  ['language', 'Only English cards are listed.'],
  ['game', 'Only paper cards are listed.'],
  ['year', NO_RELEASE_DATE],
  ['date', NO_RELEASE_DATE],
  ['new', NO_RELEASE_DATE],
  ['devotion', 'SpellChasm can’t search by devotion.'],
  ['eur', US_DOLLARS],
  ['tix', US_DOLLARS],
  ['order', SORT_MENU],
  ['sort', SORT_MENU],
  ['direction', SORT_MENU],
  ['dir', SORT_MENU],
  ['unique', ONE_PER_CARD],
  ['prefer', ONE_PER_CARD],
  ['include', 'SpellChasm has nothing extra to include.'],
  ['has', 'SpellChasm can’t search that.'],
  ['block', 'SpellChasm can’t search by block: use s:.'],
  ['b', 'SpellChasm can’t search by block: use s:.'],
  ['def', 'SpellChasm can’t search by defense.'],
  ['defense', 'SpellChasm can’t search by defense.'],
  ['indicator', 'SpellChasm can’t search by color indicator.'],
  ['layout', 'Use is:dfc or is:mdfc.'],
]);

// --- Colours ------------------------------------------------------------------------------------------------------

const COLOR_BITS: Record<string, number> = { w: 1, u: 2, b: 4, r: 8, g: 16 };
const COLOR_WORDS = ['white', 'blue', 'black', 'red', 'green'] as const;

const NICKNAMES = new Map<string, string>(
  Object.entries({
    white: 'w',
    blue: 'u',
    black: 'b',
    red: 'r',
    green: 'g',
    azorius: 'wu',
    dimir: 'ub',
    rakdos: 'br',
    gruul: 'rg',
    selesnya: 'gw',
    orzhov: 'wb',
    izzet: 'ur',
    golgari: 'bg',
    boros: 'rw',
    simic: 'gu',
    bant: 'gwu',
    esper: 'wub',
    grixis: 'ubr',
    jund: 'brg',
    naya: 'rgw',
    abzan: 'wbg',
    jeskai: 'urw',
    sultai: 'bgu',
    mardu: 'rwb',
    temur: 'gur',
    chaos: 'ubrg',
    glint: 'ubrg',
    aggression: 'brgw',
    dune: 'brgw',
    altruism: 'rgwu',
    ink: 'rgwu',
    growth: 'gwub',
    witch: 'gwub',
    artifice: 'wubr',
    yore: 'wubr',
    lorehold: 'rw',
    prismari: 'ur',
    quandrix: 'gu',
    silverquill: 'wb',
    witherbloom: 'bg',
    brokers: 'gwu',
    obscura: 'wub',
    maestros: 'ubr',
    riveteers: 'brg',
    cabaretti: 'rgw',
    five: 'wubrg',
    rainbow: 'wubrg',
  }),
);

type ColorValue = { mask: number } | { count: number } | 'multicolor';

function parseColors(value: string): ColorValue | null {
  const word = value.toLowerCase();
  if (word === 'c' || word === 'colorless') return { mask: 0 };
  if (word === 'm' || word === 'multi' || word === 'multicolor') return 'multicolor';
  if (/^[0-5]$/.test(word)) return { count: Number(word) };
  const letters = NICKNAMES.get(word) ?? word;
  if (!/^[wubrg]+$/.test(letters)) return null;
  return { mask: [...letters].reduce((mask, letter) => mask | (COLOR_BITS[letter] ?? 0), 0) };
}

// --- Reading the text ---------------------------------------------------------------------------------------------

type Token =
  | { kind: 'open' | 'close' | 'not'; end: number }
  | {
      kind: 'word';
      /** As typed, for the ignored list. */
      raw: string;
      /** The code's name, lower case, when the word has one. */
      key: string | null;
      op: string;
      value: string;
      quoted: boolean;
      exact: boolean;
      /** A /pattern/, which we don't run. */
      pattern: boolean;
      end: number;
    };

type Word = Extract<Token, { kind: 'word' }>;

const CODE_AT_START = /^([a-z]+)(:|!=|<=|>=|=|<|>)/i;
/** Codes whose value may be a /pattern/ on Scryfall. A slash inside {w/u} is a mana symbol, not one of these. */
const PATTERN_KEYS = new Set(['o', 'oracle', 'fo', 'fulloracle', 't', 'type', 'name', 'ft']);

/** The index past a quoted stretch starting at `from` (the closing quote included, or the end of the text). */
function quotedEnd(text: string, from: number): { value: string; end: number } {
  const close = text.indexOf('"', from + 1);
  return close === -1 ? { value: text.slice(from + 1), end: text.length } : { value: text.slice(from + 1, close), end: close + 1 };
}

/** The index where a bare stretch starting at `from` stops: at a space or a bracket. */
function bareEnd(text: string, from: number): number {
  let i = from;
  while (i < text.length && !/[\s()]/.test(text[i] as string)) i++;
  return i;
}

function readWord(text: string, start: number): Word {
  let i = start;
  const exact = text[i] === '!';
  if (exact) i++;
  const word = (fields: Pick<Word, 'key' | 'op' | 'value' | 'quoted' | 'pattern' | 'end'>): Word => ({
    kind: 'word',
    exact,
    raw: text.slice(start, fields.end),
    ...fields,
  });

  if (text[i] === '"') {
    const { value, end } = quotedEnd(text, i);
    return word({ key: null, op: '', value, quoted: true, pattern: false, end });
  }
  const code = exact ? null : CODE_AT_START.exec(text.slice(i));
  if (!code) {
    const end = Math.max(bareEnd(text, i), start + 1);
    return word({ key: null, op: '', value: text.slice(i, end), quoted: false, pattern: false, end });
  }
  const key = (code[1] as string).toLowerCase();
  const op = code[2] as string;
  i += code[0].length;
  if (text[i] === '"') {
    const { value, end } = quotedEnd(text, i);
    return word({ key, op, value, quoted: true, pattern: false, end });
  }
  if (text[i] === '/' && PATTERN_KEYS.has(key)) {
    let j = i + 1;
    while (j < text.length && !(text[j] === '/' && text[j - 1] !== '\\')) j++;
    const end = Math.min(j + 1, text.length);
    return word({ key, op, value: text.slice(i, end), quoted: false, pattern: true, end });
  }
  const end = bareEnd(text, i);
  return word({ key, op, value: text.slice(i, end), quoted: false, pattern: false, end });
}

function tokenize(text: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  while (i < text.length) {
    const char = text[i] as string;
    if (/\s/.test(char)) i++;
    else if (char === '(' || char === ')') tokens.push({ kind: char === '(' ? 'open' : 'close', end: ++i });
    else if (char === '-') {
      // A lone dash is punctuation; one against the next thing excludes it.
      i++;
      if (i < text.length && !/\s/.test(text[i] as string)) tokens.push({ kind: 'not', end: i });
    } else {
      const word = readWord(text, i);
      tokens.push(word);
      i = word.end;
    }
  }
  return tokens;
}

/** A code with its operator, or `!` before a name (no card's name starts with one). */
const isCode = (token: Token): boolean =>
  token.kind === 'word' &&
  ((token.key !== null && (KEYS.has(token.key) || UNSUPPORTED.has(token.key))) || (token.exact && token.value !== ''));

const isJoiner = (token: Token | undefined, joiner: 'and' | 'or'): boolean =>
  token?.kind === 'word' && token.key === null && !token.quoted && !token.exact && token.value.toLowerCase() === joiner;

// --- One term -----------------------------------------------------------------------------------------------------

/** Lower case, with the quotes, apostrophes and minus signs a keyboard types. */
const fold = (value: string): string => capped(value.toLowerCase().replace(/[‘’ʼ]/g, "'").replace(/−/g, '-').replace(/\s+/g, ' ').trim());

/** Folding a character can lengthen it, and the database refuses a longer value than a search can be. */
const capped = (value: string): string => value.slice(0, MAX_CODE_SEARCH_CHARS);

type Read = { node: SearchNode } | { reason: string } | null;

const toComparison = (op: string, plain: Comparison): Comparison => (op === ':' ? plain : (op as Comparison));
const isWordOp = (op: string): boolean => op === ':' || op === '=';

function readColor(key: 'color' | 'identity', op: string, value: string): Read {
  const colors = parseColors(value);
  if (colors === null) return { reason: 'Name colors by letter (wubrg), by name, or as a pair like gruul.' };
  const countKey = key === 'color' ? 'color_count' : 'identity_count';
  if (colors === 'multicolor') {
    if (op === '!=') return { node: { f: countKey, cmp: '<', v: 2 } };
    return isWordOp(op) ? { node: { f: countKey, cmp: '>=', v: 2 } } : { reason: 'Use : with multicolor.' };
  }
  if ('count' in colors) return { node: { f: countKey, cmp: toComparison(op, '='), v: colors.count } };
  // "c:wu" means at least white and blue; "id:wu" means nothing outside them. Colorless is exactly colorless.
  const plain: Comparison = colors.mask === 0 ? '=' : key === 'color' ? '>=' : '<=';
  return { node: { f: key, cmp: toComparison(op, plain), v: colors.mask } };
}

const MANA_COMPARISONS: Record<string, ManaComparison> = { ':': '>=', '>=': '>=', '>': '>', '<=': '<=', '<': '<', '=': '=' };

function readMana(op: string, value: string): Read {
  const cmp = MANA_COMPARISONS[op];
  if (!cmp) return { reason: 'Use :, =, <, <=, > or >= with a mana cost.' };
  const symbols: string[] = [];
  let generic = 0;
  const parts = value.toUpperCase().match(/\{[^{}]*\}|\d+|./g) ?? [];
  for (const part of parts) {
    const inside = part.startsWith('{') ? part.slice(1, -1) : part;
    if (/^\d+$/.test(inside)) generic += Number(inside);
    else if (/^([WUBRGCXYZS]|[WUBRG2C]\/[WUBRGP](\/P)?)$/.test(inside)) symbols.push(`{${inside}}`);
    else return { reason: 'Write a cost as symbols, like m:{g}{g} or m:2ww.' };
  }
  if (symbols.length > MAX_MANA_SYMBOLS || generic > MAX_GENERIC_MANA) return { reason: 'That cost is larger than any card’s.' };
  return { node: { f: 'mana', cmp, v: symbols, generic } };
}

function readRarity(op: string, value: string): Read {
  const word = value.toLowerCase();
  const index = RARITIES.findIndex((rarity) => rarity === word || rarity.charAt(0) === word);
  if (index === -1) return { reason: 'Rarities are common, uncommon, rare, mythic, special and bonus.' };
  return { node: { f: 'rarity', cmp: toComparison(op, '='), v: index + 1 } };
}

/** Where Scryfall also takes a game: we list paper cards alone. */
const GAMES = new Set(['paper', 'mtgo', 'arena']);

/** `in:` asks about every printing the card has had: a set, or a rarity. */
function readIn(value: string): Read {
  const word = value.toLowerCase();
  const rarity = RARITIES.findIndex((known) => known === word || known.charAt(0) === word);
  if (rarity !== -1) return { node: { f: 'in_rarity', v: rarity + 1 } };
  if (GAMES.has(word)) return { reason: 'Only paper cards are listed.' };
  return SET_CODE.test(word) ? { node: { f: 'in_set', v: word.toUpperCase() } } : { reason: 'Use in: with a set code or a rarity.' };
}

const STAT_WORDS = new Map<string, NumberStat>([
  ['pow', 'power'],
  ['power', 'power'],
  ['tou', 'toughness'],
  ['toughness', 'toughness'],
  ['loy', 'loyalty'],
  ['loyalty', 'loyalty'],
]);

function readNumber(key: 'mv' | 'usd' | 'pt' | NumberStat, op: string, value: string): Read {
  const cmp = toComparison(op, '=');
  const text = key === 'usd' ? value.replace(/^\$/, '') : value;
  const parity = text.toLowerCase();
  if (key === 'mv' && (parity === 'even' || parity === 'odd')) {
    if (cmp !== '=' && cmp !== '!=') return { reason: `Use : with ${parity}.` };
    const other = parity === 'even' ? 'odd' : 'even';
    return { node: { f: 'mv_parity', v: cmp === '=' ? parity : other } };
  }
  if (key !== 'mv' && key !== 'usd' && key !== 'pt') {
    const other = STAT_WORDS.get(text.toLowerCase());
    if (other) return { node: { f: key, cmp, other } };
  }
  if (!NUMBER.test(text)) return { reason: 'That needs a number.' };
  const v = Number(text);
  // Written twice so each branch keeps its own kind of term.
  if (key === 'pt') return { node: { f: 'pt', cmp, v } };
  return { node: key === 'mv' || key === 'usd' ? { f: key, cmp, v } : { f: key, cmp, v } };
}

const COMMANDER_FORMATS = new Set(['commander', 'edh']);

function readValue(key: Key, typed: string, op: string, value: string, exact: boolean): Read {
  switch (key) {
    case 'color':
    case 'identity':
      return readColor(key, op, value);
    case 'mv':
    case 'usd':
    case 'pt':
    case 'power':
    case 'toughness':
    case 'loyalty':
      return readNumber(key, op, value);
    case 'mana':
      return readMana(op, value);
    case 'rarity':
      return readRarity(op, value);
    default:
      break;
  }
  if (!isWordOp(op)) return { reason: `Use : with ${typed}.` };
  switch (key) {
    case 'name': {
      const name = capped(normalizeName(value));
      return name ? { node: exact ? { f: 'name', v: name, exact: true } : { f: 'name', v: name } } : null;
    }
    case 'type':
    case 'oracle':
    case 'fulltext':
    case 'keyword':
      return { node: { f: key, v: fold(value) } };
    case 'otag': {
      const slug = fold(value).replace(/ /g, '-');
      return TAG_SLUG.test(slug) ? { node: { f: 'otag', v: slug } } : { reason: 'A tag is words joined by dashes.' };
    }
    case 'set': {
      const code = value.toLowerCase();
      return SET_CODE.test(code) ? { node: { f: 'set', v: code.toUpperCase() } } : { reason: 'Use the set’s short code, like mh3.' };
    }
    case 'is':
    case 'not': {
      const word = value.toLowerCase().replace(/[_-]/g, '');
      const known = IS_WORDS.find((is) => is === word);
      const land = Object.hasOwn(LAND_NICKNAMES, word) ? (word as LandNickname) : null;
      const node: SearchNode | null = known
        ? { f: 'is', v: known }
        : land
          ? { f: 'tags', v: [...LAND_NICKNAMES[land].tags], nickname: land }
          : null;
      if (!node) return { reason: `SpellChasm can’t search ${key}:${value}.` };
      return { node: key === 'is' ? node : { op: 'not', of: node } };
    }
    case 'in':
      return readIn(value);
    case 'produces': {
      const colors =
        value.toLowerCase() === 'c' || value.toLowerCase() === 'colorless'
          ? 'c'
          : (NICKNAMES.get(value.toLowerCase()) ?? value.toLowerCase());
      if (!/^[wubrgc]+$/.test(colors)) return { reason: 'Name the mana by letter: w, u, b, r, g or c.' };
      return { node: { f: 'produces', v: [...new Set(colors.toUpperCase())] } };
    }
    case 'format':
    case 'banned':
      if (!COMMANDER_FORMATS.has(value.toLowerCase())) return { reason: 'SpellChasm is Commander only.' };
      return { node: { f: 'legal', v: key === 'banned' ? 'banned' : 'legal' } };
    default:
      return null;
  }
}

// --- A code still being typed -------------------------------------------------------------------------------------

/** A number or a cost with its end not typed yet: `$`, `1.`, `{w/`. */
const UNFINISHED_NUMBER = /^\$?-?\d{0,4}\.?$/;
const UNFINISHED_SYMBOL = /\{[^{}]*$/;

/** Whether a value `readValue` refused is the start of one it takes, so there is nothing to complain about yet. */
function couldBecome(key: Key, value: string): boolean {
  const word = value.toLowerCase();
  const starts = (words: Iterable<string>) => [...words].some((known) => known.startsWith(word));
  switch (key) {
    case 'is':
    case 'not':
      return starts([...IS_WORDS, ...Object.keys(LAND_NICKNAMES)]);
    case 'rarity':
      return starts(RARITIES);
    case 'color':
    case 'identity':
    case 'produces':
      return starts([...NICKNAMES.keys(), 'colorless', 'multicolor']);
    case 'format':
    case 'banned':
      return starts(COMMANDER_FORMATS);
    case 'set':
      return value.length < 2;
    case 'mana':
      return UNFINISHED_SYMBOL.test(value);
    case 'mv':
      return UNFINISHED_NUMBER.test(value) || starts(['even', 'odd']);
    case 'power':
    case 'toughness':
    case 'loyalty':
      return UNFINISHED_NUMBER.test(value) || starts(STAT_WORDS.keys());
    case 'usd':
    case 'pt':
      return UNFINISHED_NUMBER.test(value);
    default:
      return false;
  }
}

// --- The tree -----------------------------------------------------------------------------------------------------

function join(op: 'and' | 'or', nodes: (SearchNode | null)[]): SearchNode | null {
  const of = nodes.flatMap((node) => (node === null ? [] : 'op' in node && node.op === op ? node.of : [node]));
  if (of.length === 0) return null;
  return of.length === 1 ? (of[0] as SearchNode) : { op, of };
}

const negate = (node: SearchNode): SearchNode => ('op' in node && node.op === 'not' ? node.of : { op: 'not', of: node });

function buildTree(tokens: Token[], typing: boolean, ignored: IgnoredTerm[]): SearchNode | null {
  let position = 0;
  let terms = 0;
  const peek = () => tokens[position];

  function term(token: Word): SearchNode | null {
    const skip = (reason: string) => {
      ignored.push({ text: token.raw, reason });
      return null;
    };
    const count = (node: SearchNode) => {
      if (terms >= MAX_SEARCH_TERMS) return skip(`A search takes ${MAX_SEARCH_TERMS} terms at most.`);
      terms++;
      return node;
    };
    const nameTerm = (text: string) => {
      const name = capped(normalizeName(text));
      return name ? count(token.exact ? { f: 'name', v: name, exact: true } : { f: 'name', v: name }) : null;
    };

    if (token.key === null) return nameTerm(token.value);
    // The last word of a search still being typed: it may not be finished.
    const unfinished = typing && position === tokens.length;
    const key = KEYS.get(token.key);
    if (!key) {
      const unsupported = UNSUPPORTED.get(token.key);
      if (unsupported) return unfinished && token.value === '' ? null : skip(unsupported);
      // "Summon:" or "Protection:" in a name, beside a real code.
      if (token.value === '' && !token.quoted) return nameTerm(token.raw);
      return skip(`SpellChasm has no “${token.key}” code.`);
    }
    if (token.pattern) return skip('Patterns between slashes aren’t supported.');
    const value = token.value.trim();
    if (value === '') return unfinished ? null : skip(`Add a value after “${token.raw}”.`);
    const read = readValue(key, token.key, token.op, value, token.exact);
    if (read === null) return null;
    if (!('reason' in read)) return count(read.node);
    return unfinished && couldBecome(key, value) ? null : skip(read.reason);
  }

  /** Past a bracket too deep to read, to the one that closes it. */
  function skipGroup() {
    let open = 1;
    while (position < tokens.length && open > 0) {
      const kind = (tokens[position] as Token).kind;
      if (kind === 'open') open++;
      if (kind === 'close') open--;
      position++;
    }
  }

  function unary(depth: number): SearchNode | null {
    let excluded = false;
    while (peek()?.kind === 'not') {
      excluded = !excluded;
      position++;
    }
    const token = peek();
    if (!token || token.kind === 'close' || token.kind === 'not') return null;
    position++;
    let node: SearchNode | null;
    if (token.kind === 'word') node = term(token);
    else if (depth >= MAX_SEARCH_DEPTH) {
      ignored.push({ text: '( … )', reason: `Brackets can sit ${MAX_SEARCH_DEPTH} deep at most.` });
      skipGroup();
      node = null;
    } else {
      node = either(depth + 1);
      if (peek()?.kind === 'close') position++;
    }
    return node && excluded ? negate(node) : node;
  }

  function all(depth: number): SearchNode | null {
    const nodes: (SearchNode | null)[] = [];
    for (let token = peek(); token && token.kind !== 'close' && !isJoiner(token, 'or'); token = peek()) {
      if (isJoiner(token, 'and')) position++;
      else nodes.push(unary(depth));
    }
    return join('and', nodes);
  }

  function either(depth: number): SearchNode | null {
    const nodes = [all(depth)];
    while (isJoiner(peek(), 'or')) {
      position++;
      nodes.push(all(depth));
    }
    return join('or', nodes);
  }

  const nodes: (SearchNode | null)[] = [];
  while (position < tokens.length) {
    nodes.push(either(0));
    // A closing bracket nothing opened.
    if (position < tokens.length) position++;
  }
  return join('and', nodes);
}

// --- In words -----------------------------------------------------------------------------------------------------

/** "red", "red and green", "white, blue and black". */
function listed(words: readonly string[]): string {
  if (words.length < 2) return words.join('');
  return `${words.slice(0, -1).join(', ')} and ${words[words.length - 1]}`;
}

const colorNames = (mask: number): string => listed(COLOR_WORDS.filter((_, i) => (mask & (1 << i)) !== 0));

const amount = (cmp: Comparison, value: string): string =>
  ({ '=': value, '!=': `not ${value}`, '<': `under ${value}`, '<=': `${value} or less`, '>': `over ${value}`, '>=': `${value} or more` })[
    cmp
  ];

const AGAINST: Record<Comparison, string> = {
  '=': 'equal to',
  '!=': 'not equal to',
  '<': 'less than',
  '<=': 'at most',
  '>': 'more than',
  '>=': 'at least',
};

const IS_PHRASES: Record<IsWord, [string, string]> = {
  commander: ['can be your commander', 'can’t be your commander'],
  gamechanger: ['is a Game Changer', 'isn’t a Game Changer'],
  partner: ['can share the command zone', 'can’t share the command zone'],
  background: ['is a Background', 'isn’t a Background'],
  companion: ['is a companion', 'isn’t a companion'],
  reserved: ['is on the Reserved List', 'isn’t on the Reserved List'],
  dfc: ['is double-faced', 'isn’t double-faced'],
  mdfc: ['is a modal double-faced card', 'isn’t a modal double-faced card'],
  permanent: ['is a permanent', 'isn’t a permanent'],
  spell: ['is a spell', 'isn’t a spell'],
  historic: ['is historic', 'isn’t historic'],
  vanilla: ['has no rules text', 'has rules text'],
  frenchvanilla: ['has keywords and nothing else', 'has more than keywords'],
  modal: ['has modes to choose', 'has no modes to choose'],
  hybrid: ['has hybrid mana in its cost', 'has no hybrid mana in its cost'],
  phyrexian: ['uses Phyrexian mana', 'uses no Phyrexian mana'],
  party: ['can join a party', 'can’t join a party'],
  outlaw: ['is an outlaw', 'isn’t an outlaw'],
  bear: ['is a 2/2 for mana value 2', 'isn’t a 2/2 for mana value 2'],
};

const rarityWords = (cmp: Comparison, rarity: string): string =>
  ({
    '=': rarity,
    '!=': `other than ${rarity}`,
    '<': `below ${rarity}`,
    '<=': `${rarity} or below`,
    '>': `above ${rarity}`,
    '>=': `${rarity} or above`,
  })[cmp];

function termPhrase(term: SearchTerm, not: boolean): string {
  const either = (yes: string, no: string) => (not ? no : yes);
  switch (term.f) {
    case 'name':
      return term.exact
        ? either(`name is “${term.v}”`, `name isn’t “${term.v}”`)
        : either(`name has “${term.v}”`, `name doesn’t have “${term.v}”`);
    case 'type':
      return either(`type has “${term.v}”`, `type doesn’t have “${term.v}”`);
    case 'oracle':
      return either(`text says “${term.v}”`, `text doesn’t say “${term.v}”`);
    case 'fulltext':
      return either(`full text says “${term.v}”`, `full text doesn’t say “${term.v}”`);
    case 'keyword':
      return either(`has ${term.v}`, `doesn’t have ${term.v}`);
    case 'otag':
      return either(`is tagged ${term.v}`, `isn’t tagged ${term.v}`);
    // Excluding a set or rarity rules out printings, not cards: the card still shows through its others.
    case 'set':
      return either(`is printed in ${term.v}`, `has a printing outside ${term.v}`);
    case 'in_set':
      return either(`was printed in ${term.v}`, `was never printed in ${term.v}`);
    case 'color':
    case 'identity': {
      if (term.v === 0 && term.cmp !== '!=') return either('is colorless', 'isn’t colorless');
      if (term.v === 0) return either('isn’t colorless', 'is colorless');
      const names = colorNames(term.v);
      if (term.f === 'identity' && term.cmp === '<=') return either(`fits in ${names}`, `doesn’t fit in ${names}`);
      const subject = term.f === 'identity' ? 'color identity' : 'color';
      const words: Record<Comparison, string> = {
        '=': `is exactly ${names}`,
        '!=': `isn’t exactly ${names}`,
        '>=': `includes ${names}`,
        '>': `includes ${names} and more`,
        '<=': `stays within ${names}`,
        '<': `is only part of ${names}`,
      };
      return either(`${subject} ${words[term.cmp]}`, `not (${subject} ${words[term.cmp]})`);
    }
    case 'color_count':
    case 'identity_count': {
      const subject = term.f === 'identity_count' ? 'number of identity colors' : 'number of colors';
      return either(`${subject} is ${amount(term.cmp, String(term.v))}`, `${subject} isn’t ${amount(term.cmp, String(term.v))}`);
    }
    case 'mv':
      return either(`mana value is ${amount(term.cmp, String(term.v))}`, `mana value isn’t ${amount(term.cmp, String(term.v))}`);
    case 'usd':
      return either(`price is ${amount(term.cmp, `$${term.v}`)}`, `price isn’t ${amount(term.cmp, `$${term.v}`)}`);
    case 'power':
    case 'toughness':
    case 'loyalty': {
      const value = 'other' in term ? `${AGAINST[term.cmp]} ${term.other}` : amount(term.cmp, String(term.v));
      return either(`${term.f} is ${value}`, `${term.f} isn’t ${value}`);
    }
    case 'pt': {
      const value = `power plus toughness is ${amount(term.cmp, String(term.v))}`;
      return either(value, `not (${value})`);
    }
    case 'mv_parity':
      return either(`mana value is ${term.v}`, `mana value isn’t ${term.v}`);
    case 'mana': {
      const cost = `${term.generic > 0 || term.v.length === 0 ? `{${term.generic}}` : ''}${term.v.join('')}`;
      const words: Record<ManaComparison, string> = {
        '=': `cost is exactly ${cost}`,
        '>=': `cost has ${cost}`,
        '>': `cost has ${cost} and more`,
        '<=': `cost fits within ${cost}`,
        '<': `cost is only part of ${cost}`,
      };
      return either(words[term.cmp], `not (${words[term.cmp]})`);
    }
    case 'rarity': {
      const words = rarityWords(term.cmp, RARITIES[term.v - 1] ?? 'common');
      return either(`is printed as ${words}`, `has a printing that isn’t ${words}`);
    }
    case 'in_rarity': {
      const rarity = RARITIES[term.v - 1] ?? 'common';
      return either(`has been printed as ${rarity}`, `has never been printed as ${rarity}`);
    }
    case 'tags': {
      const { words } = LAND_NICKNAMES[term.nickname];
      return either(`is ${words}`, `isn’t ${words}`);
    }
    case 'is':
      return IS_PHRASES[term.v][not ? 1 : 0];
    case 'produces': {
      const mana = term.v.map((color) => `{${color}}`).join('');
      return either(`can add ${mana}`, `can’t add ${mana}`);
    }
    case 'legal':
      return term.v === 'banned'
        ? either('is banned in Commander', 'isn’t banned in Commander')
        : either('is legal in Commander', 'isn’t legal in Commander');
  }
}

function phrase(node: SearchNode, not: boolean): string {
  if (!('op' in node)) return termPhrase(node, not);
  if (node.op === 'not') return phrase(node.of, !not);
  const parts = node.of.map((child) => phrase(child, false));
  const joined = node.op === 'and' ? listed(parts) : `either ${parts.join(' or ')}`;
  return not ? `not (${joined})` : joined;
}

const asksAboutLegality = (node: SearchNode): boolean =>
  'op' in node ? (node.op === 'not' ? asksAboutLegality(node.of) : node.of.some(asksAboutLegality)) : node.f === 'legal';

/** What a tree searches, as a sentence. */
export function describeSearch(tree: SearchNode, { allCards = false }: { allCards?: boolean } = {}): string {
  const words = phrase(tree, false);
  const sentence = `${words.charAt(0).toUpperCase()}${words.slice(1)}.`;
  return allCards || asksAboutLegality(tree) ? sentence : `${sentence} Commander-legal cards.`;
}

// --- The whole ----------------------------------------------------------------------------------------------------

export function parseSearch(input: string, { typing = false, allCards = false }: ParseSearchOptions = {}): ParsedSearch {
  // Control characters and lone surrogates can't be sent to the database, and nobody types them.
  const text = input
    .replace(/[\p{Cc}\p{Cs}]/gu, ' ')
    .replace(/[“”]/g, '"')
    .trim();
  // Read a little past the limit, so a code that starts just before it still counts as one.
  const tokens = tokenize(text.slice(0, MAX_CODE_SEARCH_CHARS * 2));
  if (!tokens.some(isCode)) return { kind: 'name', name: input.trim() };

  const ignored: IgnoredTerm[] = [];
  let read = tokens;
  if (text.length > MAX_CODE_SEARCH_CHARS) {
    // Whole tokens only: half a word would be a different search.
    read = tokens.filter((token) => token.end <= MAX_CODE_SEARCH_CHARS);
    const rest = text.slice(read.at(-1)?.end ?? 0).trim();
    ignored.push({
      text: `${rest.slice(0, IGNORED_PREVIEW_CHARS)}…`,
      reason: `A search can be ${MAX_CODE_SEARCH_CHARS} characters at most.`,
    });
  }
  // A space after the last word says it is finished.
  const tree = buildTree(read, typing && !/\s$/.test(input), ignored);
  return { kind: 'query', tree, ignored, sentence: tree ? describeSearch(tree, { allCards }) : '' };
}

// --- Prices -------------------------------------------------------------------------------------------------------

/** Whether a tree asks about price. */
const asksAboutPrice = (node: SearchNode): boolean =>
  'op' in node ? (node.op === 'not' ? asksAboutPrice(node.of) : node.of.some(asksAboutPrice)) : node.f === 'usd';

/**
 * The store a search has to be sent with (v64): the player's, when the search reads prices (a `usd:` code, or a code
 * search sorted by price), else none, so every other search is the same request at any store. A name reads none.
 */
export function priceSearchStore(q: string, sort: CardPageSort | undefined, store: PricedStore | undefined): PricedStore | undefined {
  if (!store) return undefined;
  const parsed = parseSearch(q, { typing: true, allCards: true });
  if (parsed.kind !== 'query' || !parsed.tree) return undefined;
  return sort === 'price_asc' || sort === 'price_desc' || asksAboutPrice(parsed.tree) ? store : undefined;
}
