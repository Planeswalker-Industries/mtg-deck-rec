"use client";

import { createContext, useContext, type ReactNode } from "react";
import Link from "next/link";
import type { Route } from "next";
import { usePathname } from "next/navigation";
import type { CardId, DeckId } from "@mtg/core/contract";
import { isBasicLand } from "@mtg/core/journey";
import { CollectionUnchecked } from "@/components/collection/collection-unchecked";
import { BASIC_LANDS_NOTE, PHONE_HIT_AREA, SEAL_BUTTON, SEAL_OUTLINE_BUTTON, TEXT_LINK } from "@/lib/constants";
import { cn } from "cn";
import { ShoppingList } from "./shopping-list";
import { useSavedDeckOwnership } from "./saved-deck-ownership";
import { useShoppingCart, type ShoppingCart } from "./use-shopping-cart";
import { Sheet } from "@/components/ui/sheet";
import { Skeleton } from "@/components/ui/skeleton";
import { useOwnershipPending } from "./after-ownership";

/** A saved deck has no round. */
const NO_ROUND: readonly CardId[] = [];

const CartContext = createContext<ShoppingCart | null>(null);

/** The deck's one cart, for the two pages of the book: what is left to do and Buy on the left, the lines on the right. */
export function SavedDeckCartProvider({ deckId, children }: { deckId: DeckId; children: ReactNode }) {
  const { entries, missing } = useSavedDeckOwnership();
  const cart = useShoppingCart({ entries, missing, roundIds: NO_ROUND, scopeToggle: false, resetKey: deckId });
  return <CartContext.Provider value={cart}>{children}</CartContext.Provider>;
}

function useSavedDeckCart(): ShoppingCart {
  const cart = useContext(CartContext);
  if (!cart) throw new Error("SavedDeckCartProvider is missing");
  return cart;
}

/** From `lg`, the cards still to buy at the head of the right page. On a phone they fold under Buy (`SavedDeckShopping`). */
export function SavedDeckToBuy() {
  const { missing, complete } = useSavedDeckOwnership();
  const cart = useSavedDeckCart();
  const pending = useOwnershipPending();
  if (pending) {
    return (
      <Sheet as="div" aria-hidden className="max-lg:hidden">
        <Skeleton className="my-2 h-7 w-28" />
      </Sheet>
    );
  }
  if (missing === undefined || complete || !cart.list || cart.list.count === 0) return null;
  return (
    <Sheet as="div" className="max-lg:hidden">
      <ShoppingList buy="savedDeck" cart={cart} headingLevel={2} folded part="lines" />
    </Sheet>
  );
}

/**
 * The buy sheet's room while the collection is checked: its lines at their sizes, so nothing under it moves. `alone`:
 * what follows waits too (a signed-in player's page), and below the book it is as tall as the screen. With every card
 * owned there is no sheet, and the footer would rise into view.
 */
function ShoppingPlace({ alone }: { alone: boolean }) {
  return (
    <Sheet
      as="div"
      role="status"
      aria-label="Checking your collection"
      className={cn("flex flex-col lg:border-t lg:border-seam", alone && "max-lg:min-h-dvh")}
    >
      <div className="flex flex-col gap-3 sm:max-lg:grid sm:max-lg:grid-cols-2 sm:max-lg:gap-x-8">
        <div className="h-7.5 pt-1">
          <Skeleton className="h-5 w-40 max-w-full" />
        </div>
        <div className="flex flex-col gap-3 sm:max-lg:col-start-2 sm:max-lg:row-span-2 sm:max-lg:row-start-1">
          <div className="flex h-17.5 flex-col gap-2">
            <Skeleton className="h-12 w-full" />
            <Skeleton className="h-3 w-24" />
          </div>
          <Skeleton className="h-12 w-full" />
        </div>
        {!alone && <Skeleton className="h-5 w-44 max-w-full" />}
        <Skeleton className="my-3 h-5 w-32 lg:hidden" />
      </div>
    </Sheet>
  );
}

/**
 * The saved deck page's shopping list, for whoever is looking (T090). It leads with what is left to do, "72 cards to
 * buy", and Buy (owner, 2026-12-26): the cards the viewer's collection doesn't supply, or the whole deck without one,
 * with the way to import one as a quiet line after. Assemble partners Buy (T110). The deck maker's budget never shows
 * here.
 *
 * Its room is held while the collection is checked, so no wrong count flashes. When the collection holds every card
 * there is nothing to buy: the seal is Assemble (owner, 2026-12-03), here in the book and in the header on a phone.
 */
export function SavedDeckShopping({
  assembleHref,
  alone,
}: {
  /** The deck's Assemble page. */
  assembleHref: Route;
  /** What follows waits for the collection check too. */
  alone: boolean;
}) {
  const pathname = usePathname();
  const { source, refreshing, entries, missing, complete } = useSavedDeckOwnership();
  const cart = useSavedDeckCart();
  const pending = useOwnershipPending();
  if (pending) return <ShoppingPlace alone={alone} />;
  if (missing === undefined) return null;
  if (complete) {
    return (
      <Sheet as="div" className="border-t border-seam max-lg:hidden">
        <Link href={assembleHref} className={cn(SEAL_BUTTON, "w-full")}>
          Assemble
        </Link>
      </Sheet>
    );
  }

  return (
    <Sheet as="div" className="lg:border-t lg:border-seam">
      <ShoppingList
        buy="savedDeck"
        cart={cart}
        headingLevel={2}
        folded
        part="lead"
        note={entries.some(({ card }) => isBasicLand(card)) ? BASIC_LANDS_NOTE : undefined}
        footnote={
          source.kind === "none" &&
          (source.checkFailed ? (
            <CollectionUnchecked retrying={refreshing} />
          ) : (
            <p className="text-sm">
              <Link
                href={`/collection/import?next=${encodeURIComponent(pathname)}` as Route}
                className={cn(TEXT_LINK, PHONE_HIT_AREA, "font-semibold")}
              >
                Import your collection
              </Link>
            </p>
          ))
        }
        partnerAction={(alone) => (
          <Link href={assembleHref} className={alone ? SEAL_BUTTON : SEAL_OUTLINE_BUTTON}>
            Assemble
          </Link>
        )}
      />
    </Sheet>
  );
}
