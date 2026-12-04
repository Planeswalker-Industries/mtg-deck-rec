"use client";

import { useState } from "react";
import { Popover } from "radix-ui";
import { CircleAlert, CircleCheck, TriangleAlert } from "lucide-react";
import { COMMANDER_DECK_SIZE } from "@mtg/core/commander";
import { cn } from "cn";
import { PHONE_HIT_AREA } from "@/lib/constants";

/**
 * A saved deck's card count as one icon in its header: a green check at 100, amber short of it, red over it (as every
 * over-target count), the icons /decks uses. Its label, "100/100 cards", opens on hover, tap or click (owner,
 * 2026-12-03); a screen reader hears it as the button's name.
 */
export function DeckCountStatus({ count }: { count: number }) {
  const [open, setOpen] = useState(false);
  const { Icon, ink } =
    count === COMMANDER_DECK_SIZE
      ? { Icon: CircleCheck, ink: "text-success" }
      : count < COMMANDER_DECK_SIZE
        ? { Icon: TriangleAlert, ink: "text-warning" }
        : { Icon: CircleAlert, ink: "text-destructive" };
  const label = `${count}/${COMMANDER_DECK_SIZE} cards`;
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger
        type="button"
        aria-label={label}
        onPointerEnter={(e) => e.pointerType === "mouse" && setOpen(true)}
        onPointerLeave={(e) => e.pointerType === "mouse" && setOpen(false)}
        className={cn(
          PHONE_HIT_AREA,
          "inline-flex self-center rounded-full focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary",
          ink,
        )}
      >
        <Icon aria-hidden className="size-5" />
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          side="top"
          sideOffset={6}
          collisionPadding={16}
          onOpenAutoFocus={(e) => e.preventDefault()}
          className="z-50 rounded-lg border border-seam bg-sleeve px-3 py-2 text-sm text-foreground shadow-lift lining-nums"
        >
          <span className="font-mono">
            {count}/{COMMANDER_DECK_SIZE}
          </span>{" "}
          cards
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
