"use client";

import { useMemo } from "react";
import type { CardId, PriceEstimate } from "@mtg/core/contract";
import type { BuyLine } from "@mtg/core/shop";
import { BuyButtons, BuyTotal, type BuyLabel } from "@/components/decks/buy-buttons";
import { asOfSuffix } from "@/lib/format";
import { useShownPrice } from "@/lib/shown-prices";

/** "$1.17 on TCGplayer": the price at the store the seal opens, as the saved deck's seal reads. */
const cardLabel: BuyLabel = (store, totalUsd) =>
  totalUsd === null ? (
    `Buy on ${store}`
  ) : (
    <>
      <BuyTotal usd={totalUsd} /> on {store}
    </>
  );

/**
 * A card page's own Buy (owner, 2026-12-20): one copy, the seal, with the store list on its chevron like every Buy. It
 * opens on the store the card's price comes from everywhere (the visitor's, TCGplayer by default, the next that lists
 * the card), and that price's date sits beside it. TCGplayer opens the card's product page (`tcgplayerHref`, from the
 * server). A client component, since a server page can't hand Buy its label. The page's footer carries the affiliate
 * disclosure.
 */
export function CardBuy({
  cardId,
  name,
  price,
  tcgplayerHref,
}: {
  cardId: CardId;
  name: string;
  /** TCGplayer's (Scryfall's) estimate for the card. */
  price: PriceEstimate;
  tcgplayerHref: string;
}) {
  const lines = useMemo((): BuyLine[] => [{ cardId, name, quantity: 1, usd: price.usd }], [cardId, name, price]);
  const shown = useShownPrice({ id: cardId, price });
  return (
    <>
      <BuyButtons seal single lines={lines} tcgplayerHref={tcgplayerHref} label={cardLabel} disclose={false} />
      <span className="font-mono text-muted-foreground">{asOfSuffix(shown?.asOf ?? price.asOf)}</span>
    </>
  );
}
