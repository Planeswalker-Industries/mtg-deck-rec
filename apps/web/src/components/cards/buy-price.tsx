"use client";

import type { AffiliateStore, CardId, PriceEstimate } from "@mtg/core/contract";
import { storeOfPrice } from "@mtg/core/shop";
import { cn } from "cn";
import { Tip } from "@/components/ui/tip";
import { STORE_NAMES } from "@/lib/affiliate";
import { TIP_TEXT } from "@/lib/constants";
import { formatAsOf, formatUsd } from "@/lib/format";
import { useShownPrice } from "@/lib/shown-prices";

/**
 * One card's price as "$4.29": no "~", which reads as a minus in DM Mono (owner, 2026-11-18). With `cardId` it is the
 * price the card shows everywhere (owner, 2026-12-20): the visitor's store's, TCGplayer's by default, another store's
 * when that one doesn't list the card. A white dotted underline marks it as an estimate, and a tap or click opens the
 * store and its as-of date. `interactive={false}` where the price sits inside something pressable (a pocket that adds
 * its card): plain text, no underline, the date said elsewhere. `lower` writes "no price" for mid-sentence use.
 */
export function PriceTag({
  price,
  cardId,
  store: cartStore,
  className,
  interactive = true,
  lower = false,
}: {
  /** The card's price as it holds it. */
  price: PriceEstimate | null | undefined;
  /** The card, so its shown price can come from the visitor's store. */
  cardId?: CardId;
  /** The store its cart's Buy opens on, for a line of a cart; else the visitor's. */
  store?: AffiliateStore;
  className?: string;
  interactive?: boolean;
  lower?: boolean;
}) {
  const shown = useShownPrice(cardId === undefined ? null : { id: cardId, price }, cartStore);
  const usd = cardId === undefined ? price?.usd : shown?.usd;
  const asOf = cardId === undefined ? price?.asOf : shown?.asOf;
  const store = cardId === undefined ? storeOfPrice(price) : (shown?.store ?? "tcgplayer");
  if (usd === undefined || asOf === undefined) {
    return <span className={cn("font-mono", className)}>{lower ? "no price" : "No price"}</span>;
  }
  if (!interactive) return <span className={cn("font-mono", className)}>{formatUsd(usd)}</span>;
  const source = store === "tcgplayer" ? "Estimated price" : `${STORE_NAMES[store]} price`;
  return (
    <Tip content={`${source}, ${formatAsOf(asOf)}`} className={cn("font-mono", TIP_TEXT, className)}>
      {formatUsd(usd)}
      <span className="sr-only">, {store === "tcgplayer" ? "estimated price" : source}</span>
    </Tip>
  );
}

/**
 * The price of a card the round suggests buying, centred under its art (Swap): a step larger than the facts beside it
 * so it gets noticed, never larger than the card's name.
 */
export function BuyPrice({ price, cardId, className }: { price: PriceEstimate | null | undefined; cardId?: CardId; className?: string }) {
  // Muted only when no store prices the card: one TCGplayer doesn't estimate may still have a store's price.
  const shown = useShownPrice(cardId === undefined ? null : { id: cardId, price });
  const priced = cardId === undefined ? Boolean(price) : shown !== null;
  return (
    <p className={cn("text-center text-sm", className)}>
      <PriceTag price={price} cardId={cardId} className={priced ? "text-foreground" : "text-muted-foreground"} />
    </p>
  );
}
