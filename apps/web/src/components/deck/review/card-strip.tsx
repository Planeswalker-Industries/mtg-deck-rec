"use client";

import type { DeckEntry } from "@mtg/core/scoring";
import { cn } from "cn";
import { ZoomableCard } from "@/components/cards/card-zoom";
import { DealtCard } from "@/components/cards/dealt-card";
import { CARD_CORNERS } from "@/lib/constants";

/** Rendered width of a card here (w-18): under CardImage's 73 px limit for the `small` variant. */
const CARD_SIZES = "72px";

/** Cards as small images that enlarge on a tap, with the number of copies under one held more than once. */
export function CardStrip({ entries, label }: { entries: readonly DeckEntry[]; label: string }) {
  return (
    <ul aria-label={label} className="flex flex-wrap gap-2">
      {entries.map(({ card, quantity }) => (
        <li key={card.id} className="flex w-18 flex-col items-center gap-0.5">
          <ZoomableCard card={card} className={cn("w-full", CARD_CORNERS)}>
            <DealtCard card={card} variant="small" alt="" sizes={CARD_SIZES} deferUntilNear />
          </ZoomableCard>
          {quantity > 1 && <span className="font-mono text-xs">×{quantity}</span>}
        </li>
      ))}
    </ul>
  );
}
