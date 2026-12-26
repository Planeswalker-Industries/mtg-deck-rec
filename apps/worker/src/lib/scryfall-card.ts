import { createHash } from 'node:crypto';
import { normalizeName, slugify } from '@mtg/core/parse';
import { canBeCommander as meetsCommanderRules } from '@mtg/core/commander';
import { landSearch } from '@mtg/core/journey';
import { RARITIES } from '@mtg/core/search';

export interface ScryfallImageUris {
  small: string;
  normal: string;
  large: string;
  art_crop: string;
}

export interface ScryfallFace {
  name: string;
  oracle_id?: string;
  mana_cost?: string;
  type_line?: string;
  oracle_text?: string;
  power?: string;
  toughness?: string;
  loyalty?: string;
  defense?: string;
  colors?: string[];
  color_indicator?: string[];
  flavor_name?: string;
  /** English printings only carry it where the printing renames the card (Secret Lair); other languages translate. */
  printed_name?: string;
  artist?: string;
  image_uris?: ScryfallImageUris;
}

export interface ScryfallCard {
  id: string;
  oracle_id?: string;
  name: string;
  lang: string;
  layout: string;
  cmc?: number;
  mana_cost?: string;
  type_line?: string;
  oracle_text?: string;
  power?: string;
  toughness?: string;
  loyalty?: string;
  defense?: string;
  colors?: string[];
  color_indicator?: string[];
  color_identity: string[];
  produced_mana?: string[];
  reserved?: boolean;
  legalities: Record<string, string>;
  games?: string[];
  released_at?: string;
  image_uris?: ScryfallImageUris;
  card_faces?: ScryfallFace[];
  prices: { usd: string | null; usd_foil: string | null; usd_etched: string | null };
  scryfall_uri: string;
  game_changer?: boolean;
  flavor_name?: string;
  printed_name?: string;
  artist?: string;
  keywords?: string[];
  all_parts?: { name: string; component: string }[];
}

// A type alias, not an interface: postgres.js only accepts JSON-compatible values, and interfaces
// lack the implicit index signature that makes them assignable to its JSONValue type.
type CardImageSet = {
  small: string;
  normal: string;
  large: string;
  artCrop: string;
};

type CardImagesValue = { front: CardImageSet; back: CardImageSet | null };

/** Row shape of the stg_cards staging table (mirrors public.cards without id/updated_at/deleted_at/equivalence_base_id). */
export interface CardRow {
  oracle_id: string;
  name: string;
  name_normalized: string;
  slug: string;
  layout: string;
  mana_value: number;
  /** Printed cost: the whole card's for a split card, the front face's for a double-faced one; '' for none. */
  mana_cost: string;
  type_line: string;
  oracle_text: string | null;
  card_faces: SlimFace[] | null;
  color_identity: number;
  is_basic_land: boolean;
  can_be_commander: boolean;
  partner_kind: string | null;
  partner_qualifier: string | null;
  copy_limit: number | null;
  legal_commander: string;
  legalities: Record<string, string>;
  /** Scryfall's Game Changer flag; ours (cards.game_changer) comes from game_changer_cards (T141). */
  scryfall_game_changer: boolean;
  is_digital_only: boolean;
  released_at: string | null;
  images: CardImagesValue | null;
  /** Artist of the representative printing, so an art crop can carry its credit. */
  artist: string | null;
  /** Scryfall rules keywords (Deathtouch, Menace). Not Tagger tags: those are card_tags. */
  keywords: string[];
  /** Power and toughness, loyalty and defense, as Scryfall writes them ("*", "1+*"); null where the card has none. */
  power: string | null;
  toughness: string | null;
  loyalty: string | null;
  defense: string | null;
  /** The card's own colours and its colour indicator, as colour bit masks; null when Scryfall gives none. */
  colors: number | null;
  color_indicator: number | null;
  produced_mana: string[] | null;
  /** Colours of the lands it can put onto the battlefield from the library (@mtg/core landSearch); null when none. */
  fetchable_mana: string[] | null;
  fetchable_basic_only: boolean;
  reserved: boolean;
  scryfall_uri: string;
  reference_price_usd: string | null;
  reference_price_finish: 'nonfoil' | 'foil' | 'etched' | null;
  prices_as_of: string;
  content_hash: Buffer;
  rules_hash: Buffer;
}

/** One face of a multi-face card as the catalog keeps it (card_faces). A type alias for postgres.js, like CardImageSet. */
export type SlimFace = {
  name: string;
  mana_cost: string;
  type_line: string;
  oracle_text: string;
  power: string | null;
  toughness: string | null;
  loyalty: string | null;
  defense: string | null;
  color_indicator: number | null;
};

export interface CardNameRow {
  oracle_id: string;
  name_normalized: string;
  /** The kinds sync:catalog owns; flavor and printed aliases come from sync:printings (printing-aliases.ts). */
  kind: 'full' | 'face' | 'alchemy';
}

export const CARD_COLUMNS = [
  'oracle_id',
  'name',
  'name_normalized',
  'slug',
  'layout',
  'mana_value',
  'mana_cost',
  'type_line',
  'oracle_text',
  'card_faces',
  'color_identity',
  'is_basic_land',
  'can_be_commander',
  'partner_kind',
  'partner_qualifier',
  'copy_limit',
  'legal_commander',
  'legalities',
  'scryfall_game_changer',
  'is_digital_only',
  'released_at',
  'images',
  'artist',
  'keywords',
  'power',
  'toughness',
  'loyalty',
  'defense',
  'colors',
  'color_indicator',
  'produced_mana',
  'fetchable_mana',
  'fetchable_basic_only',
  'reserved',
  'scryfall_uri',
  'reference_price_usd',
  'reference_price_finish',
  'prices_as_of',
  'content_hash',
  'rules_hash',
] as const satisfies readonly (keyof CardRow)[];

/** Layouts a collection holds as tokens (public.token_printings). Never deck cards, so all are in NON_DECK_LAYOUTS. */
export const TOKEN_LAYOUTS: ReadonlySet<string> = new Set(['token', 'double_faced_token', 'emblem']);

/** Layouts that are not cards you put in a deck. */
export const NON_DECK_LAYOUTS: ReadonlySet<string> = new Set([...TOKEN_LAYOUTS, 'art_series', 'planar', 'scheme', 'vanguard']);

/**
 * Jumpstart and Commander theme cards (type line "Card", text like "(Theme color: {W})") come with normal layouts
 * but aren't playable. Left in, dozens of them group as rules-identical "twins".
 */
export function isThemeCard(typeLine: string | undefined): boolean {
  return typeLine === 'Card';
}

const COLOR_BITS: Record<string, number> = { W: 1, U: 2, B: 4, R: 8, G: 16 };

/** Scryfall colour letters as the catalog's bit mask; null when Scryfall gives no list (absent, not colourless). */
function colorMask(colors: readonly string[] | undefined): number | null {
  return colors ? colors.reduce((bits, c) => bits | (COLOR_BITS[c] ?? 0), 0) : null;
}

const NUMBER_WORDS: Record<string, number> = {
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
};

const toImageSet = (u: ScryfallImageUris | undefined): CardImageSet | null =>
  u ? { small: u.small, normal: u.normal, large: u.large, artCrop: u.art_crop } : null;

/** The front and back art of a card or token; null when Scryfall has no image. A back only where each face has its own. */
function imagesOf(card: ScryfallCard): CardImagesValue | null {
  const faces = card.card_faces ?? [];
  const front = toImageSet(card.image_uris ?? faces[0]?.image_uris);
  const back = card.image_uris ? null : toImageSet(faces[1]?.image_uris);
  return front ? { front, back } : null;
}

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Replaces a card's own names in its rules text with CARDNAME, so renamed twins produce identical text.
 * Covers the full name, each face name, and the short name legendary cards use in their text ("Rick" for
 * "Rick, Steadfast Leader"). Matches whole words only, so a short name inside another word is left alone.
 */
export function maskOwnNames(text: string, names: readonly string[]): string {
  const variants = new Set<string>();
  for (const name of names) {
    variants.add(name);
    const short = name.split(',')[0]?.trim();
    if (short && short !== name && short.length >= 3) variants.add(short);
  }
  let masked = text;
  for (const variant of [...variants].sort((a, b) => b.length - a.length)) {
    masked = masked.replace(new RegExp(`(?<![\\p{L}\\p{N}])${escapeRegExp(variant)}(?![\\p{L}\\p{N}])`, 'gu'), 'CARDNAME');
  }
  return masked;
}

/** Identifies rules-identical cards regardless of name: cost, type line, masked text, stats and colors, per face. */
function rulesHashOf(card: ScryfallCard, faces: readonly ScryfallFace[], typeLine: string, text: string): Buffer {
  const names = [card.name, ...faces.map((f) => f.name)];
  const faceRules =
    faces.length > 1
      ? faces.map((f) => [
          f.mana_cost ?? '',
          f.type_line ?? '',
          maskOwnNames(f.oracle_text ?? '', names),
          f.power ?? null,
          f.toughness ?? null,
          f.loyalty ?? null,
          f.defense ?? null,
          f.color_indicator ?? null,
        ])
      : null;
  return createHash('sha1')
    .update(
      JSON.stringify([
        card.mana_cost ?? null,
        card.cmc ?? 0,
        typeLine,
        maskOwnNames(text, names),
        card.power ?? null,
        card.toughness ?? null,
        card.loyalty ?? null,
        card.defense ?? null,
        card.colors ?? null,
        card.color_indicator ?? null,
        card.color_identity,
        faceRules,
      ]),
    )
    .digest();
}

function partnerOf(text: string, frontType: string): { kind: string | null; qualifier: string | null } {
  const partnerWith = /Partner with ([^(\n]+?)(?:\s*\(|$)/m.exec(text);
  if (partnerWith?.[1]) return { kind: 'partner_with', qualifier: partnerWith[1].trim() };
  const qualified = /\bPartner—([^(\n]+?)(?:\s*\(|$)/m.exec(text);
  if (qualified?.[1]) return { kind: 'partner_qualified', qualifier: qualified[1].trim() };
  if (/^Partner(?:\s*\(|\s*$)/m.test(text)) return { kind: 'partner', qualifier: null };
  if (/^Friends forever/m.test(text)) return { kind: 'friends_forever', qualifier: null };
  if (/Choose a Background/.test(text)) return { kind: 'choose_background', qualifier: null };
  if (/Doctor's companion/.test(text)) return { kind: 'doctors_companion', qualifier: null };
  if (/\bBackground\b/.test(frontType)) return { kind: 'background', qualifier: null };
  if (/\bTime Lord Doctor\b/.test(frontType)) return { kind: 'doctor', qualifier: null };
  return { kind: null, qualifier: null };
}

function copyLimitOf(text: string, isBasicLand: boolean): number | null {
  if (isBasicLand || /A deck can have any number of cards named/.test(text)) return 0;
  const upTo = /A deck can have up to (\w+) cards named/.exec(text);
  return upTo?.[1] ? (NUMBER_WORDS[upTo[1].toLowerCase()] ?? null) : null;
}

/**
 * Maps one Oracle Cards bulk entry to a catalog row plus its name aliases.
 * Returns null for things that aren't deck cards (tokens, art cards, planes…).
 * Prices here come from Scryfall's representative printing; sync:printings replaces them with the cheapest printing.
 * Flavor-name aliases come from sync:printings too, since flavor names live on individual printings.
 */
export function toCardRows(card: ScryfallCard, pricesAsOf: string): { card: CardRow; names: CardNameRow[] } | null {
  if (NON_DECK_LAYOUTS.has(card.layout)) return null;
  const faces = card.card_faces ?? [];
  const oracleId = card.oracle_id ?? faces[0]?.oracle_id;
  if (!oracleId) return null;

  const typeLine = card.type_line ?? faces.map((f) => f.type_line ?? '').join(' // ');
  if (isThemeCard(typeLine)) return null;
  const frontType = faces[0]?.type_line ?? typeLine;
  const text = card.oracle_text ?? faces.map((f) => f.oracle_text ?? '').join('\n');
  const isBasicLand = /\bBasic\b/.test(frontType) && /\bLand\b/.test(frontType);
  const partner = partnerOf(text, frontType);
  // A meld result (Brisela) is the back half of two melded cards: it never starts in a deck, so it can't lead one.
  const isMeldResult = card.all_parts?.some((part) => part.name === card.name && part.component === 'meld_result') ?? false;
  const canBeCommander =
    !isMeldResult &&
    meetsCommanderRules({
      frontTypeLine: frontType,
      oracleText: text,
      frontPower: faces[0]?.power ?? card.power ?? null,
      frontToughness: faces[0]?.toughness ?? card.toughness ?? null,
    });

  const images = imagesOf(card);

  const priced = (
    [
      ['nonfoil', card.prices.usd],
      ['foil', card.prices.usd_foil],
      ['etched', card.prices.usd_etched],
    ] as const
  ).find(([, value]) => value !== null);

  const slimFaces: SlimFace[] | null =
    faces.length > 1
      ? faces.map((f) => ({
          name: f.name,
          mana_cost: f.mana_cost ?? '',
          type_line: f.type_line ?? '',
          oracle_text: f.oracle_text ?? '',
          power: f.power ?? null,
          toughness: f.toughness ?? null,
          loyalty: f.loyalty ?? null,
          defense: f.defense ?? null,
          color_indicator: colorMask(f.color_indicator),
        }))
      : null;
  const colorIdentity = colorMask(card.color_identity) ?? 0;
  // A double-faced card keeps its stats per face; the top-level ones are the front face's, for a one-line summary.
  const front0 = faces[0];
  const stats = {
    power: card.power ?? front0?.power ?? null,
    toughness: card.toughness ?? front0?.toughness ?? null,
    loyalty: card.loyalty ?? front0?.loyalty ?? null,
    defense: card.defense ?? front0?.defense ?? null,
  };
  // A transforming or modal double-faced card carries its colors on its faces only: the card is every face's.
  const faceColors = faces.some((f) => f.colors) ? faces.flatMap((f) => f.colors ?? []) : undefined;
  const colors = colorMask(card.colors ?? faceColors);
  const colorIndicator = colorMask(card.color_indicator);
  const producedMana = card.produced_mana ?? null;
  const finds = landSearch(text);
  const reserved = card.reserved === true;
  const gameChanger = card.game_changer === true;
  const legalities = card.legalities;
  // Split and flip cards carry the whole cost at the top level; transforming and modal cards only per face.
  const manaCost = card.mana_cost ?? faces[0]?.mana_cost ?? '';

  // Prices are excluded so a price-only change doesn't count as a card change.
  const contentHash = createHash('sha1')
    .update(
      JSON.stringify([
        card.name,
        card.layout,
        card.cmc,
        typeLine,
        text,
        slimFaces,
        colorIdentity,
        legalities,
        gameChanger,
        images,
        card.released_at,
        card.artist ?? null,
        card.keywords ?? null,
        manaCost,
        stats,
        colors,
        colorIndicator,
        producedMana,
        reserved,
        // Only cards that find lands hash the parsed search, so adding it rewrote those rows and no others.
        ...(finds ? [finds] : []),
      ]),
    )
    .digest();

  const row: CardRow = {
    oracle_id: oracleId,
    name: card.name,
    name_normalized: normalizeName(card.name),
    slug: slugify(card.name),
    layout: card.layout,
    mana_value: card.cmc ?? 0,
    mana_cost: manaCost,
    type_line: typeLine,
    oracle_text: text || null,
    card_faces: slimFaces,
    color_identity: colorIdentity,
    is_basic_land: isBasicLand,
    can_be_commander: canBeCommander,
    partner_kind: partner.kind,
    partner_qualifier: partner.qualifier,
    copy_limit: copyLimitOf(text, isBasicLand),
    legal_commander: legalities.commander ?? 'not_legal',
    legalities,
    scryfall_game_changer: gameChanger,
    is_digital_only: !(card.games ?? []).includes('paper'),
    released_at: card.released_at ?? null,
    images,
    artist: card.artist ?? null,
    keywords: card.keywords ?? [],
    ...stats,
    colors,
    color_indicator: colorIndicator,
    produced_mana: producedMana,
    fetchable_mana: finds?.colours ?? null,
    fetchable_basic_only: finds?.basicOnly ?? false,
    reserved,
    scryfall_uri: card.scryfall_uri,
    reference_price_usd: priced ? priced[1] : null,
    reference_price_finish: priced ? priced[0] : null,
    prices_as_of: pricesAsOf,
    content_hash: contentHash,
    rules_hash: rulesHashOf(card, faces, typeLine, text),
  };

  const aliases = new Map<string, CardNameRow['kind']>();
  const add = (name: string | undefined, kind: CardNameRow['kind']) => {
    if (!name) return;
    const normalized = normalizeName(name);
    if (!aliases.has(normalized)) aliases.set(normalized, kind);
  };
  add(card.name, 'full');
  if (faces.length > 1) for (const f of faces) add(f.name, 'face');
  if (card.name.startsWith('A-')) add(card.name.slice(2), 'alchemy');

  return {
    card: row,
    names: [...aliases].map(([name_normalized, kind]) => ({ oracle_id: oracleId, name_normalized, kind })),
  };
}

/** A Scryfall card with the fields that belong to one printing (the All Cards file). */
export interface ScryfallPrinting extends ScryfallCard {
  set: string;
  set_name: string;
  set_type: string;
  collector_number: string;
  finishes: string[];
  promo: boolean;
  oversized: boolean;
  digital: boolean;
  tcgplayer_id?: number;
  tcgplayer_etched_id?: number;
  rarity?: string;
}

/** A printing's rarity as public.printings holds it, 1 (common) to 6 (bonus); null for one we don't know. */
export function rarityCode(rarity: string | undefined): number | null {
  const index = RARITIES.findIndex((known) => known === rarity);
  return index === -1 ? null : index + 1;
}

/** Row shape of public.token_printings, without deleted_at. */
export interface TokenPrintingRow {
  id: string;
  name: string;
  type_line: string;
  set_code: string;
  collector_number: string;
  finishes: string[];
  tcgplayer_id: number | null;
  images: CardImagesValue;
  content_hash: Buffer;
}

export const TOKEN_PRINTING_COLUMNS = [
  'id',
  'name',
  'type_line',
  'set_code',
  'collector_number',
  'finishes',
  'tcgplayer_id',
  'images',
  'content_hash',
] as const satisfies readonly (keyof TokenPrintingRow)[];

/**
 * Maps one All Cards entry to a token printing: an English paper token or emblem with its own images. Null for
 * anything else, and for a token without an image, which the collection page could not show.
 */
export function toTokenPrintingRow(p: ScryfallPrinting): TokenPrintingRow | null {
  if (!TOKEN_LAYOUTS.has(p.layout) || p.digital || p.lang !== 'en' || !(p.games ?? []).includes('paper')) return null;
  const images = imagesOf(p);
  if (!images) return null;
  const row = {
    id: p.id,
    name: p.name,
    type_line: p.type_line ?? (p.card_faces ?? []).map((f) => f.type_line ?? '').join(' // '),
    set_code: p.set.toUpperCase(),
    collector_number: p.collector_number,
    finishes: p.finishes,
    tcgplayer_id: p.tcgplayer_id ?? null,
    images,
  };
  return { ...row, content_hash: createHash('sha1').update(JSON.stringify(row)).digest() };
}
