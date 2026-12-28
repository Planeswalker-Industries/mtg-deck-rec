import { useEffect, useRef } from "react";
import type { Route } from "next";

/** Marks the history entries open overlays push, with how many overlays deep each one sits. */
const OVERLAY_DEPTH_KEY = "overlayDepth";

/** The overlays Back closes that are open now, bottom first. An overlay's depth is its place here plus one. */
const openOverlays: { close: () => void }[] = [];
let watchingPops = false;
/**
 * A closing overlay drops its entry in a microtask, so an overlay that opens in the same commit takes the entry over
 * instead. React's dev Strict Mode unmounts and remounts every effect once on mount: an immediate `history.back()` there
 * lands after the remount's push and closes the overlay it just opened. A microtask still runs before any navigation.
 */
let pendingBack: { cancelled: boolean } | null = null;
/** A closing overlay's step back was asked for and hasn't landed: its entry is still the current one. */
let steppingBack = false;

function depthOf(state: unknown): number {
  const depth = state !== null && typeof state === "object" ? (state as Record<string, unknown>)[OVERLAY_DEPTH_KEY] : undefined;
  return typeof depth === "number" ? depth : 0;
}

/**
 * Closes every overlay above the entry Back landed on, topmost first. The pop an overlay makes itself when it closes
 * another way (see `useCloseOnBack`) lands at the depth the stack already has, so it closes nothing. The entry is read as it
 * is now, not from the event: Next may have drawn the page by then, with an overlay left open on it back over that entry.
 */
function onPopState() {
  steppingBack = false;
  const depth = depthOf(window.history.state);
  while (openOverlays.length > depth) openOverlays.pop()?.close();
}

/**
 * Whether the current history entry is the page's own rather than an overlay's over it. An overlay's entry that outlived it
 * (a reload while it was open) is the page's from then on.
 */
export function isPageEntry(): boolean {
  return depthOf(window.history.state) === 0 || (openOverlays.length === 0 && pendingBack === null && !steppingBack);
}

/**
 * Follows a link out of an open overlay (the enlarged card's page). The open overlays let go of their history entries
 * without stepping back, so their unmounting never races the navigation, and `navigate` should replace the topmost one:
 * Back from the new page then lands on the page the overlay was opened over.
 */
export function leaveOverlays(navigate: () => void) {
  openOverlays.length = 0;
  navigate();
}

/**
 * The same for a sheet that takes the player somewhere itself, once its work is done. Back may have dropped its entry
 * meanwhile, as from a sheet that stays up while it saves: the page it lies over then keeps its own.
 */
export function leaveSheet(router: { push: (href: Route) => void; replace: (href: Route) => void }, href: Route) {
  const isOverPage = !isPageEntry();
  leaveOverlays(() => (isOverPage ? router.replace(href) : router.push(href)));
}

/**
 * Makes the browser's Back button close an overlay (an enlarged card, a sheet) instead of leaving the page. While
 * `open`, the overlay holds a history entry at the same URL: Next copies its router state onto it, so nothing
 * navigates. Back closes the topmost overlay only; closing it any other way drops its entry again.
 *
 * A link inside one navigates through `leaveOverlays`: closing the overlay as it went would race its `history.back()`.
 */
export function useCloseOnBack(open: boolean, onClose: () => void) {
  const close = useRef(onClose);
  useEffect(() => {
    close.current = onClose;
  });
  useEffect(() => {
    if (!open) return;
    if (!watchingPops) {
      window.addEventListener("popstate", onPopState);
      watchingPops = true;
    }
    const overlay = { close: () => close.current() };
    openOverlays.push(overlay);
    const depth = openOverlays.length;
    if (!steppingBack && depthOf(window.history.state) === depth) {
      // An entry another overlay let go of sits at this depth, or this one's from before the page was left: it is kept.
      if (pendingBack) pendingBack.cancelled = true;
      pendingBack = null;
    } else {
      window.history.pushState({ [OVERLAY_DEPTH_KEY]: depth }, "");
    }
    return () => {
      const index = openOverlays.indexOf(overlay);
      // Back closed it, and its entry is already gone.
      if (index === -1) return;
      openOverlays.splice(index, 1);
      // Closed some other way (a tap, Escape, the view moving on): drop its entry while it is still the current one.
      if (depthOf(window.history.state) === depth && !pendingBack) {
        const drop = { cancelled: false };
        pendingBack = drop;
        queueMicrotask(() => {
          if (drop.cancelled) return;
          pendingBack = null;
          steppingBack = true;
          window.history.back();
        });
      }
    };
  }, [open]);
}
