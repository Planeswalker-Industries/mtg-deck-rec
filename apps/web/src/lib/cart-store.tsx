"use client";

import { createContext, useContext, useMemo } from "react";
import type { AffiliateStore, IsoDateTime } from "@mtg/core/contract";
import { pickStore, storeTotals, type BuyLine, type StoreTotal } from "@mtg/core/shop";
import { storesOn } from "@/lib/affiliate";
import { useAffiliatePreferred } from "@/lib/store-preference";
import { useStorePrices, type StorePricesState } from "@/lib/store-prices";

/**
 * The store a part of the page prices its cards at: the one its Buy opens on (owner, 2026-12-25). Without a pick Buy
 * opens on the lowest total, so the prices beside it must follow the cart and not the default store. Null outside one,
 * or while there is nothing to buy: prices then follow the visitor's pick alone.
 */
const BuyStoreContext = createContext<AffiliateStore | null>(null);

/** Prices every card inside at `store`, and opens every Buy inside on it. */
export const BuyStore = BuyStoreContext.Provider;

export const useBuyStore = () => useContext(BuyStoreContext);

/**
 * A store's total, or null when there is none to say: its prices aren't known yet, or it has none of the cart's cards
 * (a single card it doesn't stock would otherwise read "$0.00").
 */
export const knownTotal = (total: StoreTotal | undefined): number | null =>
  total?.priced && !(total.totalUsd === 0 && total.missing > 0) ? total.totalUsd : null;

/** The copies a store's total leaves out, in words: "2 unpriced", or "2 not in stock" at a store with its own list. */
export const missingText = (store: AffiliateStore, copies: number) =>
  `${copies.toLocaleString("en-US")} ${store === "tcgplayer" ? "unpriced" : "not in stock"}`;

export interface CartStore extends StorePricesState {
  /** The stores that are on. */
  stores: readonly AffiliateStore[];
  /** The visitor's own pick, null until they make one. */
  preferred: AffiliateStore | null;
  totals: readonly StoreTotal[];
  /** The store Buy opens on for these lines. */
  store: AffiliateStore;
  /** The cart's total there, the number on Buy; null while unknown. */
  totalUsd: number | null;
  /** The copies that total leaves out. */
  missing: number;
  /** When the store's own price list was made; null for TCGplayer, whose estimates are dated on the cards. */
  asOf: IsoDateTime | null;
}

/** Where a cart is bought and what it costs there. Buy and every total beside it read this, so they can't differ. */
export function useCartStore(lines: readonly BuyLine[]): CartStore {
  // The stores are fixed for a deploy: their codes are inlined at build time.
  const stores = useMemo(() => storesOn(), []);
  const choosing = stores.length > 1;
  const cardIds = useMemo(() => lines.map((l) => l.cardId), [lines]);
  const { prices, loading } = useStorePrices(cardIds, choosing && lines.length > 0);
  // Only a choice of stores needs the visitor's pick: with TCGplayer alone, Buy asks the server nothing.
  const preferred = useAffiliatePreferred(choosing);
  const around = useBuyStore();
  const totals = useMemo(() => storeTotals(lines, stores, prices), [lines, stores, prices]);
  const store = pickStore(totals, preferred ?? around);
  const total = totals.find((t) => t.store === store);
  return {
    stores,
    preferred,
    prices,
    loading,
    totals,
    store,
    totalUsd: lines.length === 0 ? 0 : knownTotal(total),
    missing: total?.missing ?? 0,
    asOf: total?.asOf ?? null,
  };
}
