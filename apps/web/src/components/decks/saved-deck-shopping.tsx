"use client";

import Link from "next/link";
import type { Route } from "next";
import type { CardId, DeckId } from "@mtg/core/contract";
import { BuyTotal, type BuyLabel } from "./buy-buttons";
import { SEAL_BUTTON, SEAL_OUTLINE_BUTTON } from "@/lib/constants";
import { ShoppingList } from "./shopping-list";
import { useSavedDeckOwnership } from "./saved-deck-ownership";
import { useShoppingCart } from "./use-shopping-cart";
import { BuyStore } from "@/lib/cart-store";
import { Sheet } from "@/components/ui/sheet";

/** A saved deck has no round. */
const NO_ROUND: readonly CardId[] = [];

/**
 * The saved deck page's shopping list, for whoever is looking (T090). Its words follow who is looking (owner,
 * 2026-11-21): with a collection (in an account, or in this browser while signed out), the cards it doesn't supply;
 * signed in without one, an invitation to upload it (the header's pill) beside buying the whole deck; signed out, the
 * whole deck. Assemble partners Buy (T110). The deck maker's budget never shows here.
 *
 * Hidden while the collection is checked, so no wrong copy flashes, and when the collection holds every card: there is
 * nothing to buy, and the header's seal is Assemble (owner, 2026-12-03).
 */
export function SavedDeckShopping({ deckId, assembleHref }: { deckId: DeckId; /** The deck's Assemble page. */ assembleHref: Route }) {
  const { source, entries, missing, complete } = useSavedDeckOwnership();
  const cart = useShoppingCart({ entries, missing, roundIds: NO_ROUND, scopeToggle: false, resetKey: deckId });
  if (missing === undefined || complete) return null;

  const signedIn = source.kind === "account" || ((source.kind === "none" || source.kind === "browser") && source.signedIn);
  // A viewer with a collection whose coverage read failed gets the neutral copy, never "Upload your collection".
  const hasCollection = source.kind === "account" || source.kind === "browser";
  // The seal says what the cart costs at the store it opens: "$194.69 on TCGplayer".
  const buyLabel: BuyLabel = (store, totalUsd) =>
    totalUsd === null ? (
      `Buy on ${store}`
    ) : (
      <>
        <BuyTotal usd={totalUsd} /> on {store}
      </>
    );
  const assemble = (alone: boolean) => (
    <Link href={assembleHref} className={alone ? SEAL_BUTTON : SEAL_OUTLINE_BUTTON}>
      Assemble
    </Link>
  );
  const copy =
    missing === null && hasCollection
      ? { title: "Shopping list" }
      : missing !== null
        ? { title: "Complete This Deck!", summary: (n: number) => `${n} ${n === 1 ? "card" : "cards"} missing from your collection.` }
        : signedIn
          ? { title: "Build from Collection!", summary: () => "Upload your collection and buy the cards you need." }
          : {
              title: "Build this Deck!",
              summary: (n: number) => `Purchase these ${n} ${n === 1 ? "card" : "cards"} or only the ones you need!`,
            };

  return (
    <BuyStore value={cart.store}>
      <Sheet as="div">
        <ShoppingList {...copy} buy="savedDeck" buyLabel={buyLabel} partnerAction={assemble} cart={cart} headingLevel={2} folded />
      </Sheet>
    </BuyStore>
  );
}
