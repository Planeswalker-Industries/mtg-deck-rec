import { useSyncExternalStore } from "react";

/**
 * Whether a recommendation request is being retried after a failed first try (`post` in `real.ts`), for the shuffling
 * deck's "Warming up" label. A count rather than a flag, since requests run in parallel.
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

/** The label while a recommendation request is on a second or third try: the database is reading from cold. */
export const WARMING_UP_LABEL = "Warming up";

/** True while any recommendation request is on its second or third try. */
export function useWarmingUp(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => retrying > 0,
    () => false,
  );
}
