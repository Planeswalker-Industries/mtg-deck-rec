"use client";

import { useEffect, useRef, type CSSProperties } from "react";
import { cn } from "cn";
import { ProgressBar } from "@/components/ui/progress-bar";
import { useWarmingUp } from "@/lib/api/warm-up";
import { CardBack } from "./card-back";

const CARDS = 5;
/** Each card leaves a beat after the one above it, so the split ripples down the stack. */
const SHUFFLE_STAGGER_S = 0.07;
/** At rest the stack fans a little: each card sits this far right and up of the one above it. */
const REST_STEP_PX = 2;
/** And turns this much more than the one above it, around the middle card. */
const REST_TILT_DEG = 1.5;
/** The middle card of the five, the one that sits square at rest. */
const MIDDLE_CARD = 2;
/** How far a card splits to its side, each lower card a little further, so the halves spread like a riffle. */
const SPLIT_X_PX = 40;
const SPLIT_X_STEP_PX = 4;
/** How far a card lifts as it splits, each lower card a little higher. */
const SPLIT_LIFT_PX = 16;
const SPLIT_LIFT_STEP_PX = 3;
/** How far a split card tips toward its side. */
const SPLIT_TILT_DEG = 10;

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
  const shown = useWarmingUp() ? WARMING_UP_LABEL : label;

  return (
    <div
      id={id}
      role="status"
      aria-label={shown}
      // A tour waits behind it (`tour-dom.ts`): nothing on the page is ready to explain yet.
      data-shuffle
      className={cn(
        "fixed inset-0 z-60 flex touch-none flex-col items-center justify-center gap-4 overscroll-contain bg-background/80 backdrop-blur-sm",
        className,
      )}
    >
      <ShuffleStack />
      <p className="text-sm font-semibold text-muted-foreground">{shown}</p>
      {detail && <p className="max-w-xs text-center text-sm text-muted-foreground">{detail}</p>}
      {loader && <ProgressBar value={null} label={shown} className="w-48" />}
    </div>
  );
}

/** One card's rest and split pose, as the custom properties `shuffle-split` (globals.css) moves it between. */
function cardPose(i: number): CSSProperties {
  const side = i % 2 === 0 ? -1 : 1;
  const rest = { x: i * REST_STEP_PX, y: -i * REST_STEP_PX, tilt: (i - MIDDLE_CARD) * REST_TILT_DEG };
  const restTransform = `translate(${rest.x}px, ${rest.y}px) rotate(${rest.tilt}deg)`;
  return {
    zIndex: CARDS - i,
    // The still pose under the animation, and all reduced motion shows.
    transform: restTransform,
    animationDelay: `${i * SHUFFLE_STAGGER_S}s`,
    "--rest": restTransform,
    "--split": `translate(${side * (SPLIT_X_PX + i * SPLIT_X_STEP_PX)}px, ${-(SPLIT_LIFT_PX + i * SPLIT_LIFT_STEP_PX)}px) rotate(${side * SPLIT_TILT_DEG}deg)`,
  } as CSSProperties;
}

/**
 * The shuffling stack on its own: five card backs that split left and right and settle back, or a still fanned stack
 * with reduced motion. A CSS animation, so a page's loading fallback shuffles from the server's HTML before (or
 * without) hydrating. Once mounted, every stack's loop is set to the page's clock, so a stack that replaces another (a
 * page handing its loading from the server to the browser, `PageLoading`) carries on the same beat.
 */
export function ShuffleStack() {
  const stack = useRef<HTMLDivElement>(null);

  useEffect(() => {
    // The document timeline's zero: every stack on the page then runs the same loop, each card at its own delay.
    for (const animation of stack.current?.getAnimations({ subtree: true }) ?? []) animation.startTime = 0;
  }, []);

  return (
    <div ref={stack} className="relative w-28">
      {Array.from({ length: CARDS }, (_, i) => (
        <div key={i} className={cn("animate-shuffle-split", i > 0 && "absolute inset-0")} style={cardPose(i)}>
          <CardBack sizes="112px" eager />
        </div>
      ))}
    </div>
  );
}
