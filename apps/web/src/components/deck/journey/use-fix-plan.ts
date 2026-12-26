"use client";

import { useEffect, useRef, useState } from "react";
import { planFixes, type FixInput, type FixMove } from "@mtg/core/journey";
import { reportClientError } from "@/lib/client-error-report";
import type { FixPlanRequest, FixPlanResponse } from "./fix-plan.worker";

/** The plan for the deck as it stands. */
export type FixPlan =
  | { status: "making" }
  | { status: "ready"; moves: readonly FixMove[] }
  /** No worker starts here: the plan is made when the player asks for it (`makeNow`). */
  | { status: "onPress" }
  | { status: "failed" };

/** Ticket areas: the worker itself, and the plan it was asked for. */
const WORKER_AREA = "deck.fix_plan_worker";
const PLAN_AREA = "deck.fix_plan";

/** A plan answered, with the input it was made from; null moves where making it failed. */
interface Answer {
  input: FixInput;
  moves: readonly FixMove[] | null;
}

/**
 * The plan behind "Preview fixes", made in a worker (`fix-plan.worker.ts`) as soon as `wanted`, so the button knows
 * whether there is one before it is pressed. A newer input ends the worker still on an older one, since a plan can't be
 * interrupted. Where no worker starts, `makeNow` plans on the main thread.
 */
export function useFixPlan(input: FixInput | null, wanted: boolean) {
  const [answer, setAnswer] = useState<Answer | null>(null);
  const [noWorker, setNoWorker] = useState(false);
  const workerRef = useRef<Worker | null>(null);
  /** The plan asked of the worker and not answered yet. */
  const asked = useRef<FixPlanRequest | null>(null);
  const nextId = useRef(0);
  const answered = answer !== null && answer.input === input ? answer : null;

  const stop = () => {
    workerRef.current?.terminate();
    workerRef.current = null;
    asked.current = null;
  };

  /** A new worker with its listeners, or null where one can't be made. */
  const start = (): Worker | null => {
    let worker: Worker;
    try {
      worker = new Worker(new URL("./fix-plan.worker.ts", import.meta.url));
    } catch (error) {
      reportClientError(WORKER_AREA, error);
      return null;
    }
    /** Whether its script has run. */
    let running = false;
    worker.addEventListener("message", (event: MessageEvent<FixPlanResponse>) => {
      running = true;
      const response = event.data;
      const request = asked.current;
      if (response.type === "ready" || workerRef.current !== worker || request?.id !== response.id) return;
      asked.current = null;
      if (response.type === "failed") {
        const { name, message, stack } = response;
        reportClientError(PLAN_AREA, Object.assign(new Error(message), { name, stack }));
      }
      setAnswer({ input: request.input, moves: response.type === "planned" ? response.moves : null });
    });
    worker.addEventListener("error", (event) => {
      if (workerRef.current !== worker) return;
      const request = asked.current;
      stop();
      reportClientError(WORKER_AREA, new Error(event.message || "The fix plan's worker stopped"), { context: { running } });
      // A script that never ran (a policy or a browser refused it) is no worker at all: the plan waits for the press.
      if (!running) setNoWorker(true);
      else if (request) setAnswer({ input: request.input, moves: null });
    });
    return worker;
  };

  useEffect(() => {
    // The worker is still on a deck that has moved on.
    if (asked.current && asked.current.input !== input) stop();
    if (!wanted || !input || noWorker || answered || asked.current) return;
    workerRef.current ??= typeof Worker === "undefined" ? null : start();
    const worker = workerRef.current;
    if (!worker) {
      // Queued rather than called here: an effect body must not set state synchronously.
      queueMicrotask(() => setNoWorker(true));
      return;
    }
    const request: FixPlanRequest = { id: ++nextId.current, input };
    try {
      worker.postMessage(request);
      asked.current = request;
    } catch (error) {
      // The input couldn't be copied to the worker, so none will take it.
      reportClientError(WORKER_AREA, error);
      stop();
      queueMicrotask(() => setNoWorker(true));
    }
    // `start` and `stop` only read refs and state setters; the answer to this input is read through `answered`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [input, wanted, noWorker, answered]);

  // The worker goes with the page. `stop` reads only refs, so the one from the first render serves.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => stop, []);

  /** The plan made here and now, for a page without a worker; null when it can't be made. */
  function makeNow(): readonly FixMove[] | null {
    if (!input) return null;
    if (answered) return answered.moves;
    try {
      const moves = planFixes(input);
      setAnswer({ input, moves });
      return moves;
    } catch (error) {
      reportClientError(PLAN_AREA, error);
      setAnswer({ input, moves: null });
      return null;
    }
  }

  const plan: FixPlan = answered
    ? answered.moves
      ? { status: "ready", moves: answered.moves }
      : { status: "failed" }
    : noWorker
      ? { status: "onPress" }
      : { status: "making" };

  return { plan, makeNow };
}
