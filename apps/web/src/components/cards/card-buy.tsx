"use client";

import { useMemo } from "react";
import type { CardId, PriceEstimate } from "@mtg/core/contract";
import { tcgplayerPriceOf } from "@mtg/core/shop";
import type { BuyLine } from "@mtg/core/shop";
import { AffiliateNote } from "@/components/decks/affiliate-note";
import { BuyButtons, BuyTotal, type BuyLabel } from "@/components/decks/buy-buttons";
import { asOfSuffix, fromPrice } from "@/lib/format";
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
 * A card page's own Buy (owner, 2026-12-20): one copy, the seal (outlined where Build is the page's seal), with the
 * store list on its chevron like every Buy. It
 * opens on the store the card's price comes from everywhere (the visitor's, TCGplayer by default, the next that lists
 * the card), and that price's date sits beside it; with no price at any store, "No price". TCGplayer opens the card's product page (`tcgplayerPage`, from the
 * server). A client component, since a server page can't hand Buy its label. "Support the site" sits under the
 * pair, so the date stays level with the seal.
 */
export function CardBuy({
  cardId,
  name,
  price,
  tcgplayerPage,
  outline = false,
}: {
  cardId: CardId;
  name: string;
  /** TCGplayer's (Scryfall's) estimate for the card; null when it has none (a store may still list it). */
  price: PriceEstimate | null;
  tcgplayerPage: string;
  /** Outlined rather than the seal: on the page of a card that can lead a deck, Build is the page's one seal. */
  outline?: boolean;
}) {
  const lines = useMemo((): BuyLine[] => [{ cardId, name, quantity: 1, usd: tcgplayerPriceOf(price)?.usd ?? null }], [cardId, name, price]);
  const shown = useShownPrice({ id: cardId, price });
  if (!shown) return <span className="font-mono">{fromPrice(price)}</span>;
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <div className="flex flex-wrap items-center gap-2">
        <BuyButtons
          seal={!outline}
          outline={outline}
          single
          placement="cardPage"
          lines={lines}
          tcgplayerPage={tcgplayerPage}
          label={cardLabel}
          disclose={false}
        />
        <span className="font-mono text-muted-foreground">{asOfSuffix(shown.asOf)}</span>
      </div>
      <AffiliateNote />
    </div>
  );
}
