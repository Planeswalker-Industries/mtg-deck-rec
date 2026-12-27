"use client";

import { useMemo } from "react";
import type { AffiliateStore, IsoDateTime, StorePrices } from "@mtg/core/contract";
import {
  cartLines,
  cartTotal,
  knownTotal,
  pickStore,
  priceOrder,
  storeTotals,
  type BuyLine,
  type ShoppingList,
  type StoreTotal,
} from "@mtg/core/shop";
import { storesOn } from "@/lib/affiliate";
import { useAffiliatePreferred } from "@/lib/store-preference";
import { useStorePrices } from "@/lib/store-prices";

const NO_LINES: BuyLine[] = [];

export interface CartOffer {
  /** Whether more than one store is on. */
  choosing: boolean;
  /** The store Buy opens on. */
  store: AffiliateStore;
  /** The lines' total at every store that is on. */
  totals: StoreTotal[];
  /** The lines' total at `store`; null while its prices are unknown, or when it has none of the cards. */
  totalUsd: number | null;
  prices: StorePrices[] | null;
  loading: boolean;
}

/** The store a single card's Buy opens on: the first in `order` that prices it, else the first (it shows "—"). */
function singleCardStore(totals: readonly StoreTotal[], order: readonly AffiliateStore[]): AffiliateStore {
  const pricing = order.find((store) => knownTotal(totals.find((t) => t.store === store)) !== null);
  return pricing ?? order[0] ?? "tcgplayer";
}

/**
 * The store these lines' Buy opens on and what they cost there. Buy and every total beside it read this one answer, so
 * a screen never shows one store's total over another store's Buy (owner, 2026-12-25). `single`: one card, which opens
 * on the store its price comes from, the next that lists it when the visitor's doesn't.
 */
export function useCartOffer(lines: readonly BuyLine[], single = false): CartOffer {
  // The stores are fixed for a deploy: their codes are inlined at build time.
  const stores = useMemo(() => storesOn(), []);
  const choosing = stores.length > 1;
  const cardIds = useMemo(() => lines.map((l) => l.cardId), [lines]);
  const { prices, loading } = useStorePrices(cardIds, choosing && lines.length > 0);
  // Only a choice of stores needs the visitor's pick: with TCGplayer alone, Buy asks the server nothing.
  const preferred = useAffiliatePreferred(choosing);
  const totals = useMemo(() => storeTotals(lines, stores, prices), [lines, stores, prices]);
  const store = single ? singleCardStore(totals, priceOrder(stores, preferred)) : pickStore(totals, preferred);
  return { choosing, store, totals, totalUsd: knownTotal(totals.find((t) => t.store === store)), prices, loading };
}

/** A shopping list as its Buy prices it. */
export interface ListOffer {
  /** The list's lines as Buy takes them. */
  buyLines: BuyLine[];
  /** The store Buy opens on, whose prices the lines show. */
  store: AffiliateStore;
  /** The total Buy shows; null while Buy has none, never another store's in its place. */
  totalUsd: number | null;
  /** The date of the prices in `totalUsd`. */
  asOf: IsoDateTime | null;
  /** The copies `totalUsd` leaves out ("2 not in stock", "2 unpriced"); null when it leaves none out. */
  lacking: string | null;
}

/** What a list costs where its Buy opens, for the totals and lines shown around that Buy. */
export function useListOffer(list: ShoppingList | null): ListOffer {
  const buyLines = useMemo(() => (list ? cartLines(list) : NO_LINES), [list]);
  const { store, totals, totalUsd } = useCartOffer(buyLines);
  const own = totals.find((t) => t.store === store);
  if (store !== "tcgplayer") {
    return { buyLines, store, totalUsd, asOf: own?.asOf ?? null, lacking: own && own.missing > 0 ? `${own.missing} not in stock` : null };
  }
  // TCGplayer's prices are the cards' own estimates, which the list has totalled and dated.
  return {
    buyLines,
    store,
    totalUsd: list ? cartTotal(list) : 0,
    asOf: list?.asOf ?? null,
    lacking: list && list.unpriced > 0 ? `${list.unpriced} unpriced` : null,
  };
}
