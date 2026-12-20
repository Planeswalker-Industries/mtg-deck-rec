"use client";

import { useEffect, useState, type ReactNode } from "react";
import { onFrame } from "./ink-frames";

/**
 * Plates a list mounts at once, from its top: about a desktop screen of three columns, so the first view is whole from
 * the first paint, and a short list (a search's matches) never waits a frame.
 */
export const FIRST_SCREEN_PLATES = 36;
/** Pockets (card images) a grid mounts at once: about a desktop screen of six columns, three rows. */
export const FIRST_SCREEN_POCKETS = 18;
/**
 * Items mounted each frame after that, adjusted as they go: a frame that took longer than a long task (50 ms, what the
 * browser counts as blocking input) halves the next frame's share, one well under it adds one. An ink plate costs about
 * 20 ms to build, style and lay out at a 4x CPU slowdown, a pocket a little more, so a slow phone settles on one or two
 * a frame and a fast desktop on many. On /collection with 1,099 cards (4x slowdown), a fixed 4 plates a frame blocked
 * the page 2.6 s in all against 3.5 s for 8 and 6.7 s for every plate at once.
 */
const START_PER_FRAME = 4;
const MAX_PER_FRAME = 16;
/** A frame longer than this halves the share: the browser's long-task line. */
const SLOW_FRAME_MS = 50;
/** A frame shorter than this grows the share by one. */
const FAST_FRAME_MS = 25;

/** Items waiting for their turn, in the order they mounted (the list's order): each one's reveal. */
const waiting = new Set<() => void>();
let queued = false;
let perFrame = START_PER_FRAME;
/** When the last share was revealed, while the queue is draining; null once it is empty. */
let lastRevealAt: number | null = null;

function revealSome() {
  queued = false;
  const now = performance.now();
  // The time since the last share is what that share cost (its render, style, layout and paint) plus a frame.
  if (lastRevealAt !== null) {
    const took = now - lastRevealAt;
    if (took > SLOW_FRAME_MS) perFrame = Math.max(1, Math.floor(perFrame / 2));
    else if (took < FAST_FRAME_MS) perFrame = Math.min(MAX_PER_FRAME, perFrame + 1);
  }
  let revealed = 0;
  for (const reveal of waiting) {
    if (revealed >= perFrame) break;
    waiting.delete(reveal);
    reveal();
    revealed += 1;
  }
  lastRevealAt = waiting.size > 0 ? now : null;
  queueReveal();
}

function queueReveal() {
  if (queued || waiting.size === 0) return;
  queued = true;
  onFrame(revealSome);
}

/**
 * One item of a long list, mounted in its turn: `immediate` ones (the first screen) at once, the rest a few a frame,
 * in list order, instead of every item in one task (a 1,000-card collection froze the page for seconds). Until its turn
 * it shows `waiting`, of about its size, so the list keeps its shape; only the items whose turn came re-render. An item
 * that leaves (filtered out, its group closed) unmounts, so one that comes back waits its turn again.
 */
export function InFrames({ immediate, waiting: placeholder, children }: { immediate: boolean; waiting: ReactNode; children: ReactNode }) {
  const [shown, setShown] = useState(immediate);
  useEffect(() => {
    if (shown) return;
    const reveal = () => setShown(true);
    waiting.add(reveal);
    queueReveal();
    return () => {
      waiting.delete(reveal);
    };
  }, [shown]);
  return shown ? children : placeholder;
}

/** A card plate in its turn (`InFrames`), blank paper until then (`PlatePlaceholder`). */
export function PlateInFrames({
  immediate,
  leaving,
  onGone,
  children,
}: {
  immediate: boolean;
  leaving: boolean;
  onGone: () => void;
  children: ReactNode;
}) {
  return (
    <InFrames immediate={immediate} waiting={<PlatePlaceholder leaving={leaving} onGone={onGone} />}>
      {children}
    </InFrames>
  );
}

/**
 * A plate not mounted yet: a plate's room (the default `h-12` plate) left as blank paper, as a plate is before its ink
 * paints in, so the plate seems to paint into place when its turn comes; hidden from assistive tech. One a filter hides
 * before it was mounted has nothing to erase, so it reports itself gone at once.
 */
function PlatePlaceholder({ leaving, onGone }: { leaving: boolean; onGone: () => void }) {
  useEffect(() => {
    if (leaving) onGone();
  }, [leaving, onGone]);
  return <li aria-hidden data-plate-placeholder className="h-12" />;
}
