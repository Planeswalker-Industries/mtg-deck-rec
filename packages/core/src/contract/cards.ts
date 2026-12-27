import type { CardCategory, OwnershipInput } from './recs';
import type { CardId, ColorIdentity, Finish, IsoDateTime, OracleId, TagId } from './ids';
import type { PricedStore } from './shop';

/** Estimate only: Scryfall prices go stale after 24h. Always render with `asOf`. */
export interface PriceEstimate {
  usd: number;
  finish: Finish;
  asOf: IsoDateTime;
  /** Scryfall's is TCGplayer's price; a store's is the lowest on its own list (v64). */
  source: 'scryfall' | PricedStore;
  /**
   * On another store's price only (v64): TCGplayer's price of the same card, null when it has none. It travels with the
   * price, so nothing that passes a price on can lose it.
   */
  tcgplayer?: PriceEstimate | null;
}

/** Scryfall CDN image URLs for one card face (hotlinked, never mirrored). */
export interface CardImageSet {
  /** 146×204 */
  small: string;
  /** 488×680 — default for grids */
  normal: string;
  /** 672×936 */
  large: string;
  /** art only, variable size */
  artCrop: string;
}

export interface CardImages {
  front: CardImageSet;
  /** Double-faced cards only. */
  back: CardImageSet | null;
}

/**
 * How a card shares the command zone (Scryfall oracle text, read at catalog sync): Partner, Partner with a named card,
 * Partner—a group (Survivors, Friends forever), Choose a Background, a Background, a Doctor and a Doctor's companion.
 */
export type PartnerKind =
  | 'partner'
  | 'partner_with'
  | 'partner_qualified'
  | 'friends_forever'
  | 'choose_background'
  | 'background'
  | 'doctor'
  | 'doctors_companion';

export interface CardSummary {
  /** On suggestions, for the live deck tally between analyses. */
  competitiveRate?: number;
  id: CardId;
  oracleId: OracleId;
  name: string;
  slug: string;
  manaValue: number;
  /**
   * The printed cost in Scryfall's notation ({2}{W}{W}): a split card's whole cost ("{1}{R} // {1}{U}"), a
   * double-faced card's front. Empty for a card with no cost, and until the catalog has it.
   */
  manaCost: string;
  typeLine: string;
  colorIdentity: ColorIdentity;
  /** null when Scryfall has no image for the card */
  images: CardImages | null;
  gameChanger: boolean;
  /** Scryfall rules keywords (Deathtouch, Menace). Empty for most cards. Not Tagger tags: those come from cardTags. */
  keywords: string[];
  /** The colours of mana it can add, WUBRGC letters in that order (Scryfall produced_mana, both faces). Absent: none. */
  producedMana?: string;
  /**
   * The colours of the lands it can put onto the battlefield from the library (fetch lands, land ramp), WUBRGC, read
   * from its rules text at catalog sync. Absent: none.
   */
  findsMana?: string;
  /** True when it finds basic lands only (Evolving Wilds, Fabled Passage); absent otherwise. */
  findsBasicOnly?: boolean;
  /**
   * Scryfall layout ('normal', 'modal_dfc', 'transform'). Deck stats reads it to tell a spell/land MDFC, whose land
   * face can be played from hand, from a card that transforms into a land. Absent where the server didn't read it.
   */
  layout?: string;
  /** Who painted the front face's art (Scryfall), for the credit wherever its art crop shows. Absent: unknown. */
  artist?: string;
  price: PriceEstimate | null;
  /** How it can share the command zone with a second commander; absent when it can't. Which cards pair is the server's call. */
  partner?: PartnerKind;
  /** The card is a companion (Scryfall's Companion keyword); absent when it isn't. Its condition is the server's call. */
  companion?: true;
  /**
   * The tracked role ids (`deck_role_targets`) the card fills, where the server had them (suggestions, T045). Absent
   * means unknown, not none: the deck's own cards' roles are on `DeckAnalysis.cardRoles`.
   */
  roles?: string[];
}

/**
 * A card search. With a name, cards whose names match, best match first. With only filters (the deckbuilder's browse),
 * the filtered cards most played across Commander decks. `q` must be 2+ characters unless a filter is set.
 */
export interface CardSearchInput {
  q: string;
  commanderEligible?: boolean;
  limit?: number;
  /** Cards must fit within these colours: a commander's identity as WUBRG letters; "" means colourless only. */
  colorIdentity?: string;
  /**
   * Card types the card must carry, every one of them, on its front face: creature and artifact finds artifact
   * creatures, legendary and creature legendary creatures. Empty or absent means any type.
   */
  cardTypes?: CardTypeFilter[];
  /** Whole mana values, any one of them; the top of the curve (7) means 7 or more. Empty or absent means any cost. */
  manaValues?: number[];
  /** Skip this many results, for a "more" button. Filtered searches only. */
  offset?: number;
  /** Alphabetical, either way, in place of the best-match or most-played order. Filtered searches only. */
  sort?: CardSearchSort;
  /**
   * Only cards in this collection. A session collection travels in the request, so a search that carries one is sent
   * in a POST body rather than a URL; an account one is read on the server. Filtered searches only.
   */
  ownedOnly?: OwnershipInput;
  /**
   * Only commanders that can share the command zone with this one (a partner, its Background, its Doctor), name order.
   * `q` may be empty here: the field lists every match, a page at a time through `offset`. The other filters,
   * `ownedOnly` aside, don't apply.
   */
  partnerFor?: CardId;
}

/** A card type a search can require: the eight card types, plus the legendary supertype. */
export type CardTypeFilter = CardCategory | 'legendary';

export type CardSearchSort = 'name_asc' | 'name_desc';

/** The orders a page of results can take; a name search knows only the two by name, and best match without one. */
export type CardPageSort = CardSearchSort | 'mv_asc' | 'mv_desc' | 'price_asc' | 'price_desc';

/**
 * A search that may hold codes (`t:dragon id:gruul`, read by `parseSearch`), a page at a time. Without codes it is the
 * name search `searchCards` runs. The sentence in words and the parts ignored come from `parseSearch` on the client.
 */
export interface CardSearchPageInput {
  q: string;
  sort?: CardPageSort;
  offset?: number;
  limit?: number;
  commanderEligible?: boolean;
  /** As on CardSearchInput: the deckbuilder's colors and pills, ANDed with the search. */
  colorIdentity?: string;
  cardTypes?: CardTypeFilter[];
  manaValues?: number[];
  /** Only cards in this collection; sent in a POST body, as on CardSearchInput. */
  ownedOnly?: OwnershipInput;
  /** Only commanders that can share the command zone with this one. */
  partnerFor?: CardId;
  /** The store whose prices `usd:` and the price sorts read (v64); absent is TCGplayer. A name search reads none. */
  store?: PricedStore;
}

export interface CardSearchHit {
  card: CardSummary;
  /** The card leads decks of its own, so it has a commander page. Told for commander and code searches only. */
  hasCommanderPage?: true;
}

export interface CardSearchPage {
  cards: CardSearchHit[];
  /** Every match, or null where the search that answered doesn't count them. */
  total: number | null;
  /** Why a value found nothing: "No tag called rampp." */
  notes: string[];
}

export interface TagRef {
  id: TagId;
  slug: string;
  label: string;
  /** Tagger tagging weight, normalized 0..1. Present when the ref describes a tagging. */
  weight?: number;
  /** Hierarchy distance when the ref was reached via traversal. */
  depth?: number;
}

export interface CardFace {
  name: string;
  manaCost: string;
  typeLine: string;
  oracleText: string;
  /** Power and toughness, loyalty and defense as printed ("*", "1+*"); absent or null where the face has none. */
  power?: string | null;
  toughness?: string | null;
  loyalty?: string | null;
  defense?: string | null;
}

/**
 * What a card says, for showing it in full beside its image: rules text and printed stats. Fetched only for the cards
 * on screen (CatalogApi.cardRules), since CardSummary rides on every suggestion and most views never need the text.
 * A multi-face card has `faces`; its top-level stats are the front face's.
 */
export interface CardRules {
  cardId: CardId;
  oracleText: string | null;
  power: string | null;
  toughness: string | null;
  loyalty: string | null;
  defense: string | null;
  faces: CardFace[] | null;
}

export type CommanderLegality = 'legal' | 'not_legal' | 'banned' | 'restricted';

export interface CardDetail extends CardSummary {
  oracleText: string | null;
  layout: string;
  faces: CardFace[] | null;
  legalCommander: CommanderLegality;
  canBeCommander: boolean;
  /** Direct taggings. */
  tags: TagRef[];
  /** Ancestors of the direct tags, deduplicated. */
  tagAncestors: TagRef[];
  scryfallUri: string;
}
