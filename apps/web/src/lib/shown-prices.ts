"use client";

import { useMemo } from "react";
import type { AffiliateStore, CardId, PriceEstimate } from "@mtg/core/contract";
import { priceOrder, shownPrice, type ShownPrice } from "@mtg/core/shop";
import { storesOn } from "@/lib/affiliate";
import { useBuyStore } from "@/lib/cart-store";
import { useAffiliatePreferred } from "@/lib/store-preference";
import { useStorePriceLookup } from "@/lib/store-prices";

/** A card as a price needs it: its id, and its own (TCGplayer, Scryfall's) estimate. */
export interface PricedCard {
  id: CardId;
  price: PriceEstimate | null | undefined;
}

/**
 * The price every card on the site shows (owner, 2026-12-20): the visitor's store's, TCGplayer's when they haven't
 * picked one, and for a card that store doesn't list, TCGplayer's, then the other stores'. Beside a cart's Buy it is the
 * store that Buy opens on (`BuyStore`, or `at` for a caller that renders the provider itself). Asks once for the cards
 * given (in the same batch as every other price on the page) and returns a lookup for any of them. With TCGplayer the
 * only store on, it is simply each card's own estimate. A display only: recommendations and budgets read TCGplayer's.
 */
export function useShownPrices(cards: readonly PricedCard[], at?: AffiliateStore | null): (card: PricedCard) => ShownPrice | null {
  // The stores are fixed for a deploy: their codes are inlined at build time.
  const stores = useMemo(() => storesOn(), []);
  const choosing = stores.length > 1;
  const preferred = useAffiliatePreferred(choosing);
  const around = useBuyStore();
  const store = at ?? around ?? preferred;
  const ids = useMemo(() => cards.map((card) => card.id), [cards]);
  const lookup = useStorePriceLookup(ids, choosing);
  const order = useMemo(() => priceOrder(stores, store), [stores, store]);
  return useMemo(() => (card: PricedCard) => shownPrice(order, card.price, lookup(card.id)), [order, lookup]);
}

/** One card's shown price (`useShownPrices` for a single card). */
export function useShownPrice(card: PricedCard | null | undefined): ShownPrice | null {
  const id = card?.id;
  const price = card?.price;
  const cards = useMemo((): PricedCard[] => (id === undefined ? [] : [{ id, price }]), [id, price]);
  const priceOf = useShownPrices(cards);
  return id === undefined ? null : priceOf({ id, price });
}
