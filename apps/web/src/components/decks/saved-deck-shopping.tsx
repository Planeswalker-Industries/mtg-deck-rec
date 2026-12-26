"use client";

import Link from "next/link";
import type { Route } from "next";
import { usePathname } from "next/navigation";
import type { CardId, DeckId } from "@mtg/core/contract";
import { isBasicLand } from "@mtg/core/journey";
import { BASIC_LANDS_NOTE, PHONE_HIT_AREA, SEAL_BUTTON, SEAL_OUTLINE_BUTTON, TEXT_LINK } from "@/lib/constants";
import { cn } from "cn";
import { ShoppingList } from "./shopping-list";
import { useSavedDeckOwnership } from "./saved-deck-ownership";
import { useShoppingCart } from "./use-shopping-cart";
import { Sheet } from "@/components/ui/sheet";

/** A saved deck has no round. */
const NO_ROUND: readonly CardId[] = [];

/**
 * The saved deck page's shopping list, for whoever is looking (T090). It leads with what is left to do, "72 cards to
 * buy", and Buy (owner, 2026-12-26): the cards the viewer's collection doesn't supply, or the whole deck without one,
 * with the way to import one as a quiet line after. Assemble partners Buy (T110). The deck maker's budget never shows
 * here.
 *
 * Hidden while the collection is checked, so no wrong count flashes, and when the collection holds every card: there is
 * nothing to buy, and the header's seal is Assemble (owner, 2026-12-03).
 */
export function SavedDeckShopping({ deckId, assembleHref }: { deckId: DeckId; /** The deck's Assemble page. */ assembleHref: Route }) {
  const pathname = usePathname();
  const { source, entries, missing, complete } = useSavedDeckOwnership();
  const cart = useShoppingCart({ entries, missing, roundIds: NO_ROUND, scopeToggle: false, resetKey: deckId });
  if (missing === undefined || complete) return null;

  return (
    <Sheet as="div">
      <ShoppingList
        buy="savedDeck"
        cart={cart}
        headingLevel={2}
        folded
        note={entries.some((e) => isBasicLand(e.card)) ? BASIC_LANDS_NOTE : undefined}
        footnote={
          source.kind === "none" && (
            <p className="text-sm">
              Own some of these?{" "}
              <Link
                href={`/collection/import?next=${encodeURIComponent(pathname)}` as Route}
                className={cn(TEXT_LINK, PHONE_HIT_AREA, "font-semibold")}
              >
                Import your collection
              </Link>
            </p>
          )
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
