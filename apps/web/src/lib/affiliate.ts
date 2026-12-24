import type { AffiliateStore, PricedStore } from "@mtg/core/contract";
import {
  cardKingdomCarts,
  MAX_CART_URL_CHARS,
  manaPoolCarts,
  productUrl,
  refCode,
  searchUrl,
  splitIntoCarts,
  storeProductUrl,
  tcgplayerLink,
  trackingBase,
  type BuyPlacement,
  type CartLine,
} from "@mtg/core/shop";

// Store links. TCGplayer (Impact) leads every Buy; Mana Pool and Card Kingdom (2026-12-20) sit under it. The owner's
// tracking link and referral codes come from the environment, so the public repo carries none and each deploy turns
// them on or off. Without its tracking link, TCGplayer links go straight to TCGplayer; without its code, Mana Pool or
// Card Kingdom doesn't show. No script runs on our pages: each link carries its own credit. Links never decide which
// cards are suggested or how they rank.

/** The validated tracking link, or null when NEXT_PUBLIC_TCGPLAYER_AFFILIATE_URL is unset or malformed. */
export function affiliateBase(): string | null {
  return trackingBase(process.env.NEXT_PUBLIC_TCGPLAYER_AFFILIATE_URL);
}

/** Mana Pool's referral code (`ref`), or null when NEXT_PUBLIC_MANAPOOL_REF is unset or malformed. */
export function manaPoolRef(): string | null {
  return refCode(process.env.NEXT_PUBLIC_MANAPOOL_REF);
}

/** Card Kingdom's partner code (`partner`), or null when NEXT_PUBLIC_CARDKINGDOM_PARTNER is unset or malformed. */
export function cardKingdomPartner(): string | null {
  return refCode(process.env.NEXT_PUBLIC_CARDKINGDOM_PARTNER);
}

/** Whether any store link earns a commission on this deploy; the disclosure shows only then. */
export function affiliateOn(): boolean {
  return affiliateBase() !== null || manaPoolRef() !== null || cardKingdomPartner() !== null;
}

/** A TCGplayer page (product or search) as an outbound link from the placement it sits in. */
export function cardLink(target: string, placement: BuyPlacement): string {
  return tcgplayerLink(target, affiliateBase(), placement);
}

/**
 * One card on TCGplayer: its product page when the catalog knows the product, else a search for its name. Untracked: the
 * Buy it is handed to wraps it, with its placement (`cardLink`).
 */
export function tcgplayerCardPage(name: string, productId: number | null | undefined): string {
  return productId === null || productId === undefined ? searchUrl(name) : productUrl(productId);
}

/** Each store's name, as its Buy reads. */
export const STORE_NAMES: Record<AffiliateStore, string> = {
  tcgplayer: "TCGplayer",
  manapool: "Mana Pool",
  cardkingdom: "Card Kingdom",
};

/** A store's logo in the Buy list: its file under `public/stores/`, and whether it is drawn for a dark ground. */
export interface StoreLogo {
  src: string;
  /** A white logo (Card Kingdom's, made for its dark header) sits on espresso; the others on white. */
  onDark: boolean;
}

/**
 * Each store's logo for the Buy list, taken from the store's own site and approved by the owner (2026-12-20):
 * TCGplayer's primary logo, Mana Pool's cube, Card Kingdom's crown. Null shows a plain box, as the commander picker
 * does for a card with no art.
 */
export const STORE_LOGOS: Record<AffiliateStore, StoreLogo | null> = {
  tcgplayer: { src: "/stores/tcgplayer.svg", onDark: false },
  manapool: { src: "/stores/manapool.png", onDark: false },
  cardkingdom: { src: "/stores/cardkingdom.png", onDark: true },
};

/** The stores Buy offers on this deploy, in the dropdown's order: TCGplayer always, the others when their code is set. */
export function storesOn(): AffiliateStore[] {
  return ["tcgplayer", ...(manaPoolRef() ? (["manapool"] as const) : []), ...(cardKingdomPartner() ? (["cardkingdom"] as const) : [])];
}

/** A store's cart links for the lines, split so none is too long; empty for a store that is off. */
export function storeCarts(store: AffiliateStore, lines: readonly CartLine[], placement: BuyPlacement): string[] {
  if (store === "tcgplayer") return splitIntoCarts(lines, affiliateBase(), placement, MAX_CART_URL_CHARS);
  const code = store === "manapool" ? manaPoolRef() : cardKingdomPartner();
  if (!code) return [];
  return store === "manapool" ? manaPoolCarts(lines, code) : cardKingdomCarts(lines, code);
}

/**
 * A single card's product page at Mana Pool or Card Kingdom, credited to the owner's code (T156), or null when the store
 * is off or gave no page (Buy then sends the store's deck importer instead).
 */
export function storeProductLink(store: PricedStore, page: string | null | undefined): string | null {
  const code = store === "manapool" ? manaPoolRef() : cardKingdomPartner();
  return page && code ? storeProductUrl(store, page, code) : null;
}

/** Every outbound store link opens in a new tab and is marked as paid. */
export const OUTBOUND = { target: "_blank", rel: "sponsored noopener" } as const;
