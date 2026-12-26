"use client";

import { useLayoutEffect, useRef } from "react";

/**
 * Next keeps a left page mounted but hidden (Activity) and shows it again on Back with its state as it was. Layout effects
 * are cleaned up as it is hidden, so this is where a busy state set just before leaving ("Saving…", "Copying…") is put
 * back, or the button is still disabled when the player returns.
 */
export function useResetWhenHidden(reset: () => void) {
  const latest = useRef(reset);
  useLayoutEffect(() => {
    latest.current = reset;
  });
  // The latest reset, not the one this effect started with.
  useLayoutEffect(() => () => latest.current(), []);
}
