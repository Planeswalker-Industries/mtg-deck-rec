"use client";

import { useRef, type MouseEvent, type PointerEvent } from "react";
import { animate, useMotionValue, useReducedMotion, useTransform, type MotionValue } from "motion/react";
import { notifyTour } from "@/components/tour/tour-provider";

/** How far a finger has to travel for a swipe to browse: past a stray wobble, under half a phone card. */
const BROWSE_SWIPE_MIN_PX = 48;
/** A quick flick browses even when it is short. */
const BROWSE_FLICK_PX_PER_MS = 0.5;
/** Travel before a drag counts as horizontal or vertical: a finger's first few pixels go any way. */
const DIRECTION_SLOP_PX = 8;
/** How far a drag toward a side with nothing there follows the finger, so it reads as the end of the list. */
const END_RESISTANCE = 0.25;
/** The card leans this far at `TILT_AT_PX` of travel, as a card pushed across a table by one corner does. */
const TILT_DEG = 6;
const TILT_AT_PX = 160;
/**
 * Where the next card comes in from after a browse: the side the finger pushed away from, a short slide rather than
 * the whole width, so it reads as the next card off the pile and not a page turn.
 */
const ENTER_FROM_PX = 56;
/** The spring that brings a card to rest: settles in about 0.3 s with a hint of overshoot, never a wobble. */
const REST_SPRING = { type: "spring", stiffness: 520, damping: 38, mass: 0.9 } as const;

interface Drag {
  pointerId: number;
  x: number;
  y: number;
  at: number;
  horizontal: boolean;
}

/**
 * A horizontal swipe that browses a list of cards: left shows the next card, right the previous. Touch and pen only;
 * a mouse keeps its clicks and the arrow keys. The bound element follows the finger and leans with it (motion values,
 * so a drag never re-renders the step), a mostly vertical drag is left to the page to scroll (`touch-pan-y`), and a
 * short drag, or one toward a side with nothing there, springs back.
 *
 * A browse that lands brings the next card in from the side the finger pushed away from. `next` and `previous` do the
 * same for the ‹ › buttons and the arrow keys, so every way of browsing moves the card the same way. Under reduced
 * motion the card follows the finger without leaning and snaps back, and browses change the card in place.
 *
 * The bound element must be a `motion` element (its `style` carries motion values). `tourTarget` names its `data-tour`
 * id: a swipe that browses tells the tours (`notifyTour`).
 */
export function useBrowseSwipe({
  onNext,
  onPrevious,
  canNext,
  canPrevious,
  tourTarget,
}: {
  onNext: () => void;
  onPrevious: () => void;
  canNext: boolean;
  canPrevious: boolean;
  tourTarget?: string;
}) {
  const drag = useRef<Drag | null>(null);
  // A swipe ends with a pointerup over the card, which would also fire a click on whatever is under the finger.
  const swiped = useRef(false);
  const reduceMotion = useReducedMotion() ?? false;
  const x = useMotionValue(0);
  const tilt = useTransform(x, [-TILT_AT_PX, 0, TILT_AT_PX], [-TILT_DEG, 0, TILT_DEG]);
  const level = useMotionValue(0);

  const rest = () => {
    if (reduceMotion) x.jump(0);
    else void animate(x, 0, REST_SPRING);
  };
  /** The new card comes in from the side opposite `towards` (-1: browsing on, so it comes in from the right). */
  const enter = (towards: -1 | 1) => {
    if (reduceMotion) {
      x.jump(0);
      return;
    }
    x.jump(-towards * ENTER_FROM_PX);
    void animate(x, 0, REST_SPRING);
  };
  const next = () => {
    if (!canNext) return;
    onNext();
    enter(-1);
  };
  const previous = () => {
    if (!canPrevious) return;
    onPrevious();
    enter(1);
  };

  const bind = {
    onPointerDownCapture: (e: PointerEvent) => {
      swiped.current = false;
      if (e.pointerType === "mouse" || !e.isPrimary) return;
      drag.current = { pointerId: e.pointerId, x: e.clientX, y: e.clientY, at: e.timeStamp, horizontal: false };
    },
    onPointerMove: (e: PointerEvent) => {
      const start = drag.current;
      if (!start || start.pointerId !== e.pointerId) return;
      const moveX = e.clientX - start.x;
      const moveY = e.clientY - start.y;
      if (!start.horizontal) {
        if (Math.max(Math.abs(moveX), Math.abs(moveY)) < DIRECTION_SLOP_PX) return;
        // A mostly vertical drag is a scroll, not a swipe.
        if (Math.abs(moveY) > Math.abs(moveX)) {
          drag.current = null;
          return;
        }
        start.horizontal = true;
        x.stop();
      }
      const blocked = (moveX < 0 && !canNext) || (moveX > 0 && !canPrevious);
      x.set(blocked ? moveX * END_RESISTANCE : moveX);
    },
    onPointerUp: (e: PointerEvent) => {
      const start = drag.current;
      if (!start || start.pointerId !== e.pointerId) return;
      drag.current = null;
      const moveX = e.clientX - start.x;
      const elapsed = Math.max(1, e.timeStamp - start.at);
      const far = Math.abs(moveX) >= BROWSE_SWIPE_MIN_PX;
      const flick = start.horizontal && Math.abs(moveX) / elapsed >= BROWSE_FLICK_PX_PER_MS;
      if (!start.horizontal || !(far || flick)) {
        rest();
        return;
      }
      swiped.current = true;
      const browsed = moveX < 0 ? canNext : canPrevious;
      if (!browsed) {
        rest();
        return;
      }
      if (moveX < 0) onNext();
      else onPrevious();
      enter(moveX < 0 ? -1 : 1);
      if (tourTarget) notifyTour(tourTarget, "swipe");
    },
    onPointerCancel: () => {
      drag.current = null;
      rest();
    },
    onClickCapture: (e: MouseEvent) => {
      if (!swiped.current) return;
      swiped.current = false;
      e.preventDefault();
      e.stopPropagation();
    },
    style: { x, rotate: reduceMotion ? level : tilt } satisfies Record<string, MotionValue<number>>,
    // Leans about its foot, as a card slid across the table does.
    className: "touch-pan-y origin-bottom",
  };

  return { bind, next, previous };
}

/** What `useBrowseSwipe` binds to the swiped element: spread it on a `motion` element, `className` merged with its own. */
export type BrowseSwipeBind = ReturnType<typeof useBrowseSwipe>["bind"];
