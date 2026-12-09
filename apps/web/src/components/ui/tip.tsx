"use client";

import { useEffect, useRef, useState, type ComponentPropsWithoutRef, type ReactNode } from "react";
import { Popover } from "radix-ui";
import { cn } from "cn";
import { FOCUS_RING, TIP_HOVER_DELAY_MS } from "@/lib/constants";

/** A tip a hover opened stays this long after the pointer leaves its trigger, so the pointer can reach a link in it. */
const TIP_LEAVE_MS = 150;
/** Room between the trigger and the tip. */
const TIP_OFFSET_PX = 6;
/** The tip keeps this far from the window's edges. */
const TIP_EDGE_PX = 16;

/** A tip's box: raised paper held above the sheet, one short line or two. */
export const TIP_SURFACE = "z-50 max-w-64 rounded-lg border border-seam bg-sleeve px-3 py-2 text-sm text-foreground shadow-lift";

type TipProps = {
  /** What the tip says. Short: one line, two at most. */
  content: ReactNode;
  /** The trigger's own content: a value, an icon, a ring. */
  children: ReactNode;
  /** The tip holds a link or a button: opened from the keyboard, it takes focus so Tab reaches it. */
  interactive?: boolean;
  /** The tip's accessible name, where its text alone doesn't say what it is about. */
  contentLabel?: string;
  /** Extra classes for the tip's box (layout only). */
  contentClassName?: string;
  side?: "top" | "bottom";
} & Omit<ComponentPropsWithoutRef<"button">, "content" | "children" | "type">;

/**
 * A short tip on a value or an icon: a price's date, a count's meaning, a stat's reason. It opens on a tap or a click,
 * or after a moment while a mouse rests on it, and stays up while the pointer moves onto it. A click on a tip a hover
 * opened keeps it up. Focus stays where it was (so the swipe keys keep working) unless the tip is `interactive` and was
 * opened from the keyboard. The tours stay up over it (`data-tip`, `tour-dom.ts`). A click on the trigger stops there,
 * so a plate or card around it never takes the tap as its own: a parent that must hear it listens in the capture phase.
 *
 * A label that explains its control opens a dialog instead (`HintLabel`).
 */
export function Tip({
  content,
  children,
  interactive = false,
  contentLabel,
  contentClassName,
  side = "top",
  className,
  onClick,
  ...rest
}: TipProps) {
  const [open, setOpen] = useState(false);
  const timer = useRef<number | null>(null);
  /** The tip is up from a hover, so the pointer leaving closes it. */
  const hovered = useRef(false);
  /** The last press on the trigger was a key (Enter or Space), not a pointer. */
  const byKey = useRef(false);
  const clear = () => {
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = null;
  };
  const later = (next: boolean, ms: number) => {
    clear();
    timer.current = window.setTimeout(() => {
      hovered.current = next;
      setOpen(next);
    }, ms);
  };
  const leave = () => {
    if (!open) clear();
    else if (hovered.current) later(false, TIP_LEAVE_MS);
  };
  useEffect(() => clear, []);

  return (
    <Popover.Root
      open={open}
      onOpenChange={(next) => {
        clear();
        hovered.current = false;
        setOpen(next);
      }}
    >
      <Popover.Trigger
        type="button"
        onPointerEnter={(e) => {
          if (e.pointerType !== "mouse") return;
          if (!open) later(true, TIP_HOVER_DELAY_MS);
          else clear();
        }}
        onPointerLeave={(e) => e.pointerType === "mouse" && leave()}
        onPointerDown={() => {
          byKey.current = false;
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") byKey.current = true;
        }}
        onClick={(e) => {
          // Stops here: a plate or card around the trigger must not take the tap as its own.
          e.stopPropagation();
          clear();
          if (open && hovered.current) {
            e.preventDefault();
            hovered.current = false;
          }
          onClick?.(e);
        }}
        className={cn("cursor-pointer", FOCUS_RING, className)}
        {...rest}
      >
        {children}
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          data-tip=""
          aria-label={contentLabel}
          side={side}
          sideOffset={TIP_OFFSET_PX}
          collisionPadding={TIP_EDGE_PX}
          onOpenAutoFocus={(e) => {
            if (!(byKey.current && interactive)) e.preventDefault();
          }}
          onPointerEnter={(e) => e.pointerType === "mouse" && clear()}
          onPointerLeave={(e) => e.pointerType === "mouse" && leave()}
          className={cn(TIP_SURFACE, contentClassName)}
        >
          {content}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
