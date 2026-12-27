"use client";

import { useEffect, useMemo, useSyncExternalStore } from "react";
import type { CardId, IsoDateTime, PricedStore, StorePrices } from "@mtg/core/contract";
import { MAX_DECK_ENTRIES, PRICED_STORES } from "@mtg/core/schemas";
import type { ListedPrices } from "@mtg/core/shop";
import { getApis } from "@/lib/api/client";

/**
 * Mana Pool's and Card Kingdom's prices for the cards in a cart (v55), fetched once per card per page load and shared
 * by every Buy on the page. A card a store lacks is remembered as lacking, so it isn't asked for again.
 */

/** A card's price at a store, and the product page of the printing at that price. */
interface HeldPrice {
  usd: number;
  url: string | null;
}

/** Per card, each store's price; a store missing from the inner map lacks the card. */
const cache = new Map<CardId, Map<PricedStore, HeldPrice>>();
const asOf = new Map<PricedStore, IsoDateTime | null>();
const pending = new Set<CardId>();
/** Cards whose last read failed; asked for again on the next request. */
const failed = new Set<CardId>();
const listeners = new Set<() => void>();
let version = 0;

function notify() {
  version++;
  for (const listener of listeners) listener();
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};
const snapshot = () => version;

/** Cards asked for since the last read went out, gathered so a page of grid buttons makes one request, not one each. */
const queued = new Set<CardId>();
let flushScheduled = false;

/**
 * Asks for the cards not yet held or on their way. Requests made in the same moment (every price button in a grid
 * mounts together) are gathered and sent as one read, a deck's worth at a time. A failed read is noted, so the list
 * stops saying it is checking; the cards are asked for again the next time a Buy that needs them mounts.
 */
function request(ids: readonly CardId[]) {
  for (const id of ids) if (!cache.has(id) && !pending.has(id)) queued.add(id);
  if (queued.size === 0 || flushScheduled) return;
  flushScheduled = true;
  // After this render's effects have all run, so every button that mounted with it is in the batch.
  setTimeout(flush, 0);
}

function flush() {
  flushScheduled = false;
  const missing = [...queued];
  queued.clear();
  for (let at = 0; at < missing.length; at += MAX_DECK_ENTRIES) {
    const batch = missing.slice(at, at + MAX_DECK_ENTRIES);
    for (const id of batch) {
      pending.add(id);
      failed.delete(id);
    }
    void getApis()
      .catalog.storePrices({ cardIds: batch })
      .then((result) => {
        for (const id of batch) pending.delete(id);
        if (!result.ok) {
          for (const id of batch) failed.add(id);
          notify();
          return;
        }
        for (const id of batch) cache.set(id, new Map());
        for (const store of result.data) {
          asOf.set(store.store, store.asOf);
          for (const { cardId, usd, url } of store.prices) cache.get(cardId)?.set(store.store, { usd, url });
        }
        notify();
      });
  }
}

export interface StorePricesState {
  /** Each store's prices for the cards, or null until every card's have arrived (or while a read has failed). */
  prices: StorePrices[] | null;
  /** True while a read is on its way; false once it has arrived or failed. */
  loading: boolean;
}

/**
 * Each store's prices for `ids`. Null until every card's have arrived, so a total never counts a card as missing while
 * it is on its way. `enabled` false asks for nothing: no store but TCGplayer is on.
 */
export function useStorePrices(ids: readonly CardId[], enabled: boolean): StorePricesState {
  const seen = useSyncExternalStore(subscribe, snapshot, snapshot);
  const key = enabled ? [...new Set(ids)].sort((a, b) => a - b).join(",") : "";
  useEffect(() => {
    if (key) request(key.split(",").map((id) => Number(id) as CardId));
  }, [key]);
  // Rebuilt only when the cards or the cache change, so the totals built on it hold between renders.
  return useMemo(() => {
    const cardIds = key ? key.split(",").map((id) => Number(id) as CardId) : [];
    if (cardIds.length === 0) return { prices: null, loading: false };
    if (cardIds.some((id) => !cache.has(id))) {
      return { prices: null, loading: cardIds.some((id) => pending.has(id) || !failed.has(id)) };
    }
    const prices = PRICED_STORES.map((store) => ({
      store,
      asOf: asOf.get(store) ?? null,
      prices: cardIds.flatMap((cardId) => {
        const held = cache.get(cardId)?.get(store);
        return held === undefined ? [] : [{ cardId, usd: held.usd, url: held.url }];
      }),
    }));
    return { prices, loading: false };
    // `seen` is the cache's version: a change to it is what makes the cached prices worth reading again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, seen]);
}

const NO_STORE_PRICES: ListedPrices = new Map();

/** One card's prices at the other stores, from what has arrived. */
function heldPrices(id: CardId): ListedPrices {
  const held = cache.get(id);
  if (!held) return NO_STORE_PRICES;
  const prices = new Map<PricedStore, { usd: number; asOf: IsoDateTime }>();
  for (const [store, { usd }] of held) {
    const listDate = asOf.get(store);
    if (listDate) prices.set(store, { usd, asOf: listDate });
  }
  return prices;
}

/**
 * The cards' prices at the other stores once they have arrived, for a handler that has to sum them before going on. A
 * card whose read failed has none.
 */
export function loadStorePrices(ids: readonly CardId[]): Promise<(id: CardId) => ListedPrices> {
  request(ids);
  const settled = () => ids.every((id) => !queued.has(id) && !pending.has(id) && (cache.has(id) || failed.has(id)));
  return new Promise((resolve) => {
    if (settled()) return resolve(heldPrices);
    const unsubscribe = subscribe(() => {
      if (!settled()) return;
      unsubscribe();
      resolve(heldPrices);
    });
  });
}

/**
 * Each card's prices at the other stores, for showing a price per card (owner, 2026-12-20): asks for `ids` like
 * `useStorePrices`, and returns a lookup that has nothing for a card until its prices arrive (it shows TCGplayer's
 * meanwhile). `enabled` false asks for nothing.
 */
export function useStorePriceLookup(ids: readonly CardId[], enabled: boolean): (id: CardId) => ListedPrices {
  const seen = useSyncExternalStore(subscribe, snapshot, snapshot);
  const key = enabled ? [...new Set(ids)].sort((a, b) => a - b).join(",") : "";
  useEffect(() => {
    if (key) request(key.split(",").map((id) => Number(id) as CardId));
  }, [key]);
  // A lookup that reads nothing stays the same one, so whatever is built on it isn't rebuilt as other prices arrive.
  const version = enabled ? seen : 0;
  return useMemo(() => {
    if (!enabled) return () => NO_STORE_PRICES;
    return (id: CardId) => heldPrices(id);
    // `version` is the cache's: a change to it is what makes the cached prices worth reading again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, version]);
}
