"use client";

import { useState } from "react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { cn } from "cn";
import { EASE_TABLE } from "@/lib/constants";

/** How far a number travels as it rolls: under its own line height, so it reads as a counter wheel turning a notch. */
const ROLL_EM = 0.6;
/** A notch of the wheel: quick, so a run of changes (a swipe through cards) never queues up. */
const ROLL_S = 0.2;

/**
 * A count that rolls to its new value like an odometer when it changes: up from below when it grows, down from above
 * when it shrinks. For the counts that answer the player (the score in Deck stats, Fix's "3 of 12"), so a change is
 * seen where it happens. The first value shows at once, and under reduced motion every value does.
 *
 * Renders an inline box as wide as the value; the value is the text, so screen readers read it as plain text. Style
 * the font (`font-mono`, a colour) on `className`.
 */
export function RollingNumber({ value, className }: { value: number | string; className?: string }) {
  const reduceMotion = useReducedMotion() ?? false;
  // Which way the last change went, adjusted while rendering (not in an effect) so the roll starts on the same frame.
  const [last, setLast] = useState({ value, up: true });
  if (last.value !== value) setLast({ value, up: typeof value !== "number" || typeof last.value !== "number" || value > last.value });
  if (reduceMotion) return <span className={className}>{value}</span>;
  const from = last.up ? ROLL_EM : -ROLL_EM;
  return (
    <span className={cn("relative inline-flex overflow-hidden", className)}>
      <AnimatePresence mode="popLayout" initial={false} custom={from}>
        <motion.span
          key={String(value)}
          custom={from}
          className="inline-block"
          variants={{
            enter: (y: number) => ({ y: `${y}em`, opacity: 0 }),
            rest: { y: 0, opacity: 1 },
            leave: (y: number) => ({ y: `${-y}em`, opacity: 0 }),
          }}
          initial="enter"
          animate="rest"
          exit="leave"
          transition={{ duration: ROLL_S, ease: EASE_TABLE }}
        >
          {value}
        </motion.span>
      </AnimatePresence>
    </span>
  );
}
