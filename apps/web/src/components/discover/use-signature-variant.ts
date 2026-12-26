import { useSyncExternalStore } from "react";

/** Tailwind's `md`, from which matches lie two across and a signature card grows past 73 px, where `small` blurs. */
const WIDE_MATCH_QUERY = "(min-width: 48rem)";

const subscribe = (onChange: () => void) => {
  const media = window.matchMedia(WIDE_MATCH_QUERY);
  media.addEventListener("change", onChange);
  return () => media.removeEventListener("change", onChange);
};

/** The image a match's signature cards load: a phone's thumbnails stay `small`, so its results cost little data. */
export function useSignatureVariant(): "small" | "normal" {
  return useSyncExternalStore(
    subscribe,
    () => (window.matchMedia(WIDE_MATCH_QUERY).matches ? "normal" : "small"),
    () => "small",
  );
}
