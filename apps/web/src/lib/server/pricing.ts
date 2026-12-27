import type { PricedStore } from "@mtg/core/contract";
import { parseStorePriceMap, storePricing, TCGPLAYER_PRICING, type Pricing, type StorePriceMap } from "@mtg/core/shop";
import { cachedConfig } from "./config-cache";
import { logError } from "./error-log";
import type { PublicClient } from "./supabase";

/*
 * What a request prices its cards at (v64): the player's store, or TCGplayer's numbers as read. A store's whole price
 * list is read once per instance and kept, so the read goes out with the request's others rather than ahead of them,
 * whatever cards the request turns out to need. Keep `next/cache` out of this file: scripts run it outside Next.js.
 */

/** How long one instance reuses a store's list: as long as the edge keeps a cart's prices (api/cards/store-prices). */
const PRICE_MAP_TTL_MS = 10 * 60 * 1000;
/** How long after a failed read before the list is asked for again, so an outage is one warning a minute, not one a request. */
const FAILED_READ_WAIT_MS = 60 * 1000;
const failedAt = new Map<PricedStore, number>();

async function readStorePriceMap(db: PublicClient, store: PricedStore): Promise<StorePriceMap | null> {
  // One row holding the whole list, so the API's row cap can't cut it.
  const { data, error } = await db.rpc("serving_store_price_map", { p_store: store });
  if (error) throw new Error(`Loading ${store} prices failed: ${error.message}`);
  return parseStorePriceMap(data?.[0]);
}

/**
 * The store's price per card; null when it has never synced, or the read failed. A failed read opens one warning,
 * however many requests shared it, and the list is left alone for a minute.
 */
export async function loadStorePriceMap(db: PublicClient, store: PricedStore): Promise<StorePriceMap | null> {
  if (Date.now() - (failedAt.get(store) ?? Number.NEGATIVE_INFINITY) < FAILED_READ_WAIT_MS) return null;
  const read = () =>
    readStorePriceMap(db, store).catch((error: unknown) => {
      failedAt.set(store, Date.now());
      logError({ area: "recs.storePrices", error, level: "warning", context: { store } });
      throw error;
    });
  return cachedConfig(`store_price_map:${store}`, read, PRICE_MAP_TTL_MS).catch(() => null);
}

/** A request's pricing. Without a store it reads nothing; without the store's list it answers at TCGplayer's prices. */
export async function loadPricing(db: PublicClient, store: PricedStore | undefined): Promise<Pricing> {
  if (!store) return TCGPLAYER_PRICING;
  const map = await loadStorePriceMap(db, store);
  return map ? storePricing(store, map) : TCGPLAYER_PRICING;
}
