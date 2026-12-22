"use client";

import { Button } from "@/components/ui/button";
import { Sheet } from "@/components/ui/sheet";
import { cn } from "cn";
import { FOCAL_TITLE, HEADING_RULE } from "@/lib/constants";
import { DeckImpact } from "./deck-impact";
import type { SwapImpact } from "./use-swap-impact";

/**
 * The side sheet of Swap and of a correction, from lg: Deck impact for the pair on screen, in place of the Deck stats
 * rail. With no pair it says so rather than stand empty. All of Deck stats is one button away either way. Below lg the
 * docked bar stands in.
 */
export function SwapSide({
  impact,
  listView,
  onAllStats,
}: {
  impact: SwapImpact | null;
  listView: boolean;
  /** Null for a deck with no stats to open. */
  onAllStats: (() => void) | null;
}) {
  return (
    <Sheet as="div" padding="compact" inset className="min-w-0 max-lg:hidden">
      {impact ? (
        <DeckImpact {...impact} onAllStats={onAllStats} />
      ) : (
        <div className="flex flex-col gap-2">
          <h2 className={cn(FOCAL_TITLE, HEADING_RULE)}>Deck impact</h2>
          {/* The list deals a card when one is tapped; the swipe view has none only while loading or with none left. */}
          <p className="text-sm text-muted-foreground">{listView ? "Pick a card to compare." : "Nothing to compare yet."}</p>
          {onAllStats && (
            <Button type="button" variant="link" size="lg" className="self-start px-0" onClick={onAllStats}>
              View all deck stats
            </Button>
          )}
        </div>
      )}
    </Sheet>
  );
}
