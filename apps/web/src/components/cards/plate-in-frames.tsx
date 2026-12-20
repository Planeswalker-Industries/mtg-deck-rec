"use client";

import { useEffect, useState, type ReactNode } from "react";
import { onFrame } from "./ink-frames";

/**
 * Plates a list mounts at once, from its top: about a desktop screen of three columns, so the first view is whole from
 * the first paint, and a short list (a search's matches) never waits a frame.
 */
export const FIRST_SCREEN_PLATES = 36;
/**
 * Plates mounted each frame after that. An ink plate costs about 10 ms to build, style and lay out at a 4x CPU slowdown,
 * so a few a frame keep each frame short while a long list fills in below the screen. On /collection with 1,099 cards
 * (4x slowdown), 4 a frame blocked the page 2.6 s in all against 3.5 s for 8 and 6.7 s for every plate at once.
 */
const PLATES_PER_FRAME = 4;

/** Plates waiting for their turn, in the order they mounted (the list's order): each one's reveal. */
const waiting = new Set<() => void>();
let queued = false;

function revealSome() {
  queued = false;
  let revealed = 0;
  for (const reveal of waiting) {
    if (revealed >= PLATES_PER_FRAME) break;
    waiting.delete(reveal);
    reveal();
    revealed += 1;
  }
  queueReveal();
}

function queueReveal() {
  if (queued || waiting.size === 0) return;
  queued = true;
  onFrame(revealSome);
}

/**
 * One plate of a long list, mounted in its turn: `immediate` ones (the first screen) at once, the rest a few a frame,
 * in list order, instead of every plate in one task (a 1,000-card collection froze the page for seconds). Each waits
 * as a `PlatePlaceholder` of the same size, so the list keeps its shape, and only the plates whose turn came re-render.
 * A plate that leaves (filtered out, its group closed) unmounts, so one that comes back waits its turn again.
 */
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
  return shown ? children : <PlatePlaceholder leaving={leaving} onGone={onGone} />;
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
