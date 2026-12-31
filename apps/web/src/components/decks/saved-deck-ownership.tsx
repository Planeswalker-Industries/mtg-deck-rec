"use client";

import { createContext, useContext, useMemo, type ReactNode } from "react";
import type { CardId, CardSummary, DeckId, DeckInput } from "@mtg/core/contract";
import { missingFromCoverage, type ShoppingLine } from "@mtg/core/shop";
import { useCollectionSource, type CollectionSource } from "@/components/collection/use-collection-source";
import { useDeckCoverage } from "@/components/deck/use-deck-coverage";

/** What the viewer's collection says about a saved deck, read once for the header and the shopping list. */
interface SavedDeckOwnership {
  source: CollectionSource;
  /** The collection is being checked, for the first time or again. */
  refreshing: boolean;
  /** The commanders, the companion and the 99, as shopping lines. */
  entries: readonly ShoppingLine[];
  /** Copies the collection doesn't supply: `undefined` while checking, `null` without a collection (or a failed read). */
  missing: ReadonlyMap<CardId, number> | null | undefined;
  /** The viewer's collection holds every card: the header's seal is Assemble, and there is nothing to buy. */
  complete: boolean;
}

const Ownership = createContext<SavedDeckOwnership | null>(null);

/**
 * Reads the viewer's collection against a saved deck once, for the page's header (Assemble as its seal when every card
 * is owned) and its shopping list (hidden then). The page is server-rendered and public; the collection lives in the
 * browser or the account, so this wraps both client side.
 */
export function SavedDeckOwnershipProvider({
  deckId,
  isOwner,
  commanders,
  companion,
  cards,
  children,
}: {
  deckId: DeckId;
  isOwner: boolean;
  commanders: readonly CardSummary[];
  /** The card beside the 100 (T126): one more copy to own and to buy. */
  companion: CardSummary | null;
  /** The 99 (or fewer), in the page's order. */
  cards: readonly ShoppingLine[];
  children: ReactNode;
}) {
  const { source, refreshing } = useCollectionSource();
  const entries = useMemo<ShoppingLine[]>(
    () => [...commanders.map((card) => ({ card, quantity: 1 })), ...(companion ? [{ card: companion, quantity: 1 }] : []), ...cards],
    [commanders, companion, cards],
  );
  const deck = useMemo<DeckInput>(
    () => ({
      commanders: commanders.map((c) => c.id),
      cards: [
        ...commanders.map((c) => ({ cardId: c.id, quantity: 1, section: "commander" as const })),
        ...(companion ? [{ cardId: companion.id, quantity: 1, section: "companion" as const }] : []),
        ...cards.map((l) => ({ cardId: l.card.id, quantity: l.quantity, section: "main" as const })),
      ],
    }),
    [commanders, companion, cards],
  );
  // The owner's own deck doesn't count as holding its cards away from itself.
  const coverage = useDeckCoverage(deck, source, isOwner ? deckId : undefined, true);
  const coverageData = coverage?.status === "ready" ? coverage.data.coverage : null;
  const checking = source.kind === "loading" || coverage?.status === "loading";
  const missing = useMemo(() => (checking ? undefined : coverageData ? missingFromCoverage(coverageData) : null), [checking, coverageData]);
  const value = useMemo<SavedDeckOwnership>(
    () => ({ source, refreshing, entries, missing, complete: missing !== undefined && missing !== null && missing.size === 0 }),
    [source, refreshing, entries, missing],
  );
  return <Ownership value={value}>{children}</Ownership>;
}

export function useSavedDeckOwnership(): SavedDeckOwnership {
  const value = useContext(Ownership);
  if (!value) throw new Error("useSavedDeckOwnership needs a SavedDeckOwnershipProvider");
  return value;
}
