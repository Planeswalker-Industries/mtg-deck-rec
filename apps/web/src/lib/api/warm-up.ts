import { useEffect, useState, useSyncExternalStore } from "react";

/**
 * Whether a recommendation request is being retried after a failed first try (`post` in `real.ts`), for the shuffling
 * deck's warming-up lines. A count rather than a flag, since requests run in parallel.
 */
let retrying = 0;
const listeners = new Set<() => void>();

function emit() {
  for (const listener of listeners) listener();
}

/** Marks a retry as started; call the returned function once it has finished, however it ended. */
export function startWarmUp(): () => void {
  retrying += 1;
  emit();
  let done = false;
  return () => {
    if (done) return;
    done = true;
    retrying -= 1;
    emit();
  };
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * The accessible name while a recommendation request is on a second or third try (the database is reading from cold):
 * said once, plainly, while the screen cycles through `WARMING_UP_PHRASES`.
 */
export const WARMING_UP_LABEL = "Warming up";

/** What the screen says while it warms up, one after another (owner, 2026-12-19: "Warming up is boring"). */
export const WARMING_UP_PHRASES = [
  "Stacking the deck…",
  "Exiling opponent commanders…",
  "Landlocked for 8 turns…",
  "Reticulating splines…",
  "Aggressively gesticulating…",
  "Standing there… MENACINGLY",
  "Shuffling seven times, to be sure…",
  "Holding priority…",
  "Cracking a fetch land…",
  "Paying the 1 for Rhystic Study…",
  "Waiting out the combo player's turn…",
  "Responding to the trigger…",
  "Rolling for turn order…",
  "Double-sleeving the foils…",
  "Counting to 100. Again…",
] as const;

/** How long each warming-up line stays: long enough to read and smile at, short enough that a slow wait keeps moving. */
const WARMING_UP_PHRASE_MS = 2400;

/** True while any recommendation request is on its second or third try. */
export function useWarmingUp(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => retrying > 0,
    () => false,
  );
}

/** The warming-up line to show while a request is being retried, the next one every few seconds; null otherwise. */
export function useWarmingUpPhrase(): string | null {
  const warming = useWarmingUp();
  const [index, setIndex] = useState(0);
  useEffect(() => {
    if (!warming) return;
    const timer = setInterval(() => setIndex((i) => (i + 1) % WARMING_UP_PHRASES.length), WARMING_UP_PHRASE_MS);
    return () => clearInterval(timer);
  }, [warming]);
  return warming ? (WARMING_UP_PHRASES[index] ?? null) : null;
}
