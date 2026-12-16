"use client";

import { useLayoutEffect, useRef, useSyncExternalStore, type RefObject } from "react";

/**
 * The gap between one plate's flip and the next. A plate takes 680 ms to land, so about a dozen are in the air at once:
 * a phone screen of plates, a wave running down the board from flip to settle, rather than one block rising together.
 */
const CASCADE_STEP_MS = 55;
/** Gaps between plates on one row of a grid are a few px; anything closer than this in `top` counts as the same row. */
const SAME_ROW_PX = 4;

/** When the next plate in the queue may start flipping. */
let nextSlotAt = 0;
let observer: IntersectionObserver | null = null;

function reducedMotion(): boolean {
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/**
 * Starts every plate that came into view in one pass, top to bottom and left to right, each a step after the one before
 * it. A plate that arrives while a cascade is still running joins its end.
 */
function onIntersect(entries: IntersectionObserverEntry[]) {
  const shown = entries
    .filter((e) => e.isIntersecting)
    .sort((a, b) => {
      const dy = a.boundingClientRect.top - b.boundingClientRect.top;
      return Math.abs(dy) > SAME_ROW_PX ? dy : a.boundingClientRect.left - b.boundingClientRect.left;
    });
  const now = performance.now();
  for (const entry of shown) {
    const el = entry.target as HTMLElement;
    observer?.unobserve(el);
    const startAt = Math.max(nextSlotAt, now);
    nextSlotAt = startAt + CASCADE_STEP_MS;
    el.style.setProperty("--cascade-delay", `${Math.round(startAt - now)}ms`);
    el.dataset.cascade = "run";
  }
}

function plateObserver(): IntersectionObserver {
  observer ??= new IntersectionObserver(onIntersect);
  return observer;
}

function finish(el: HTMLElement) {
  delete el.dataset.cascade;
  el.style.removeProperty("--cascade-delay");
}

const noSubscribe = () => () => {};

/**
 * Deals a card plate in like a departures board: hidden until it scrolls into view, then flipped down, lifted, slapped
 * onto the table and settled (the `plate-cascade` keyframes in globals.css). Plates that came with the server's HTML are
 * already on screen, so they stay put; plates a visitor's action brings (a build, a view toggle, a card added) cascade.
 */
export function usePlateCascade(ref: RefObject<HTMLElement | null>) {
  // True only in the render that hydrates server HTML; the ref keeps the first render's answer.
  const hydrating = useSyncExternalStore(
    noSubscribe,
    () => false,
    () => true,
  );
  const fromServer = useRef(hydrating);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || fromServer.current || reducedMotion()) return;
    el.dataset.cascade = "wait";
    const io = plateObserver();
    io.observe(el);
    const done = (e: AnimationEvent) => {
      if (e.target === el && e.animationName === "plate-cascade") finish(el);
    };
    el.addEventListener("animationend", done);
    el.addEventListener("animationcancel", done);
    return () => {
      io.unobserve(el);
      el.removeEventListener("animationend", done);
      el.removeEventListener("animationcancel", done);
      finish(el);
    };
  }, [ref]);
}
