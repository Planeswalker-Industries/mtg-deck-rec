"use client";

import { useEffect } from "react";
import { UNTAKEN, signInReturnReducer, takesUpNow, type SignInReturn, type SignInReturnAction } from "@mtg/core/journey";
import { useLiveReducer } from "@/lib/use-live-reducer";

/**
 * Finishes what a player asked for before they signed in (`SignInReturn`), once: a save (`pending-save.ts`) or a copy
 * (`pending-copy.ts`). `retry` runs a failed one again.
 */
export function useSignInReturn<Kept>({
  asked,
  signedIn,
  take,
  run,
}: {
  /** The address says they are back from asking. */
  asked: boolean;
  /** Known to be signed in; false while that is still being read. */
  signedIn: boolean;
  /** Takes what this browser kept, clearing it there; null when it kept nothing. */
  take: () => Kept | null;
  /** Does it. Resolves to why it couldn't be done, or null. */
  run: (kept: Kept) => Promise<string | null>;
}): { state: SignInReturn<Kept>; retry: () => void } {
  const { state, now, send } = useLiveReducer<SignInReturn<Kept>, SignInReturnAction<Kept>>(signInReturnReducer, UNTAKEN);

  function start(next: SignInReturn<Kept>) {
    if (next.status === "running") void run(next.kept).then((message) => send({ type: "finished", message }));
  }

  useEffect(() => {
    // Read as it is now: a page brought back runs its effects again, and must not take twice.
    if (takesUpNow(now(), { asked, signedIn })) start(send({ type: "taken", kept: take() }));
    // `take` and `run` are new with every render; the state keeps this to one run.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [asked, signedIn]);

  return {
    state,
    retry: () => {
      if (now().status === "failed") start(send({ type: "retried" }));
    },
  };
}
