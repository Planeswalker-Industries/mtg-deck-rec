"use client";

import { useMemo } from "react";
import type { AffiliateStore, CardId, PriceEstimate, PricedStore } from "@mtg/core/contract";
import { priceAt, priceFor, priceOrder, pricedStoreOf, storeOfPrice, type ShownPrice } from "@mtg/core/shop";
import { storesOn } from "@/lib/affiliate";
import { currentPreferred, useAffiliatePreferred } from "@/lib/store-preference";
import { loadStorePrices, useStorePriceLookup, useStorePrices } from "@/lib/store-prices";

/** A card as a price needs it: its id and its price, TCGplayer's or a store's carrying TCGplayer's. */
export interface PricedCard {
  id: CardId;
  price: PriceEstimate | null | undefined;
}

/**
 * The price every card on the site shows (owner, 2026-12-20): the visitor's store's, TCGplayer's when they haven't
 * picked one, and for a card that store doesn't list, TCGplayer's, then the other stores'. Asks once for the cards
 * given (in the same batch as every other price on the page) and returns a lookup for any of them. With TCGplayer the
 * only store on, it is simply each card's own estimate. What a card shows; sums and sorts read `usePricedCards`.
 * `store`: the store a cart's Buy opens on, for its lines, so they are priced where their total is.
 */
export function useShownPrices(cards: readonly PricedCard[], store?: AffiliateStore): (card: PricedCard) => ShownPrice | null {
  // The stores are fixed for a deploy: their codes are inlined at build time.
  const stores = useMemo(() => storesOn(), []);
  const choosing = stores.length > 1;
  const preferred = useAffiliatePreferred(choosing);
  const ids = useMemo(() => cards.map((card) => card.id), [cards]);
  const lookup = useStorePriceLookup(ids, choosing);
  const order = useMemo(() => priceOrder(stores, store ?? preferred), [stores, store, preferred]);
  return useMemo(
    () => (card: PricedCard) => {
      const price = priceFor(card.price, order, lookup(card.id));
      return price && { store: storeOfPrice(price), usd: price.usd, asOf: price.asOf };
    },
    [order, lookup],
  );
}

/** One card's shown price (`useShownPrices` for a single card). */
export function useShownPrice(card: PricedCard | null | undefined, store?: AffiliateStore): ShownPrice | null {
  const id = card?.id;
  const price = card?.price;
  const cards = useMemo((): PricedCard[] => (id === undefined ? [] : [{ id, price }]), [id, price]);
  const priceOf = useShownPrices(cards, store);
  return id === undefined ? null : priceOf({ id, price });
}

/**
 * The store recommendations are asked at (`RecContext.store`): the player's pick while it is on and isn't TCGplayer.
 */
export function useRequestStore(): PricedStore | undefined {
  const stores = useMemo(() => storesOn(), []);
  return pricedStoreOf(useAffiliatePreferred(stores.length > 1), stores);
}

/** The same for a handler, as of the moment it asks. */
export function requestStore(): PricedStore | undefined {
  const stores = storesOn();
  return stores.length > 1 ? pricedStoreOf(currentPreferred(), stores) : undefined;
}

export interface PricedCards {
  /** A card priced at the player's store: what a budget, a total or a price sort reads. */
  priceOf: <T extends PricedCard>(card: T) => T;
  /** False while the store's prices for these cards are on their way, or couldn't be read: nothing is summed then. */
  ready: boolean;
  /** True only while they are on their way: what has to wait for them before asking the server anything. */
  loading: boolean;
}

/**
 * The one rule (`priceAt`) for the cards the screen already holds. A card from a saved round, a deck's analysis or a
 * search carries TCGplayer's price or another day's store's, so whatever adds up, sorts or weighs cards against a
 * budget reads them through this. Without a pick it asks for nothing and leaves every card as it is.
 */
export function usePricedCards(cards: readonly PricedCard[]): PricedCards {
  const store = useRequestStore();
  const ids = useMemo(() => cards.map((card) => card.id), [cards]);
  const listed = useStorePriceLookup(ids, store !== undefined);
  const { prices, loading } = useStorePrices(ids, store !== undefined);
  const order = useMemo(() => priceOrder(storesOn(), store ?? null), [store]);
  const priceOf = useMemo(
    () =>
      <T extends PricedCard>(card: T): T =>
        priceAt(card, order, listed(card.id)),
    [order, listed],
  );
  const ready = store === undefined || prices !== null || cards.every((card) => card.price?.source === store);
  return { priceOf, ready, loading: !ready && loading };
}

/** `priceOf` for a handler that has to sum cards before it goes on: the store's prices are read first. */
export async function loadPriceOf(cards: readonly PricedCard[]): Promise<PricedCards["priceOf"]> {
  const store = requestStore();
  const order = priceOrder(storesOn(), store ?? null);
  const listed = store ? await loadStorePrices(cards.map((card) => card.id)) : () => new Map();
  return <T extends PricedCard>(card: T): T => priceAt(card, order, listed(card.id));
}
