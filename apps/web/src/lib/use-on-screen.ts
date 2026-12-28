"use client";

import { useCallback, useLayoutEffect, useRef } from "react";

/**
 * Whether this page is the one on screen, for a handler that waited: Next keeps a left page mounted but hidden (Activity),
 * and one the player has left must not take them anywhere.
 */
export function useOnScreen(): () => boolean {
  const onScreen = useRef(false);
  useLayoutEffect(() => {
    onScreen.current = true;
    return () => {
      onScreen.current = false;
    };
  }, []);
  return useCallback(() => onScreen.current, []);
}
