"use client";

import { CircleAlert, CircleCheck, TriangleAlert } from "lucide-react";
import { COMMANDER_DECK_SIZE } from "@mtg/core/commander";
import { cn } from "cn";
import { Tip } from "@/components/ui/tip";
import { PHONE_HIT_AREA } from "@/lib/constants";

/**
 * A saved deck's card count as one icon in its header: a green check at 100, amber short of it, red over it (as every
 * over-target count), the icons /decks uses. Its label, "100/100 cards", opens on hover, tap or click (owner,
 * 2026-12-03); a screen reader hears it as the button's name.
 */
export function DeckCountStatus({ count }: { count: number }) {
  const { Icon, ink } =
    count === COMMANDER_DECK_SIZE
      ? { Icon: CircleCheck, ink: "text-success" }
      : count < COMMANDER_DECK_SIZE
        ? { Icon: TriangleAlert, ink: "text-warning" }
        : { Icon: CircleAlert, ink: "text-destructive" };
  const label = `${count}/${COMMANDER_DECK_SIZE} cards`;
  return (
    <Tip
      aria-label={label}
      className={cn(PHONE_HIT_AREA, "inline-flex self-center rounded-full", ink)}
      contentClassName="lining-nums"
      content={
        <>
          <span className="font-mono">
            {count}/{COMMANDER_DECK_SIZE}
          </span>{" "}
          cards
        </>
      }
    >
      <Icon aria-hidden className="size-5" />
    </Tip>
  );
}
