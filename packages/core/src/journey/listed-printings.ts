import type { CardId, DeckInput, DeckPrinting, PrintingId, ResolvedLine } from '../contract';

/** A printing a decklist line names (v51): its id, and the set code and collector number that wrote it. */
export interface ListedPrinting {
  printingId: PrintingId;
  setCode: string;
  collectorNumber: string;
}

/**
 * The printings a parsed decklist names, by card: the first line naming one wins. Lines the parser resolved without a
 * printing (a set code alone, a printing of another card) name none.
 */
export function listedPrintings(lines: readonly ResolvedLine[]): Map<CardId, ListedPrinting> {
  const listed = new Map<CardId, ListedPrinting>();
  for (const { line, resolution } of lines) {
    if (resolution.status !== 'resolved' || !resolution.printingId || !line.setCode || !line.collectorNumber) continue;
    if (listed.has(resolution.card.id)) continue;
    listed.set(resolution.card.id, { printingId: resolution.printingId, setCode: line.setCode, collectorNumber: line.collectorNumber });
  }
  return listed;
}

/** The listed printings of the cards a deck still holds, as `saveDeck` takes them. */
export function deckPrintings(deck: DeckInput, listed: ReadonlyMap<CardId, ListedPrinting>): DeckPrinting[] {
  const ids = new Set<CardId>([...deck.commanders, ...deck.cards.map((c) => c.cardId)]);
  return [...listed].filter(([cardId]) => ids.has(cardId)).map(([cardId, p]) => ({ cardId, printingId: p.printingId }));
}
