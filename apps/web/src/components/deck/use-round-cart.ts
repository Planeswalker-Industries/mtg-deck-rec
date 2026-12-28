"use client";

import { useEffect, useMemo, useState } from "react";
import type { CardId } from "@mtg/core/contract";
import { deckBeforeUpgrades, deckKey, upgradeSwaps } from "@mtg/core/journey";
import { expectedMissing, learnMissing, missingFromCoverage } from "@mtg/core/shop";
import { useShoppingCart } from "@/components/decks/use-shopping-cart";
import { useDeckSession } from "./deck-session";
import { roundInIds } from "./journey/review-phase";
import { useDeckCoverage } from "./use-deck-coverage";

/** What the round's deck costs to finish: how much of it the collection covers, and the cart of the rest. */
export function useRoundCart() {
  const { source, refreshCollection, collectionRefreshing, tool, journey, workingDeckKey } = useDeckSession();
  const coverage = useDeckCoverage(journey.deck, source, tool.openDeck?.deckId, !collectionRefreshing);
  // Finish's shopping list: copies the collection doesn't supply. Undefined while the collection loads, refreshes or is
  // checked, so a collector never sees the no-collection list flash first. Null without a collection, or on an error: the
  // list then offers this round's cards or the whole deck.
  const coverageData = coverage?.status === "ready" ? coverage.data.coverage : null;
  const hasCollectionSource = source.kind === "browser" || source.kind === "account";
  const coverageChecking =
    source.kind === "loading" || (hasCollectionSource && coverage?.status !== "ready" && coverage?.status !== "error");
  const freshMissing = useMemo(
    () => (coverageChecking ? undefined : coverageData ? missingFromCoverage(coverageData) : null),
    [coverageChecking, coverageData],
  );
  /*
   * The collection is read again whenever the window takes focus (back from a TCGplayer tab, say). While that read and
   * the coverage after it are out, the last answer for this same deck stays up, so the cart, the money slot and Finish's
   * upgrades don't blank and load again on every return. A different deck never inherits it, and only a collection's
   * answer is held: a collector must never see the no-collection list stand in while theirs is checked.
   */
  const [heldMissing, setHeldMissing] = useState<{
    deck: string;
    missing: ReadonlyMap<CardId, number>;
    /** The deck without its picked upgrades, and what is known of every card in it and in the mixes picked so far. */
    base: string;
    known: ReadonlyMap<CardId, number>;
  } | null>(null);
  /*
   * A pick on Finish's Upgrades is the exception: the deck changes by one swap whose card is known to be missing, so the
   * cart and its total take it at once, and the coverage read that follows confirms it.
   */
  const upgradeBaseKey = useMemo(() => (journey.state ? deckKey(deckBeforeUpgrades(journey.state)) : null), [journey.state]);
  const workingCardIds = useMemo(
    () => (journey.deck ? [...journey.deck.commanders, ...journey.deck.cards.map((c) => c.cardId)] : []),
    [journey.deck],
  );
  if (
    freshMissing &&
    workingDeckKey !== null &&
    upgradeBaseKey !== null &&
    (heldMissing?.deck !== workingDeckKey || heldMissing.missing !== freshMissing)
  ) {
    const known = heldMissing?.base === upgradeBaseKey ? heldMissing.known : new Map<CardId, number>();
    setHeldMissing({
      deck: workingDeckKey,
      missing: freshMissing,
      base: upgradeBaseKey,
      known: learnMissing(known, workingCardIds, freshMissing),
    });
  }
  const coverageMissing = useMemo(() => {
    if (freshMissing !== undefined || heldMissing === null) return freshMissing;
    if (heldMissing.deck === workingDeckKey) return heldMissing.missing;
    if (heldMissing.base !== upgradeBaseKey || !journey.state) return undefined;
    return expectedMissing(heldMissing.known, workingCardIds, new Set(upgradeSwaps(journey.state).map((s) => s.replacement.id)));
  }, [freshMissing, heldMissing, workingDeckKey, upgradeBaseKey, workingCardIds, journey.state]);
  const hasWorkingDeck = journey.deck !== null;
  useEffect(() => {
    if (!hasWorkingDeck) return;
    const onFocus = () => {
      void refreshCollection();
    };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [hasWorkingDeck, refreshCollection]);

  /*
   * The round's cart (T102): Finish's shopping list, the docked Deck stats bar, the Budget line and Deck stats' Buy all
   * read it, so they show one total, the one Buy sends, and follow a line removed from the list. Requests keep the round
   * spend (`withSpent(context, journey.spentUsd)`): the money left for suggestions is a ranker input, this is a display.
   */
  const roundIds = roundInIds(journey);
  // The companion is bought with the deck (T126), so the cart lists it; Deck stats' counts stay on the 100.
  const cartEntries = useMemo(() => [...journey.after, ...journey.companion], [journey.after, journey.companion]);
  const cart = useShoppingCart({
    entries: cartEntries,
    missing: coverageMissing,
    roundIds,
    // Without a collection a pasted deck counts as the player's own cards: the cart is what the round puts in, and
    // "Whole deck" is there for a deck they don't own yet.
    scopeToggle: coverageMissing === null,
    // A built deck was bought whole, so its cart is the whole deck until the player picks this round's cards alone.
    defaultScope: (journey.state?.bought.length ?? 0) > 0 ? "deck" : "round",
    resetKey: tool.round,
  });

  return { cart, coverage: hasCollectionSource ? coverage : null, retryCoverage: () => void refreshCollection() };
}
