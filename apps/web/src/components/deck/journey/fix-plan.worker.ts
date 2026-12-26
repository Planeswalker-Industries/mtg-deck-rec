/// <reference lib="webworker" />

import { planFixes, type FixInput, type FixMove } from "@mtg/core/journey";

/**
 * Works out "Preview fixes" off the main thread (`use-fix-plan.ts`): a plan tries thousands of trades and can take
 * seconds on a phone, and the page must go on scrolling and taking taps meanwhile. The engine is the same `planFixes`
 * the fallback runs; this file only moves where it runs.
 */

export interface FixPlanRequest {
  id: number;
  input: FixInput;
}

export type FixPlanResponse =
  /** Sent as soon as the script runs, so an error before it reads as a worker that can't start. */
  | { type: "ready" }
  | { type: "planned"; id: number; moves: FixMove[] }
  | { type: "failed"; id: number; name: string; message: string; stack?: string | undefined };

const scope = self as unknown as DedicatedWorkerGlobalScope;
const answer = (response: FixPlanResponse) => scope.postMessage(response);

scope.addEventListener("message", (event: MessageEvent<FixPlanRequest>) => {
  const { id, input } = event.data;
  try {
    answer({ type: "planned", id, moves: planFixes(input) });
  } catch (err) {
    // A plan that throws is a bug, but it must not leave the button waiting.
    const error = err instanceof Error ? err : new Error(String(err));
    answer({ type: "failed", id, name: error.name, message: error.message, stack: error.stack });
  }
});

answer({ type: "ready" });
