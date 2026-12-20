"use client";

import { useMemo } from "react";
import type { CardId, PriceEstimate } from "@mtg/core/contract";
import type { BuyLine } from "@mtg/core/shop";
import { BuyButtons, BuyTotal } from "@/components/decks/buy-buttons";
import { cardBuyLink } from "@/lib/affiliate";
import { formatUsd, fromPrice } from "@/lib/format";

/**
 * A card's price under it in a grid, as a small outline button that buys it: one copy at the store the visitor picked,
 * TCGplayer by default, the next store that lists it when that one doesn't, with the store list on its chevron like
 * every Buy (owner, 2026-12-20). TCGplayer opens the
 * card's product page. Without a price, the plain "no price" text instead. Sits outside the card's own pocket, which
 * is a link or enlarges the card (`PocketItem.footer`). A client component so a server page sends four props, not the
 * button's long class list once per card; the page carries the affiliate disclosure once, in its footer.
 */
export function PriceLink({
  cardId,
  name,
  price,
  productId,
}: {
  cardId: CardId;
  name: string;
  price: PriceEstimate | null | undefined;
  productId: number | undefined;
}) {
  const lines = useMemo((): BuyLine[] => [{ cardId, name, quantity: 1, usd: price?.usd ?? null }], [cardId, name, price]);
  if (!price) return <span className="font-mono text-muted-foreground">{fromPrice(price)}</span>;
  return (
    <BuyButtons
      compact
      single
      lines={lines}
      tcgplayerHref={cardBuyLink(name, productId)}
      label={(_store, totalUsd) => (totalUsd === null ? fromPrice(price) : <BuyTotal usd={totalUsd} />)}
      linkName={(store, totalUsd) => `${totalUsd === null ? fromPrice(price) : formatUsd(totalUsd)} for ${name} on ${store}`}
      disclose={false}
      className="mt-1"
    />
  );
}
