import { useSyncExternalStore } from "react";

/** Tailwind's `lg`, from which the compared pair's cards grow past 244 px (`PAIR_VARS`). */
const WIDE_PAIR_QUERY = "(min-width: 64rem)";

const subscribe = (onChange: () => void) => {
  const media = window.matchMedia(WIDE_PAIR_QUERY);
  media.addEventListener("change", onChange);
  return () => media.removeEventListener("change", onChange);
};

/**
 * The image the compared pair loads: `large` from `lg`, where a card is shown up to 320 px wide and `normal` would blur
 * on a 2x screen, `normal` below it, where a phone would pay for pixels it can't show.
 */
export function usePairVariant(): "normal" | "large" {
  return useSyncExternalStore(
    subscribe,
    () => (window.matchMedia(WIDE_PAIR_QUERY).matches ? "large" : "normal"),
    () => "normal",
  );
}
