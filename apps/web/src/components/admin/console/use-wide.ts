"use client";

import { useSyncExternalStore } from "react";

/** From here a list and its record sit side by side, and tables have their columns (Tailwind's `lg` and `sm`). */
const QUERIES = { split: "(min-width: 64rem)", table: "(min-width: 40rem)" } as const;

/** Whether the window has the room for a layout. The console renders in the browser only, so there is no server answer. */
export function useWide(layout: keyof typeof QUERIES): boolean {
  return useSyncExternalStore(
    (onChange) => {
      const query = window.matchMedia(QUERIES[layout]);
      query.addEventListener("change", onChange);
      return () => query.removeEventListener("change", onChange);
    },
    () => window.matchMedia(QUERIES[layout]).matches,
    () => true,
  );
}
