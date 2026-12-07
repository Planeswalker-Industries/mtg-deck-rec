"use client";

import { useState, type ReactNode } from "react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import type { LucideIcon } from "lucide-react";
import { cn } from "cn";

/** How long the label takes to slide out or back: quick enough to follow the pointer, slow enough to read as a reveal. */
const EXPAND_S = 0.2;

/**
 * Ink per tone; the rim is brass for every tone, like the other chips on a deck tile. The ink sits on an inner span:
 * `.paper` sets `color` outside Tailwind's layers, so on the chip itself it would win over a text utility.
 */
const TONES = {
  destructive: { ink: "text-destructive" },
  warning: { ink: "text-warning" },
} as const;

export type ExpandIconTone = keyof typeof TONES;

/**
 * A status icon in a round paper chip that grows sideways to show its label: on hover, or while `expanded` (a parent's
 * own selected or focused state, which is how a touch or the keyboard reaches it). The chip is `paper`, so it reads over art too.
 * Decorative by default: the caller says the same thing to screen readers, so the label never repeats.
 */
export function ExpandIcon({
  icon: Icon,
  label,
  tone,
  expanded = false,
  className,
}: {
  icon: LucideIcon;
  label: ReactNode;
  tone: ExpandIconTone;
  /** Held open by the parent, beside the chip's own hover. */
  expanded?: boolean;
  className?: string;
}) {
  const reduceMotion = useReducedMotion() ?? false;
  const [hovered, setHovered] = useState(false);
  const open = expanded || hovered;
  return (
    <motion.span
      aria-hidden
      onHoverStart={() => setHovered(true)}
      onHoverEnd={() => setHovered(false)}
      className={cn(
        // A 36 px circle while closed, like the deck tile's other chips. No drop shadow: only cards in hand cast one.
        "paper inline-flex h-9 min-w-9 items-center justify-center overflow-hidden rounded-full border border-brass bg-background px-1.5 text-sm font-semibold whitespace-nowrap",
        className,
      )}
    >
      <span className={cn("inline-flex items-center", TONES[tone].ink)}>
        <Icon className="size-5 shrink-0" />
        <AnimatePresence initial={false}>
          {open && (
            <motion.span
              key="label"
              initial={reduceMotion ? false : { width: 0, opacity: 0 }}
              animate={{ width: "auto", opacity: 1 }}
              exit={reduceMotion ? { opacity: 0, transition: { duration: 0 } } : { width: 0, opacity: 0 }}
              transition={{ duration: EXPAND_S }}
              className="overflow-hidden"
            >
              <span className="block pl-1.5">{label}</span>
            </motion.span>
          )}
        </AnimatePresence>
      </span>
    </motion.span>
  );
}
