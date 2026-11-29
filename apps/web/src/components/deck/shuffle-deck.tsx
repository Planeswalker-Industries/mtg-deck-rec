"use client";

import { motion, useReducedMotion } from "motion/react";
import { cn } from "cn";
import { ProgressBar } from "@/components/ui/progress-bar";
import { useWarmingUp } from "@/lib/api/warm-up";
import { CardBack } from "./card-back";

const CARDS = 5;

/** The label while a recommendation request is on a second or third try: the database is reading from cold. */
const WARMING_UP_LABEL = "Warming up";

/**
 * A small stack of cards shuffling while the database is working: alternate cards split left and right and settle
 * back. It sits in the middle of a dimmed screen, so the thinking phase is the only thing on show and nothing
 * underneath can be tapped or swiped by accident. It lasts only as long as the work takes; with reduced motion it's a
 * still, fanned stack. `detail` is one sentence under the label on what is happening; `loader` adds a sweeping pill
 * bar for work with no steps to count. While a recommendation request is being retried (`warm-up.ts`) the label says
 * "Warming up" instead, so a slow first load reads as work in progress, not as a fault.
 */
export function ShuffleDeck({
  label,
  detail,
  loader = false,
  id,
  className,
}: {
  label: string;
  detail?: string;
  loader?: boolean;
  id?: string;
  className?: string;
}) {
  const reduceMotion = useReducedMotion();
  const shown = useWarmingUp() ? WARMING_UP_LABEL : label;

  return (
    <div
      id={id}
      role="status"
      aria-label={shown}
      // A tour waits behind it (`tour-dom.ts`): nothing on the page is ready to explain yet.
      data-shuffle
      className={cn(
        "fixed inset-0 z-[60] flex touch-none flex-col items-center justify-center gap-4 overscroll-contain bg-background/80 backdrop-blur-sm",
        className,
      )}
    >
      <div className="relative w-28">
        {Array.from({ length: CARDS }, (_, i) => {
          const side = i % 2 === 0 ? -1 : 1;
          const rest = { x: i * 2, y: -i * 2, rotate: (i - 2) * 1.5 };
          return (
            <motion.div
              key={i}
              className={cn(i > 0 && "absolute inset-0")}
              style={{ zIndex: CARDS - i }}
              initial={rest}
              animate={
                reduceMotion
                  ? rest
                  : {
                      x: [rest.x, side * (40 + i * 4), rest.x],
                      y: [rest.y, -16 - i * 3, rest.y],
                      rotate: [rest.rotate, side * 10, rest.rotate],
                    }
              }
              transition={
                reduceMotion
                  ? { duration: 0 }
                  : { duration: 1.1, ease: "easeInOut", repeat: Infinity, delay: i * 0.07, times: [0, 0.45, 1] }
              }
            >
              <CardBack sizes="112px" eager />
            </motion.div>
          );
        })}
      </div>
      <p className="text-sm font-semibold text-muted-foreground">{shown}</p>
      {detail && <p className="max-w-xs text-center text-sm text-muted-foreground">{detail}</p>}
      {loader && <ProgressBar value={null} label={shown} className="w-48" />}
    </div>
  );
}
