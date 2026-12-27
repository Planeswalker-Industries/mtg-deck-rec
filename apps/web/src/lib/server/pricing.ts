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

async function readStorePriceMap(db: PublicClient, store: PricedStore): Promise<StorePriceMap | null> {
  // One row holding the whole list, so the API's row cap can't cut it.
  const { data, error } = await db.rpc("serving_store_price_map", { p_store: store });
  if (error) throw new Error(`Loading ${store} prices failed: ${error.message}`);
  return parseStorePriceMap(data?.[0]);
}

/**
 * The store's price per card; null when it has never synced, or the read failed, which opens a warning and isn't kept,
 * so the next request reads again.
 */
export async function loadStorePriceMap(db: PublicClient, store: PricedStore): Promise<StorePriceMap | null> {
  try {
    return await cachedConfig(`store_price_map:${store}`, () => readStorePriceMap(db, store), PRICE_MAP_TTL_MS);
  } catch (error) {
    logError({ area: "recs.storePrices", error, level: "warning", context: { store } });
    return null;
  }
}

/** A request's pricing. Without a store it reads nothing; without the store's list it answers at TCGplayer's prices. */
export async function loadPricing(db: PublicClient, store: PricedStore | undefined): Promise<Pricing> {
  if (!store) return TCGPLAYER_PRICING;
  const map = await loadStorePriceMap(db, store);
  return map ? storePricing(store, map) : TCGPLAYER_PRICING;
}
