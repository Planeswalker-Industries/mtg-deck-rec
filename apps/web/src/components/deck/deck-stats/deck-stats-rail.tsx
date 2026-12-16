import type { ComponentProps } from "react";
import { cn } from "cn";
import { DeckStatsPanel } from "./deck-stats-panel";
import { Sheet } from "@/components/ui/sheet";
import { SECTION_TITLE } from "@/lib/constants";

type PanelProps = ComponentProps<typeof DeckStatsPanel>;

/**
 * Wide screens: always open beside the work, sticky under the deck bar, scrolling on its own. The sheet is the outer
 * box and the scroll is inside it, so the paper (the sheet's ::before layer) stays put while the stats scroll.
 */
export function DeckStatsRail({ className, ...panel }: PanelProps & { className?: string }) {
  return (
    <Sheet
      as="aside"
      padding="none"
      inset
      aria-labelledby="deck-stats-rail-title"
      className={cn(
        "sticky top-[calc(var(--deck-bar-height,0px)+1rem)] flex max-h-[calc(100dvh-var(--deck-bar-height,0px)-2rem)] flex-col",
        className,
      )}
    >
      <div className="flex min-h-0 flex-col gap-4 overflow-y-auto overscroll-contain p-4">
        <h2 id="deck-stats-rail-title" data-tour="deck-stats.rail" className={SECTION_TITLE}>
          Deck stats
        </h2>
        <DeckStatsPanel {...panel} />
      </div>
    </Sheet>
  );
}
