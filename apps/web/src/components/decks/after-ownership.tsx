"use client";

import type { ReactNode } from "react";
import { useGaveUp } from "@/lib/use-gave-up";
import { useSavedDeckOwnership } from "./saved-deck-ownership";

/** How long the page waits for the collection check before it shows the deck without it: a slow phone's read. */
const OWNERSHIP_GIVE_UP_MS = 4_000;

/** Whether the viewer's collection is still being checked, and worth waiting for. */
export function useOwnershipPending(): boolean {
  const { missing } = useSavedDeckOwnership();
  const late = useGaveUp(missing === undefined, OWNERSHIP_GIVE_UP_MS);
  return missing === undefined && !late;
}

/**
 * Holds a part of the saved deck page until the viewer's collection has been checked: whether there is anything to buy
 * decides what stands above it, so it would jump as the answer landed. `outline` keeps its shape meanwhile.
 */
export function AfterOwnershipCheck({ outline = null, children }: { outline?: ReactNode; children: ReactNode }) {
  return useOwnershipPending() ? outline : children;
}
