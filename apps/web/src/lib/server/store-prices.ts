import type { AffiliateStore, CardId, PricedStore, StorePrices } from "@mtg/core/contract";
import { AFFILIATE_STORES } from "@mtg/core/schemas";
import { storeProductPage } from "@mtg/core/shop";
import type { createAuthClient } from "./auth";
import type { PublicClient } from "./supabase";

type AuthClient = Awaited<ReturnType<typeof createAuthClient>>;

// Store prices and the visitor's store (v55): what the Buy dropdown totals a cart with, and the store it opens on.

const PRICED_STORES: readonly PricedStore[] = ["manapool", "cardkingdom"];

const isStore = (value: unknown): value is AffiliateStore => (AFFILIATE_STORES as readonly unknown[]).includes(value);

/** One store's entry from `serving_store_prices`, checked, or null when it is not one. A page not on the store's own site is dropped. */
function toStorePrices(raw: unknown): StorePrices | null {
  const row = raw as { store?: unknown; asOf?: unknown; prices?: unknown } | null;
  if (!row || !(PRICED_STORES as readonly unknown[]).includes(row.store)) return null;
  const store = row.store as PricedStore;
  const prices = Array.isArray(row.prices)
    ? row.prices.flatMap((p: { cardId?: unknown; usd?: unknown; url?: unknown }) =>
        typeof p.cardId === "number" && Number.isFinite(Number(p.usd))
          ? [{ cardId: p.cardId as CardId, usd: Number(p.usd), url: storeProductPage(store, p.url) }]
          : [],
      )
    : [];
  return { store, asOf: typeof row.asOf === "string" ? row.asOf : null, prices };
}

/** Mana Pool's and Card Kingdom's prices for these cards, in one read. */
export async function fetchStorePrices(db: PublicClient, cardIds: readonly CardId[]): Promise<StorePrices[]> {
  const { data, error } = await db.rpc("serving_store_prices", { p_card_ids: [...cardIds] });
  if (error) throw new Error(`Loading store prices failed: ${error.message}`);
  const stores = (data as { stores?: unknown } | null)?.stores;
  return Array.isArray(stores) ? stores.flatMap((s) => toStorePrices(s) ?? []) : [];
}

/** The signed-in visitor's store, or null when they haven't picked one. */
export async function accountAffiliatePreferred(db: AuthClient): Promise<AffiliateStore | null> {
  const { data, error } = await db.rpc("my_affiliate_preferred");
  if (error) throw new Error(`Loading the store you picked failed: ${error.message}`);
  return isStore(data) ? data : null;
}

/** Remembers the store the signed-in visitor picked. */
export async function setAccountAffiliatePreferred(db: AuthClient, store: AffiliateStore): Promise<void> {
  const { error } = await db.rpc("set_my_affiliate_preferred", { p_store: store });
  if (error) throw new Error(`Saving the store you picked failed: ${error.message}`);
}
