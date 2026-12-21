// The two stores' published price lists, read into one price per printing (Scryfall card id → US dollars and the
// printing's product page there): the lowest in-stock, non-foil price of that printing. Pure, so the worker only
// downloads and stores. A list whose shape changes counts its unreadable rows as malformed rather than throwing, so the
// sync's sanity gate decides.
//
// Card Kingdom (`api.cardkingdom.com/api/pricelist`, about 8 MB, hourly): `{ meta, data: [{ scryfall_id, is_foil,
// price_retail, qty_retail, url, … }] }`, one row per SKU; prices and the foil flag are strings, `url` a path on its
// site (`mtg/4th-edition/abomination`; a foil's ends `-foil`).
// Mana Pool (`manapool.com/api/v1/prices/singles`, about 11 MB): `{ meta: { as_of }, data: [{ scryfall_id,
// price_cents, is_oversized, promo_types, url, … }] }`, only in-stock singles; `price_cents` is the lowest non-foil copy in
// any condition, buyer fee included, null when only foils are in stock; `url` the printing's page on Mana Pool.
//
// A product page that isn't one of the store's own (`storeProductPage`) is dropped, not counted as malformed: the price
// still totals a cart, and a single card's Buy falls back to the store's deck importer.

import { storeProductPage } from '../shop/stores';

/** Cents in a dollar: Mana Pool prices in cents. */
const CENTS_PER_USD = 100;
/** Mana Pool marks a thick display card with this promo type; it is not the card a deck plays. */
const THICK_PROMO = 'thick';
/** A Scryfall card id. */
const SCRYFALL_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A printing's lowest in-stock non-foil price at a store, and the page that sells it (null when the list gave none). */
export interface StorePrintingPrice {
  usd: number;
  url: string | null;
}

export interface StorePriceList {
  /** Lowest in-stock non-foil price per printing, in dollars, with its product page. */
  prices: Map<string, StorePrintingPrice>;
  /** Rows in the list. */
  rows: number;
  /** Rows that couldn't be read (no Scryfall id, a price that isn't a number). */
  malformed: number;
  /** When the store says the list was made; null when it doesn't. */
  asOf: string | null;
}

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

/** Keeps the lower price; between equal prices, the one with a page (else the first seen), so a re-read keeps the same. */
function keepLowest(prices: Map<string, StorePrintingPrice>, id: string, usd: number, url: string | null): void {
  const held = prices.get(id);
  if (held === undefined || usd < held.usd || (usd === held.usd && held.url === null && url !== null)) prices.set(id, { usd, url });
}

function rowsOf(json: unknown): unknown[] {
  const data = record(json)?.data;
  return Array.isArray(data) ? data : [];
}

function isoOrNull(value: unknown): string | null {
  if (typeof value !== 'string' || value === '') return null;
  const time = Date.parse(value);
  return Number.isNaN(time) ? null : new Date(time).toISOString();
}

/** Card Kingdom's price list: non-foil SKUs with retail stock, the lowest per printing. */
export function cardKingdomPriceList(json: unknown): StorePriceList {
  const rows = rowsOf(json);
  const prices = new Map<string, StorePrintingPrice>();
  let malformed = 0;
  for (const raw of rows) {
    const row = record(raw);
    const id = row?.scryfall_id;
    const usd = Number(row?.price_retail);
    const stock = Number(row?.qty_retail);
    // A SKU with no Scryfall id (about 0.4% of the list: sealed odds and ends, tokens) is not a card we sell; leaving
    // it out here keeps the sanity gate's unreadable share for rows of the wrong shape.
    if (row && (id === null || id === undefined || id === '')) continue;
    if (!row || typeof id !== 'string' || !SCRYFALL_ID.test(id) || !Number.isFinite(usd) || usd < 0 || !Number.isFinite(stock)) {
      malformed++;
      continue;
    }
    // The flag is a string in the list ("false"); a boolean would mean the same. A zero price (an empty field reads as
    // 0) is no price: it would otherwise win every "lowest total".
    const foil = row.is_foil === true || row.is_foil === 'true';
    if (foil || stock <= 0 || usd === 0) continue;
    keepLowest(prices, id.toLowerCase(), usd, storeProductPage('cardkingdom', row.url));
  }
  return { prices, rows: rows.length, malformed, asOf: null };
}

/** Mana Pool's singles export: printings with a non-foil copy for sale, oversized and thick display cards left out. */
export function manaPoolPriceList(json: unknown): StorePriceList {
  const rows = rowsOf(json);
  const prices = new Map<string, StorePrintingPrice>();
  let malformed = 0;
  for (const raw of rows) {
    const row = record(raw);
    const id = row?.scryfall_id;
    const cents = row?.price_cents;
    // A double-faced token has no single Scryfall id; it is never a deck's card either.
    if (row && id === null) continue;
    if (!row || typeof id !== 'string' || !SCRYFALL_ID.test(id) || (cents !== null && (typeof cents !== 'number' || cents < 0))) {
      malformed++;
      continue;
    }
    const promos = Array.isArray(row.promo_types) ? row.promo_types : [];
    // A zero price is no price, as on Card Kingdom's list: it would win every "lowest total".
    if (cents === null || cents === 0 || row.is_oversized === true || promos.includes(THICK_PROMO)) continue;
    keepLowest(prices, id.toLowerCase(), Math.round(cents) / CENTS_PER_USD, storeProductPage('manapool', row.url));
  }
  return { prices, rows: rows.length, malformed, asOf: isoOrNull(record(record(json)?.meta)?.as_of) };
}
