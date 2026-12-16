"use client";

import { createContext, useContext, useMemo, type ReactNode } from "react";
import { cardAsPrinting, type CardPrinting } from "@mtg/core/collection";
import type { CardId, CardSummary } from "@mtg/core/contract";

/** The printing each card shows inside a `CardPrintings` scope: its art, and who painted it when known. */
export type CardPrintingMap = ReadonlyMap<CardId, CardPrinting>;

const NO_PRINTINGS: CardPrintingMap = new Map();

const CardPrintingsContext = createContext<CardPrintingMap>(NO_PRINTINGS);

/**
 * The printings cards show below it (v51): the printing a decklist line names, or the one the player's collection
 * shows. Every card image component reads it through `useShownCard`, so the deck tool and a build show the player's
 * own art without each list rewriting its cards. Outside a scope cards show their default art.
 */
export function CardPrintings({ printings, children }: { printings: CardPrintingMap; children: ReactNode }) {
  return <CardPrintingsContext.Provider value={printings}>{children}</CardPrintingsContext.Provider>;
}

/** The card as one of its printings shows it (`cardAsPrinting`). */
export const showPrinting = cardAsPrinting;

/** The printings of the scope this component sits in. */
export function useCardPrintings(): CardPrintingMap {
  return useContext(CardPrintingsContext);
}

/** The card as the scope shows it: unchanged outside a scope, or for a card the scope names no printing for. */
export function useShownCard(card: CardSummary): CardSummary {
  const printings = useCardPrintings();
  const printing = printings.get(card.id);
  return useMemo(() => showPrinting(card, printing), [card, printing]);
}
