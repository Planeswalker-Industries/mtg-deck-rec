"use client";

import type { ReactNode } from "react";
import Link from "next/link";
import type { Route } from "next";
import { cn } from "cn";
import { SEAL_BUTTON } from "@/lib/constants";
import { useOwnershipPending } from "./after-ownership";
import { useSavedDeckOwnership } from "./saved-deck-ownership";

/**
 * The saved deck header's buttons: `children` is Edit and Upgrade (the owner's) or Edit that copies (anyone else's), side
 * by side. When the viewer's collection holds every card, Assemble is the page's seal (owner, 2026-12-03): first in the
 * row on a phone; in the book it stands where Buy would (`SavedDeckShopping`), so these never move. After a save they are
 * the page's second sheet instead, after buying.
 */
export function DeckHeaderActions({ assembleHref, children }: { assembleHref: Route; children: ReactNode }) {
  const { complete } = useSavedDeckOwnership();
  // The seal comes first in a phone's row, so the row waits for the answer rather than making room for it.
  const pending = useOwnershipPending();
  return (
    <div
      className={cn(
        "flex flex-wrap items-center gap-2 lg:grid lg:grid-cols-2 lg:gap-3 lg:*:only:col-span-2",
        pending && "max-lg:invisible",
      )}
    >
      {complete && (
        <Link href={assembleHref} className={cn(SEAL_BUTTON, "lg:hidden")}>
          Assemble
        </Link>
      )}
      {children}
    </div>
  );
}
