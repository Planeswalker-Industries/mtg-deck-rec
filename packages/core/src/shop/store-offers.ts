import type { AffiliateStore, CardId, IsoDateTime, StorePrices } from '../contract';
import type { CartLine } from './tcgplayer';

// The Buy dropdown's totals (owner, 2026-12-20): what a cart costs at each store, how many of its copies a store
// lacks, and which store Buy opens on. Pure, so the web app only renders it. Prices are estimates: TCGplayer's are
// Scryfall's, the others are each store's own list as of its last hourly sync.

/** Totals add whole cents, so a long cart doesn't drift by float error. */
const CENTS_PER_USD = 100;

/** One line of a cart, as every store's Buy takes it: the card, its full name, copies and TCGplayer's price per copy. */
export interface BuyLine extends CartLine {
  cardId: CardId;
  /** Scryfall's (TCGplayer's) estimate per copy; null when the card has none. */
  usd: number | null;
}

export interface StoreTotal {
  store: AffiliateStore;
  /** Whether the store's prices are known: false while they load, before its first sync, or when the read failed. */
  priced: boolean;
  /** The copies the store has a price for, in dollars. */
  totalUsd: number;
  /** Copies the store has no price for (out of stock there, or no estimate at all). */
  missing: number;
  /**
   * When the store's own price list was made; null for TCGplayer, whose estimates carry their date on the cart
   * beside Buy, and for a store whose prices aren't known.
   */
  asOf: IsoDateTime | null;
}

/**
 * The cart's total at each store that is on, in the order given. TCGplayer totals Scryfall's estimates on the lines;
 * the others their own prices from `storePrices`, null while those are unknown.
 */
export function storeTotals(
  lines: readonly BuyLine[],
  stores: readonly AffiliateStore[],
  storePrices: readonly StorePrices[] | null,
): StoreTotal[] {
  return stores.map((store) => {
    const listed = store === 'tcgplayer' ? null : storePrices?.find((s) => s.store === store);
    if (store !== 'tcgplayer' && (!listed || listed.asOf === null)) return { store, priced: false, totalUsd: 0, missing: 0, asOf: null };
    const prices = listed ? new Map(listed.prices.map((p) => [p.cardId, p.usd])) : null;
    let cents = 0;
    let missing = 0;
    for (const line of lines) {
      const usd = prices ? prices.get(line.cardId) : line.usd;
      if (usd === undefined || usd === null) missing += line.quantity;
      else cents += Math.round(usd * CENTS_PER_USD) * line.quantity;
    }
    return { store, priced: true, totalUsd: cents / CENTS_PER_USD, missing, asOf: listed?.asOf ?? null };
  });
}

/**
 * A store's total, or null when there is none to say: its prices aren't known yet, or it has none of the cart's cards
 * (a single card it doesn't stock would otherwise read "$0.00").
 */
export const knownTotal = (total: StoreTotal | undefined): number | null =>
  total?.priced && !(total.totalUsd === 0 && total.missing > 0) ? total.totalUsd : null;

/**
 * The store Buy opens on. The visitor's own pick wins while that store is on. Without one, the lowest total among the
 * stores that have every copy in the cart (ties go to the earlier store); when none has them all, TCGplayer.
 */
export function pickStore(totals: readonly StoreTotal[], preferred: AffiliateStore | null): AffiliateStore {
  if (preferred && totals.some((t) => t.store === preferred)) return preferred;
  let best: StoreTotal | null = null;
  for (const total of totals) {
    if (!total.priced || total.missing > 0) continue;
    if (best === null || total.totalUsd < best.totalUsd) best = total;
  }
  return best?.store ?? 'tcgplayer';
}

/** A price as a card shows it: which store's, how much, and as of when. */
export interface ShownPrice {
  store: AffiliateStore;
  usd: number;
  asOf: IsoDateTime;
}

/**
 * The stores a card's shown price is read from, in turn (owner, 2026-12-20): the visitor's store, TCGplayer when they
 * haven't picked one; then TCGplayer, then the other stores that are on, for a card the first doesn't list.
 */
export function priceOrder(on: readonly AffiliateStore[], preferred: AffiliateStore | null): AffiliateStore[] {
  const first: AffiliateStore = preferred && on.includes(preferred) ? preferred : 'tcgplayer';
  return [first, ...(['tcgplayer', ...on] as AffiliateStore[]).filter((store, i, all) => store !== first && all.indexOf(store) === i)];
}

/**
 * A card's shown price: the first store in `order` that prices it. `tcgplayer` is the card's own estimate (Scryfall's);
 * `stores` the other stores' prices for it, each with its list's date. Null when no store prices the card.
 */
export function shownPrice(
  order: readonly AffiliateStore[],
  tcgplayer: { usd: number; asOf: IsoDateTime } | null | undefined,
  stores: ReadonlyMap<AffiliateStore, { usd: number; asOf: IsoDateTime }>,
): ShownPrice | null {
  for (const store of order) {
    const price = store === 'tcgplayer' ? tcgplayer : stores.get(store);
    if (price) return { store, usd: price.usd, asOf: price.asOf };
  }
  return null;
}
