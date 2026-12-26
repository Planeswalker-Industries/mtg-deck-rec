import type { BuyPlacement } from '../shop/tcgplayer';
import type { CardId, IsoDateTime } from './ids';

/** The stores a Buy can send a cart to (v55). TCGplayer's prices are Scryfall's estimates on each card. */
export type AffiliateStore = 'tcgplayer' | 'manapool' | 'cardkingdom';

/** The stores whose own price lists the worker reads (`store_prices`). */
export type PricedStore = Exclude<AffiliateStore, 'tcgplayer'>;

/**
 * One store's prices for the cards asked about: the lowest in-stock non-foil English price per card, and the product
 * page of the printing at that price (null when the store's list gave none), without any referral code.
 */
export interface StorePrices {
  store: PricedStore;
  /** When the store's list was made, as of its last successful sync; null before the first. */
  asOf: IsoDateTime | null;
  /** A card the store has none of in stock is left out. */
  prices: { cardId: CardId; usd: number; url: string | null }[];
}

/** The store a visitor last picked in the Buy dropdown; signed out, the browser remembers it instead. */
export interface AffiliatePreference {
  signedIn: boolean;
  /** Null until they pick one, and always when signed out. */
  store: AffiliateStore | null;
}

/**
 * One store link a browser session followed (v61): the part of the site it sat on and the store it went to. Counted as
 * sessions per UTC day, never per player. `buy_counts`' checks hold the same lists (the buy-placements and buy-stores
 * mirrors in scripts/check-rules.mjs).
 */
export interface BuyPress {
  placement: BuyPlacement;
  store: AffiliateStore;
}
