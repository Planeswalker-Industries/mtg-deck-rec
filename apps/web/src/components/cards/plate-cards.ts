import type { CardSummary } from "@mtg/core/contract";

/** The commander(s), then the companion beside them (T126): the cards that share a deck's plate, in order. */
export const plateCards = (commanders: readonly CardSummary[], companion?: CardSummary | null): readonly CardSummary[] =>
  companion ? [...commanders, companion] : commanders;
