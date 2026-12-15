"use client";

import type { ReactNode } from "react";
import { AnimatePresence, motion, useReducedMotion, type Variants } from "motion/react";
import { EASE_TABLE } from "@/lib/constants";

/** What the player did to the cards on the stage: took the move (Swap), or passed on it (Skip). */
export type Decision = "accept" | "pass";

/** How far the answered cards travel as they leave, and the next ones as they come in. */
const LEAVE_UP_PX = 24;
const ENTER_UP_PX = 16;
const LEAVE_SIDE_PX = 40;
const ENTER_SIDE_PX = 32;
/** Answered cards shrink a touch as they go into the deck, as a card does when it is put down on the pile. */
const INTO_DECK_SCALE = 0.96;
/** Leaving is quicker than arriving: the answer is done, the next pair is what the eye should rest on. */
export const STAGE_LEAVE_S = 0.14;
const ENTER_S = 0.24;

/**
 * Taken cards rise into the deck (the deck bar sits above the round); passed ones slide off to the left, as cards set
 * aside. The next ones come in from where they were dealt: from below after a take, from the right after a pass.
 */
const STAGE: Variants = {
  enter: (last: Decision) => (last === "accept" ? { opacity: 0, y: ENTER_UP_PX } : { opacity: 0, x: ENTER_SIDE_PX }),
  rest: { opacity: 1, x: 0, y: 0, scale: 1, transition: { duration: ENTER_S, ease: EASE_TABLE } },
  leave: (last: Decision) => ({
    opacity: 0,
    ...(last === "accept" ? { y: -LEAVE_UP_PX, scale: INTO_DECK_SCALE } : { x: -LEAVE_SIDE_PX }),
    transition: { duration: STAGE_LEAVE_S, ease: "easeIn" },
  }),
};

/**
 * The cards a decision answers (Fix's pair, Swap's pair), moved off the table and the next ones dealt on when the
 * player decides. `turn` counts the decisions: only a new one plays the move, so browsing with ‹ › or a swipe (which
 * turns the card over in place) never does. The buttons stay outside the stage, still, under the thumb.
 *
 * Under reduced motion the cards change in place.
 */
export function DecisionStage({
  turn,
  last,
  className,
  children,
}: {
  turn: number;
  last: Decision;
  className?: string;
  children: ReactNode;
}) {
  const reduceMotion = useReducedMotion() ?? false;
  if (reduceMotion) return <div className={className}>{children}</div>;
  return (
    <AnimatePresence mode="wait" initial={false} custom={last}>
      <motion.div key={turn} custom={last} variants={STAGE} initial="enter" animate="rest" exit="leave" className={className}>
        {children}
      </motion.div>
    </AnimatePresence>
  );
}
