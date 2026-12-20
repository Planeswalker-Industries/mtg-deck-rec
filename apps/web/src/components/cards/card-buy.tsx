"use client";

import { useMemo } from "react";
import type { CardId } from "@mtg/core/contract";
import type { BuyLine } from "@mtg/core/shop";
import { BuyButtons, BuyTotal, type BuyLabel } from "@/components/decks/buy-buttons";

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
 * A card page's own Buy (owner, 2026-12-20): one copy, the seal, with the store list on its chevron like every Buy.
 * TCGplayer opens the card's product page (`tcgplayerHref`, from the server). A client component, since a server page
 * can't hand Buy its label. The page's footer carries the affiliate disclosure.
 */
export function CardBuy({
  cardId,
  name,
  usd,
  tcgplayerHref,
}: {
  cardId: CardId;
  name: string;
  /** TCGplayer's (Scryfall's) price for the card; null when it has none. */
  usd: number | null;
  tcgplayerHref: string;
}) {
  const lines = useMemo((): BuyLine[] => [{ cardId, name, quantity: 1, usd }], [cardId, name, usd]);
  return <BuyButtons seal lines={lines} tcgplayerHref={tcgplayerHref} label={cardLabel} disclose={false} />;
}
