"use client";

import type { ReactNode } from "react";
import { Sheet } from "@/components/ui/sheet";
import { Skeleton } from "@/components/ui/skeleton";
import { useGaveUp } from "@/lib/use-gave-up";
import { useSavedDeckOwnership } from "./saved-deck-ownership";

/** How long the page waits for the collection check before it shows the deck without it: well past a slow phone. */
const OWNERSHIP_GIVE_UP_MS = 10_000;

/**
 * Holds what follows the header until the viewer's collection has been checked. For the page a save lands on: buying
 * comes next there, and whether there is a buy sheet at all is only known after the check, so the actions and the
 * decklist would jump as it arrived. The place is tall, so nothing under it is on screen to move.
 */
export function AfterOwnershipCheck({ children }: { children: ReactNode }) {
  const { missing } = useSavedDeckOwnership();
  const late = useGaveUp(missing === undefined, OWNERSHIP_GIVE_UP_MS);
  if (missing !== undefined || late) return children;
  return (
    <Sheet as="div" role="status" aria-label="Checking your collection" className="flex min-h-[70dvh] flex-col gap-3">
      <Skeleton className="h-6 w-48 max-w-full" />
      <Skeleton className="h-4 w-56 max-w-full" />
      <Skeleton className="h-12 w-full sm:w-72" />
      <Skeleton className="h-11 w-full sm:w-32" />
    </Sheet>
  );
}
