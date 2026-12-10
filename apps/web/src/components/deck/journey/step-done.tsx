"use client";

import { useEffect, useRef } from "react";
import { SwipeDone } from "./single-swipe";
import type { DeckJourney } from "./use-deck-journey";

/**
 * A step with nothing left to do (owner, 2026-12-09: no "nothing left, Next" screens). While it is the furthest step
 * the round has reached it moves on by itself; one the player came back to through the stepper stays and says so in
 * one line, with no button: the stepper is the way on.
 */
export function StepDone({ journey, message, onNext }: { journey: DeckJourney; message: string; onNext: () => void }) {
  const state = journey.state;
  const moving = state !== null && state.phase === state.reached;
  const next = useRef(onNext);
  /** Moves on once: a remount in development runs the effect twice. */
  const moved = useRef(false);
  useEffect(() => {
    next.current = onNext;
  });
  useEffect(() => {
    if (!moving || moved.current) return;
    moved.current = true;
    next.current();
  }, [moving]);
  return <SwipeDone message={message} />;
}
