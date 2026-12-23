"use client";

import Image from "next/image";
import { useId, useState } from "react";
import type { CardId, CardSummary } from "@mtg/core/contract";
import type { DeckStatsReport } from "@mtg/core/journey";
import { TriangleAlert } from "lucide-react";
import { ZoomableCard } from "@/components/cards/card-zoom";
import { DealtCard } from "@/components/cards/dealt-card";
import { Button } from "@/components/ui/button";
import { Tip } from "@/components/ui/tip";
import { displayName } from "@/lib/cards";
import { PHONE_HIT_AREA, REGION_TITLE, TIP_TEXT } from "@/lib/constants";
import { cn } from "cn";
import { ColoursHelp } from "./colours-help";

/** Cards shown before "Show all": the worst few say enough for a caution. */
const HARD_TO_CAST_SHOWN = 3;
/** A chance of 1, shown as a percentage. */
const PERCENT = 100;
/** A thumbnail's size in px below `xl` (w-16 h-12; w-20 h-14 above), Scryfall's art crop's shape or close to it. */
const THUMB_PX = { width: 64, height: 48 } as const;

/** The casting cautions whose card is on hand: every card shown shows its image. */
export const listedHardToCast = (hardToCast: DeckStatsReport["mana"]["hardToCast"], cards: ReadonlyMap<CardId, CardSummary>) =>
  hardToCast.filter((h) => cards.has(h.cardId));

/** The card's art, enlarging to the whole card (with its artist line) on a tap. */
function Thumbnail({ card }: { card: CardSummary }) {
  const art = card.images?.front.artCrop;
  return (
    <ZoomableCard card={card} className="shrink-0 rounded-md">
      {art ? (
        <Image
          src={art}
          alt=""
          width={THUMB_PX.width}
          height={THUMB_PX.height}
          unoptimized
          className="h-12 w-16 rounded-md object-cover shadow-card-edge xl:h-14 xl:w-20"
        />
      ) : (
        <DealtCard card={card} variant="small" alt="" sizes={`${THUMB_PX.height}px`} frameClassName="w-12" />
      )}
    </ZoomableCard>
  );
}

/**
 * The cards least likely to be cast on time, worst first. A caution from an estimate, never part of the checks and never
 * red.
 */
export function HardToCast({
  hardToCast,
  cards,
}: {
  hardToCast: DeckStatsReport["mana"]["hardToCast"];
  cards: ReadonlyMap<CardId, CardSummary>;
}) {
  const [all, setAll] = useState(false);
  const heading = useId();
  const listId = useId();
  const listed = listedHardToCast(hardToCast, cards);
  if (listed.length === 0) return null;
  const shown = all ? listed : listed.slice(0, HARD_TO_CAST_SHOWN);
  return (
    <section data-tour="review.hard-to-cast" aria-labelledby={heading} className="flex flex-col gap-2">
      <div className="flex items-center gap-2">
        <TriangleAlert aria-hidden className="size-5 shrink-0 text-warning" />
        <h3 id={heading} className={`${REGION_TITLE} flex-1`}>
          <Tip content="Your chance to cast each one on curve. An estimate." className={cn(TIP_TEXT, PHONE_HIT_AREA, "rounded-sm")}>
            {listed.length} hard to cast
          </Tip>
        </h3>
        <ColoursHelp />
      </div>
      <ul id={listId} aria-label="Hard to cast on curve" className="flex flex-col divide-y divide-seam">
        {shown.map((h) => {
          const card = cards.get(h.cardId)!;
          return (
            <li key={h.cardId} className="flex items-center gap-3 py-2">
              <Thumbnail card={card} />
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="font-semibold">{displayName(card)}</span>
                {(h.commander || card.artist) && (
                  <span className="text-xs text-muted-foreground sm:text-sm">
                    {[h.commander ? "Commander" : null, card.artist ? `Art by ${card.artist}` : null].filter(Boolean).join(" · ")}
                  </span>
                )}
              </span>
              <span className="flex shrink-0 flex-col items-end">
                <span className="font-mono text-lg lg:text-xl">{Math.round(h.chance * PERCENT)}%</span>
                <span className="text-xs text-muted-foreground sm:text-sm">
                  Turn <span className="font-mono">{h.turn}</span>
                </span>
              </span>
            </li>
          );
        })}
      </ul>
      {listed.length > HARD_TO_CAST_SHOWN && (
        <Button
          type="button"
          variant="ghost"
          size="lg"
          className="self-start"
          aria-expanded={all}
          aria-controls={listId}
          onClick={() => setAll((a) => !a)}
        >
          {all ? `Show the worst ${HARD_TO_CAST_SHOWN}` : `Show all ${listed.length}`}
        </Button>
      )}
    </section>
  );
}
