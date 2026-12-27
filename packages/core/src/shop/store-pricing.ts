import type { AffiliateStore, CardSummary, IsoDateTime, PriceEstimate, PricedStore, RecContext } from '../contract';
import type { RankCard, SwapCardFacts, SwapRankCandidate, SwapRankCard, SwapRankPool } from '../scoring/rank';
import { shownPrice } from './store-offers';

/**
 * The one rule that prices a card at the player's store (owner, 2026-12-26: every price reflects the chosen store).
 * The server applies it to a request's cards, and the browser to the cards it already holds, so budgets, spend, totals
 * and sorts read `price` and need no rule of their own. TCGplayer's price travels inside a store's price
 * (`PriceEstimate.tcgplayer`), so applying the rule again, or for another store, always starts from the same numbers.
 */

/** A card's price on a store's own list. */
export interface ListedPrice {
  usd: number;
  asOf: IsoDateTime;
}

/** One card's prices at the stores other than TCGplayer. */
export type ListedPrices = ReadonlyMap<PricedStore, ListedPrice>;

/** TCGplayer's (Scryfall's) price of a card, whichever store's `price` is. */
export function tcgplayerPriceOf(price: PriceEstimate | null | undefined): PriceEstimate | null {
  if (!price) return null;
  return price.source === 'scryfall' ? price : (price.tcgplayer ?? null);
}

/** The store a price is from. */
export const storeOfPrice = (price: PriceEstimate | null | undefined): AffiliateStore =>
  !price || price.source === 'scryfall' ? 'tcgplayer' : price.source;

/**
 * A card's price under `order` (`priceOrder`): the first of those stores that prices it, else null. `listed` are the
 * prices known for the card at the other stores; a store price the card already carries counts where `listed` lacks its
 * store. The price passed in comes back when it is already the answer.
 */
export function priceFor(
  price: PriceEstimate | null | undefined,
  order: readonly AffiliateStore[],
  listed: ListedPrices,
): PriceEstimate | null {
  const tcgplayer = tcgplayerPriceOf(price);
  const carried = price && price.source !== 'scryfall' && !listed.has(price.source) ? price : null;
  const shown = shownPrice(order, tcgplayer, carried ? new Map(listed).set(storeOfPrice(carried) as PricedStore, carried) : listed);
  if (!shown || shown.store === 'tcgplayer') return tcgplayer;
  if (price && price.source === shown.store && price.usd === shown.usd && price.asOf === shown.asOf) return price;
  // Stores list the lowest non-foil printing.
  return { usd: shown.usd, finish: 'nonfoil', asOf: shown.asOf, source: shown.store, tcgplayer };
}

/** A card priced by `priceFor`; the card itself when its price doesn't change. */
export function priceAt<T extends { price?: PriceEstimate | null | undefined }>(
  card: T,
  order: readonly AffiliateStore[],
  listed: ListedPrices,
): T {
  const price = priceFor(card.price, order, listed);
  return price === (card.price ?? null) ? card : { ...card, price };
}

/** The store a request names: the player's pick while it is on and isn't TCGplayer, which needs no naming. */
export function pricedStoreOf(preferred: AffiliateStore | null, on: readonly AffiliateStore[]): PricedStore | undefined {
  return preferred !== null && preferred !== 'tcgplayer' && on.includes(preferred) ? preferred : undefined;
}

/** A context naming `store`, or none; the context itself when it already does. */
export function withStore<T extends RecContext>(context: T, store: PricedStore | undefined): T {
  if (context.store === store) return context;
  const next: T = { ...context };
  if (store === undefined) delete next.store;
  else next.store = store;
  return next;
}

/** One store's whole price list, as the server holds it. */
export interface StorePriceMap {
  asOf: IsoDateTime;
  usd: ReadonlyMap<number, number>;
}

const CENTS_PER_USD = 100;

/**
 * `serving_store_price_map`'s one row, `{as_of, ids, cents}` with a price per id, or null when it is not one or the
 * store has never synced.
 */
export function parseStorePriceMap(raw: unknown): StorePriceMap | null {
  const value = raw as { as_of?: unknown; ids?: unknown; cents?: unknown } | null;
  if (!value || typeof value.as_of !== 'string' || !Array.isArray(value.ids) || !Array.isArray(value.cents)) return null;
  const { ids, cents } = value as { ids: unknown[]; cents: unknown[] };
  if (ids.length !== cents.length) return null;
  const usd = new Map<number, number>();
  for (let i = 0; i < ids.length; i++) {
    const id = ids[i];
    const price = cents[i];
    if (typeof id !== 'number' || typeof price !== 'number') return null;
    usd.set(id, price / CENTS_PER_USD);
  }
  return { asOf: value.as_of, usd };
}

/** What a request's cards are priced by. Everything it returns is a copy where a price changes: cached rows stay theirs. */
export interface Pricing {
  card: (card: CardSummary) => CardSummary;
  rank: (card: RankCard) => RankCard;
  ranks: <K>(cards: ReadonlyMap<K, RankCard>) => Map<K, RankCard>;
  pool: <C extends SwapRankCandidate>(pool: SwapRankPool<C>) => SwapRankPool<C>;
}

/** No store picked: every card keeps the price it was read with. */
export const TCGPLAYER_PRICING: Pricing = {
  card: (card) => card,
  rank: (card) => card,
  ranks: <K>(cards: ReadonlyMap<K, RankCard>) => cards as Map<K, RankCard>,
  pool: (pool) => pool,
};

/** A request's cards at `store`: its price where it lists the card, TCGplayer's where it doesn't. */
export function storePricing(store: PricedStore, map: StorePriceMap): Pricing {
  const order: readonly AffiliateStore[] = [store, 'tcgplayer'];
  const card = <S extends SwapCardFacts>(summary: S): S => {
    const usd = map.usd.get(summary.id);
    return priceAt(summary, order, new Map(usd === undefined ? [] : [[store, { usd, asOf: map.asOf }]]));
  };
  const rank = <C extends SwapRankCard>(ranked: C): C => {
    const summary = card(ranked.summary);
    return summary === ranked.summary ? ranked : { ...ranked, summary };
  };
  return {
    card,
    rank,
    ranks: <K>(cards: ReadonlyMap<K, RankCard>) => new Map([...cards].map(([key, value]) => [key, rank(value)])),
    pool: (pool) => ({
      ...pool,
      target: rank(pool.target),
      candidates: pool.candidates.map((candidate) => ({ ...candidate, card: rank(candidate.card) })),
    }),
  };
}
