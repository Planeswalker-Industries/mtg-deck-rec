"use client";

import { useLayoutEffect } from "react";

/**
 * Set on <html> while the deck tool's round is on screen, where the site alert must not move: `SiteAlertBar` hides News
 * (`in-data-deck-workspace`) and stands Heads up and Problem still (`alert-still`, globals.css).
 */
const DECK_WORKSPACE_ATTR = "data-deck-workspace";

/**
 * Marks the page as the deck workspace for as long as it is mounted and shown. Next keeps a left page mounted but hidden
 * (Activity) and runs effect cleanups then, so the ticker is back as soon as the player is elsewhere. A layout effect:
 * the alert changes in the same paint as the round appears.
 */
export function DeckWorkspaceMark() {
  useLayoutEffect(() => {
    document.documentElement.setAttribute(DECK_WORKSPACE_ATTR, "");
    return () => document.documentElement.removeAttribute(DECK_WORKSPACE_ATTR);
  }, []);
  return null;
}
