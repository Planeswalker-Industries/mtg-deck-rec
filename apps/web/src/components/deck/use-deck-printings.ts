"use client";

import { useMemo } from "react";
import type { CardId } from "@mtg/core/contract";
import type { ListedPrinting } from "@mtg/core/journey";
import type { CardPrintingMap } from "@/components/cards/card-printings";
import type { CollectionSource } from "@/components/collection/use-collection-source";
import { useCollectionPrintings } from "@/components/collection/use-collection-view";

/**
 * The printing each card shows in the deck tool (v51): the one its decklist line names, else the one the player's
 * collection shows, else none (the default art). The same order a save stores.
 */
export function useDeckPrintings(source: CollectionSource, listed: ReadonlyMap<CardId, ListedPrinting>): CardPrintingMap {
  const also = useMemo(() => [...listed.values()].map((p) => p.printingId), [listed]);
  const collection = useCollectionPrintings(source, also);
  return useMemo(() => {
    const printings = new Map(collection.shown);
    for (const [cardId, p] of listed) printings.set(cardId, { printingId: p.printingId, artist: collection.artistOf(p.printingId) });
    return printings;
  }, [collection, listed]);
}
