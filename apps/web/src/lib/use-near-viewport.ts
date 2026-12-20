"use client";

import { useEffect, useState, type RefObject } from "react";

/**
 * How far past the window's edge an element counts as near: half a screen, about two rows of a phone's card grid
 * ahead. The browser's own lazy loading reaches 1,250–2,500 px, which on a card or commander page fetches three or four
 * screens of 90 KB card images before the page's main art has painted.
 */
const NEAR_MARGIN = "50% 0px";

/** Called once when its element first comes near; dropped after. */
const callbacks = new WeakMap<Element, () => void>();
let observer: IntersectionObserver | null = null;

/**
 * One observer for every element (motion's `useInView` makes one per element, and a collection grid holds thousands).
 * No `scrollMargin`: Chrome adds it to the root margin for the page itself, doubling the reach. Inside a scrolling
 * panel the margin doesn't reach, so a card there loads as it scrolls into the panel.
 */
function nearObserver(): IntersectionObserver {
  observer ??= new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        observer?.unobserve(entry.target);
        callbacks.get(entry.target)?.();
        callbacks.delete(entry.target);
      }
    },
    { rootMargin: NEAR_MARGIN },
  );
  return observer;
}

/**
 * True once the element has come within `NEAR_MARGIN` of the window, and from then on: for an image that should not
 * load until the visitor could scroll to it. False in the server render and until the browser has looked, so the HTML
 * carries no request for it. `skip` answers true at once (an image that must load now).
 */
export function useNearViewport(ref: RefObject<Element | null>, skip = false): boolean {
  const [near, setNear] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (skip || near || !el) return;
    const io = nearObserver();
    callbacks.set(el, () => setNear(true));
    io.observe(el);
    return () => {
      io.unobserve(el);
      callbacks.delete(el);
    };
  }, [ref, skip, near]);
  return skip || near;
}
