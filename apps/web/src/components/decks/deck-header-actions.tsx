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
 * by side. When the viewer's collection holds every card, Assemble is the page's seal (owner, 2026-12-03): over them on
 * a phone; in the book it stands where Buy would (`SavedDeckShopping`), so these never move. After a save they are
 * the page's second sheet instead, after buying.
 */
export function DeckHeaderActions({ assembleHref, children }: { assembleHref: Route; children: ReactNode }) {
  const { complete } = useSavedDeckOwnership();
  // The seal comes first on a phone, so these wait for the answer rather than making room for it.
  const pending = useOwnershipPending();
  return (
    <div className={cn("flex flex-col gap-3", pending && "max-lg:invisible")}>
      {complete && (
        <Link href={assembleHref} className={cn(SEAL_BUTTON, "lg:hidden")}>
          Assemble
        </Link>
      )}
      {/* Equal halves, as Tune deck and Save deck are on the built deck; one alone, or one too wide, takes the row. */}
      <div className="flex flex-wrap gap-3 [&>:is(a,button)]:flex-1 [&>:is(a,button)]:basis-[calc(50%-0.375rem)]">{children}</div>
    </div>
  );
}
