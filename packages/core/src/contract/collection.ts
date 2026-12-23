import type { CardImages, CardSummary } from './cards';
import type { CardId, Finish, IsoDateTime, PrintingId, TokenPrintingId } from './ids';
import type { DeckCoverage } from '../collection/coverage';

export type SourceApp = 'manabox' | 'moxfield' | 'tcgplayer' | 'generic_csv' | 'generic_json' | 'text';

/** One row as parsed client-side from an export file. */
export interface CollectionRowInput {
  rowNo: number;
  name?: string;
  scryfallId?: string;
  tcgplayerId?: number;
  setCode?: string;
  collectorNumber?: string;
  lang?: string;
  finish?: Finish;
  condition?: string;
  quantity: number;
}

export type CollectionResolveVia = 'scryfall_id' | 'tcgplayer_id' | 'set_cn_lang' | 'set_cn' | 'name_only';

export interface ResolvedCollectionRow {
  rowNo: number;
  /** null when only the card (not the printing) could be identified */
  printingId: PrintingId | null;
  cardId: CardId;
  finish: Finish;
  condition: string;
  lang: string;
  quantity: number;
  via: CollectionResolveVia;
  /**
   * Set code of the matched printing (upper case, as Scryfall's set code), or null for a match by name alone. Optional
   * because collections saved in a browser before v10 don't carry it; they just can't be filtered by set.
   */
  setCode?: string | null;
}

/** One printing of a token or an emblem (v57), as the catalog has it. */
export interface TokenPrinting {
  id: TokenPrintingId;
  /** Both sides' names for a two-faced token: "Incubator // Phyrexian". */
  name: string;
  typeLine: string;
  /** Upper case, as printings store it: 'TFRA'. */
  setCode: string;
  collectorNumber: string;
  /** This printing's own images, with a back for a two-faced token. */
  images: CardImages;
}

/** An imported row that is a token or an emblem (v57). Always an exact printing: a name alone never matches one. */
export interface ResolvedTokenRow {
  rowNo: number;
  tokenPrintingId: TokenPrintingId;
  finish: Finish;
  condition: string;
  lang: string;
  quantity: number;
}

/** A token printing in a collection (v57), its conditions and languages folded together. */
export interface CollectionTokenEntry {
  token: TokenPrinting;
  quantity: number;
  /** Copies per finish, most copies first. */
  copies: { finish: Finish; quantity: number }[];
}

export interface UnresolvedCollectionRow {
  rowNo: number;
  input: CollectionRowInput;
  reason: 'NOT_FOUND' | 'AMBIGUOUS' | 'INVALID';
}

export interface ResolveCollectionResult {
  /** Clients store this; a mismatch later means card ids must be re-resolved. */
  catalogEpoch: string;
  resolved: ResolvedCollectionRow[];
  /** v57: the rows that are tokens or emblems, never among `resolved`. */
  tokens: ResolvedTokenRow[];
  /** v57: every printing `tokens` names, once each. */
  tokenPrintings: TokenPrinting[];
  unresolved: UnresolvedCollectionRow[];
}

export interface CollectionTotals {
  uniqueCards: number;
  totalQuantity: number;
  updatedAt: IsoDateTime;
}

/** Copies of a card in one printing and finish (v45). Conditions and languages are folded together. */
export interface CollectionPrintingCopies {
  /** null for copies matched by name alone. */
  printingId: PrintingId | null;
  finish: Finish;
  quantity: number;
}

/** The printing (and finish) of a card a player chose to show (v45). */
export interface PrintingChoice {
  printingId: PrintingId;
  finish: Finish;
}

/** One card in a collection, whatever the printings: total copies and the sets of the printings owned. */
export interface CollectionEntry {
  cardId: CardId;
  quantity: number;
  /** Set codes of the owned printings; empty when every copy was matched by name alone. */
  setCodes: string[];
  /** v45: the copies per printing and finish, most copies first. */
  printings: CollectionPrintingCopies[];
  /** v45: the printing the owner chose in the card zoom; null (or absent) shows the most valuable one owned. */
  preferred?: PrintingChoice | null;
}

/** The card whose art heads a collection page (v45), and optionally the printing whose art to show. */
export interface CollectionArt {
  cardId: CardId;
  printingId: PrintingId | null;
}

/** Whether the signed-in user's collection can be opened by anyone with its link, at /collection/<code>. */
export interface CollectionSharing {
  /** Random, and the same link every time sharing is turned back on. */
  code: string;
  shared: boolean;
}

/** Someone's shared collection, as a visitor with the link sees it. */
export interface SharedCollection {
  /** The owner's display name; null when they haven't set one. */
  displayName: string | null;
  entries: CollectionEntry[];
  /** v57: their tokens and emblems, by name. */
  tokens: CollectionTokenEntry[];
  /** v45: the owner's header art; null shows the default (their most valuable commander). */
  art: CollectionArt | null;
}

/** A Magic set, for the collection view's set filter. */
export interface CardSet {
  /** Upper case, as printings store it. */
  code: string;
  name: string;
  /** Scryfall's set_type: 'expansion', 'core', 'masters', 'commander', 'promo', … */
  setType: string;
  /** YYYY-MM-DD; null when Scryfall has none. */
  releasedAt: string | null;
}

/** A collection card with what the view filters on besides the card itself. */
export interface CollectionCardDetail {
  card: CardSummary;
  /** The card's own functional tag labels (not those it inherits), for matching the search box against what it does. */
  tags: string[];
  /** v45: rules text, every face's joined by a blank line; empty when the card has none. Searched by the search box. */
  oracleText: string;
}

/** One printing of a card, for showing the printings a collection owns (v45). */
export interface CollectionPrintingDetail {
  id: PrintingId;
  cardId: CardId;
  /** Upper case, as printings store it. */
  setCode: string;
  collectorNumber: string;
  /** Who painted this printing's art; null until the catalog sync has recorded it. */
  artist: string | null;
  /** Scryfall's USD price of one copy per finish; null when it has none. */
  prices: Record<Finish, number | null>;
}

export interface CollectionCardsResult {
  cards: CollectionCardDetail[];
  /** The sets asked for that the catalog knows. */
  sets: CardSet[];
  /** v45: the printings asked for that the catalog knows. */
  printings: CollectionPrintingDetail[];
}

/** Private, uncached inventory allocation for the deck and the cards actually used to fill it. */
export interface DeckCoverageResult {
  coverage: DeckCoverage;
  cards: CardSummary[];
}
