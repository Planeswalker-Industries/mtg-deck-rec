"use client";

import { useMemo } from "react";
import type { CardId, PriceEstimate } from "@mtg/core/contract";
import { tcgplayerPriceOf } from "@mtg/core/shop";
import type { BuyLine, BuyPlacement } from "@mtg/core/shop";
import { BuyButtons, BuyTotal } from "@/components/decks/buy-buttons";
import { tcgplayerCardPage } from "@/lib/affiliate";
import { formatUsd, fromPrice } from "@/lib/format";
import { useShownPrice } from "@/lib/shown-prices";

/**
 * A card's price under it in a grid, as a small outline button that buys it: one copy at the store the visitor picked,
 * TCGplayer by default, the next store that lists it when that one doesn't, with the store list on its chevron like
 * every Buy (owner, 2026-12-20). TCGplayer opens the card's product page. With no price at any store, the plain "no
 * price" text instead. Sits outside the card's own pocket, which
 * is a link or enlarges the card (`PocketItem.footer`). A client component so a server page sends five props, not the
 * button's long class list once per card; the page carries the affiliate disclosure once, in its footer.
 */
export function PriceLink({
  cardId,
  name,
  price,
  productId,
  placement,
}: {
  cardId: CardId;
  name: string;
  price: PriceEstimate | null | undefined;
  productId: number | undefined;
  /** The grid's page, for the TCGplayer link. */
  placement: BuyPlacement;
}) {
  const lines = useMemo((): BuyLine[] => [{ cardId, name, quantity: 1, usd: tcgplayerPriceOf(price)?.usd ?? null }], [cardId, name, price]);
  // A card TCGplayer has no estimate for still shows (and buys at) a store that lists it.
  const shown = useShownPrice({ id: cardId, price });
  if (!shown) return <span className="font-mono text-muted-foreground">{fromPrice(price)}</span>;
  return (
    <BuyButtons
      compact
      single
      lines={lines}
      placement={placement}
      tcgplayerPage={tcgplayerCardPage(name, productId)}
      label={(_store, totalUsd) => <BuyTotal usd={totalUsd ?? shown.usd} />}
      linkName={(store, totalUsd) => `${formatUsd(totalUsd ?? shown.usd)} for ${name} on ${store}`}
      disclose={false}
      className="mt-1"
    />
  );
}
