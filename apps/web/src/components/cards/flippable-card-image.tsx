"use client";

import { useState, type ComponentProps } from "react";
import { RotateCcw } from "lucide-react";
import type { CardSummary } from "@mtg/core/contract";
import { DealtCard } from "./dealt-card";
import { ZoomableCard } from "./card-zoom";
import { FOCUS_RING } from "@/lib/constants";

/**
 * Card image (dealt face down until it loads, `DealtCard`) with a front/back toggle for double-faced cards; plain
 * image otherwise. `zoomable` lets it be enlarged by hover or tap, on whichever face is showing.
 */
export function FlippableCardImage({
  card,
  zoomable = false,
  ...imageProps
}: { card: CardSummary; zoomable?: boolean } & Omit<ComponentProps<typeof DealtCard>, "card" | "face">) {
  const [face, setFace] = useState<"front" | "back">("front");
  const hasBack = Boolean(card.images?.back);

  return (
    <>
      {zoomable ? (
        <ZoomableCard card={card} face={face}>
          <DealtCard card={card} face={face} {...imageProps} />
        </ZoomableCard>
      ) : (
        <DealtCard card={card} face={face} {...imageProps} />
      )}
      {hasBack && (
        <button
          type="button"
          onClick={() => setFace((f) => (f === "front" ? "back" : "front"))}
          aria-pressed={face === "back"}
          className={`${FOCUS_RING} mt-1.5 inline-flex items-center gap-1 rounded-md px-1.5 py-1 text-xs font-semibold text-primary hover:bg-primary/10`}
        >
          <RotateCcw aria-hidden className="size-3.5" />
          {face === "front" ? "Show back" : "Show front"}
        </button>
      )}
    </>
  );
}
