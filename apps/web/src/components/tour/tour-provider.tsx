"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { loadTours, markTourSeen, subscribeTours, tourSeen, toursEnabled, toursKnown } from "@/lib/tour-store";
import { stepTargets, tourSteps, tourTitle, type TourId } from "@/lib/tours";
import { liveTarget, pageLoading, passedOver, stepPlace, stepReady } from "./tour-dom";
import { TourOverlay } from "./tour-overlay";

/**
 * How long a step waits for its element before it is skipped: long enough for a client read to land and render
 * ("My collection" once the collection loads), short enough that a missing element never holds the tour up. It starts
 * again while a loading shuffle is up: Swap's first pair can take the server longer than this.
 */
const TOUR_TARGET_WAIT_MS = 1500;

/** The running tour. `ready` once its step's element is on the page and free to light. */
interface Run {
  id: TourId;
  index: number;
  ready: boolean;
}

interface TourApi {
  /** The step to draw, once its element is ready; null while none is. */
  active: { id: TourId; index: number } | null;
  /**
   * Starts a tour, or holds it until the running one's page goes. Ignored if it was seen, or tours are off. Held until the account
   * has said what the player saw on other devices, so none flashes up and goes; the page itself waits for nothing.
   */
  request(id: TourId): void;
  /**
   * Starts a tour now if it could run and no tour is running or queued: true when it started. For a tour the player's
   * own action sets off (opening Deck stats), so that action can give way to it.
   */
  startNow(id: TourId): boolean;
  /** Runs a tour the player asked for, seen or not and with Tutorials off: it takes the place of any running one. */
  open(id: TourId): void;
  /** Drops a tour whose page went away: out of the queue, or stopped. */
  release(id: TourId): void;
  next(): void;
  previous(): void;
  /** Ends the running tour (Skip, Esc, or past the last step). */
  end(): void;
}

const TourContext = createContext<TourApi | null>(null);

/** The mounted provider's handler for `notifyTour`; there is one provider, in the root layout. */
let notifyHandler: ((target: string, action: "tap" | "swipe") => void) | null = null;

/**
 * Tells the tours the player tapped or swiped an element (by its `data-tour` id). The running tour moves on when that
 * is what its step asked for; otherwise nothing happens.
 */
export function notifyTour(target: string, action: "tap" | "swipe"): void {
  notifyHandler?.(target, action);
}

const startable = (id: TourId) => toursKnown() && toursEnabled() && !tourSeen(id) && tourSteps(id).length > 0;

/**
 * Runs one tour at a time across the app. A page asks for its tour with `<PageTour id>`; a second request while one
 * runs waits for the first one's page to go. Each step waits for its element (and for any dialog over it to close), and is skipped when the
 * element never comes. The overlay that draws `active` sits inside this provider.
 *
 * A tour counts as seen from its first step on screen, not its last: a page closed, reloaded or replaced by a new release
 * halfway through runs none of this code, and the player would meet the same tour again.
 *
 * A step whose element is already free to light shows at once, so moving between steps on one screen never drops the
 * overlay for a frame.
 */
export function TourProvider({ children }: { children: ReactNode }) {
  // The ref is the truth the handlers read and write at once; the state re-renders the overlay.
  const runRef = useRef<Run | null>(null);
  const [run, setRunState] = useState<Run | null>(null);
  const queue = useRef<TourId[]>([]);
  /** Tours asked for before the account answered, in order. */
  const held = useRef<TourId[]>([]);

  // Where focus was when the run's overlay first showed. The overlay unmounts while a step waits (behind the enlarged
  // card, say), so focus goes back here only when the run itself ends, not between steps.
  const focusBefore = useRef<HTMLElement | null>(null);
  const setRun = useCallback((next: Run | null) => {
    const ending = runRef.current !== null && runRef.current.id !== next?.id;
    runRef.current = next;
    setRunState(next);
    if (!ending) return;
    const before = focusBefore.current;
    focusBefore.current = null;
    if (before?.isConnected) before.focus({ preventScroll: true });
  }, []);
  const holdFocus = useCallback(() => {
    if (!focusBefore.current && document.activeElement instanceof HTMLElement) focusBefore.current = document.activeElement;
  }, []);

  // Skip or Done: the player is let go. A tour waiting behind this one is dropped, not stacked on its end; it hasn't been
  // seen, so it shows the next time its page opens.
  const close = useCallback(() => {
    queue.current = [];
    if (runRef.current) setRun(null);
  }, [setRun]);

  // The running tour's page went away: the next page's may already be waiting.
  const advance = useCallback(() => {
    let next: Run | null = null;
    while (!next && queue.current.length > 0) {
      const id = queue.current.shift();
      if (id !== undefined && startable(id)) next = { id, index: 0, ready: false };
    }
    setRun(next);
  }, [setRun]);

  const goTo = useCallback(
    (to: number) => {
      const current = runRef.current;
      if (!current) return;
      const steps = tourSteps(current.id);
      let index = to;
      while (steps[index] && passedOver(steps[index]!)) index++;
      const step = steps[index];
      if (step) setRun({ ...current, index, ready: stepReady(step) });
      else close();
    },
    [close, setRun],
  );

  const request = useCallback(
    (id: TourId) => {
      if (!toursKnown()) {
        if (!held.current.includes(id)) held.current.push(id);
        loadTours();
        return;
      }
      if (!startable(id)) return;
      const current = runRef.current;
      if (current?.id === id || queue.current.includes(id)) return;
      if (current) queue.current.push(id);
      else setRun({ id, index: 0, ready: false });
    },
    [setRun],
  );

  // The account answered: the tours held for it start, if they are still to come.
  useEffect(
    () =>
      subscribeTours(() => {
        if (toursKnown()) for (const id of held.current.splice(0)) request(id);
      }),
    [request],
  );

  const startNow = useCallback(
    (id: TourId) => {
      if (!startable(id) || runRef.current || queue.current.length > 0) return false;
      setRun({ id, index: 0, ready: false });
      return true;
    },
    [setRun],
  );

  const open = useCallback(
    (id: TourId) => {
      if (tourSteps(id).length === 0) return;
      queue.current = [];
      setRun({ id, index: 0, ready: false });
    },
    [setRun],
  );

  const release = useCallback(
    (id: TourId) => {
      queue.current = queue.current.filter((queued) => queued !== id);
      held.current = held.current.filter((waiting) => waiting !== id);
      if (runRef.current?.id === id) advance();
    },
    [advance],
  );

  const next = useCallback(() => {
    const current = runRef.current;
    if (current) goTo(current.index + 1);
  }, [goTo]);

  // Back to the nearest earlier step still on the page; none, and ‹ does nothing.
  const previous = useCallback(() => {
    const current = runRef.current;
    if (!current) return;
    const steps = tourSteps(current.id);
    for (let index = current.index - 1; index >= 0; index--) {
      const step = steps[index]!;
      if (liveTarget(step)) {
        setRun({ ...current, index, ready: stepReady(step) });
        return;
      }
    }
  }, [setRun]);

  // The lit element left the page. One that is only being replaced (Swap's pair, while its next card loads) comes back,
  // so the step waits for it as it did at first; an optional step's is taken to be gone.
  const lose = useCallback(() => {
    const current = runRef.current;
    const step = current && tourSteps(current.id)[current.index];
    if (!current || !step) return;
    if (passedOver(step)) goTo(current.index + 1);
    else setRun({ ...current, ready: false });
  }, [goTo, setRun]);

  // Wait for the step's element. Keyed on the step's id and index, never on an object rebuilt each render.
  const runId = run?.id;
  const runIndex = run?.index;
  const waiting = run !== null && !run.ready;
  useEffect(() => {
    if (!waiting || runId === undefined || runIndex === undefined) return;
    const step = tourSteps(runId)[runIndex];
    if (!step) return;
    const check = () => {
      const current = runRef.current;
      if (!current || current.id !== runId || current.index !== runIndex || current.ready) return;
      if (stepReady(step)) setRun({ ...current, ready: true });
    };
    // A frame first, so the page that asked has painted. After that, one check a frame however many changes come: the
    // check reads layout, and a page rendering a long list changes the DOM many times a frame.
    let frame = 0;
    const checkInFrame = () => {
      frame = 0;
      check();
    };
    const queueCheck = () => {
      if (frame === 0) frame = requestAnimationFrame(checkInFrame);
    };
    queueCheck();
    const observer = new MutationObserver(queueCheck);
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["data-state", "data-tour"],
    });
    // Skipped only when the element never came; one under a dialog waits for the dialog to close.
    let timer = 0;
    const expire = () => {
      if (liveTarget(step)) return;
      if (pageLoading()) timer = window.setTimeout(expire, TOUR_TARGET_WAIT_MS);
      else goTo(runIndex + 1);
    };
    timer = window.setTimeout(expire, TOUR_TARGET_WAIT_MS);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      clearTimeout(timer);
    };
  }, [waiting, runId, runIndex, goTo, setRun]);

  useEffect(() => {
    notifyHandler = (target, action) => {
      const current = runRef.current;
      if (!current?.ready) return;
      const step = tourSteps(current.id)[current.index];
      // A browse swipe moves nothing on: the player may swipe through a few cards before › (owner, 2026-11-25). Only
      // a swipe up, which opens what it lights, ends its step.
      if (!step || step.centred || (action === "swipe" && step.swipe !== "up")) return;
      const asked = stepTargets(step).some((c) => c.target === target && (c.prompt ?? step.prompt) === action);
      if (asked) goTo(current.index + 1);
    };
    return () => {
      notifyHandler = null;
    };
  }, [goTo]);

  const ready = run?.ready ?? false;
  useEffect(() => {
    if (ready && runId !== undefined) markTourSeen(runId);
  }, [ready, runId]);
  const api = useMemo<TourApi>(
    () => ({
      active: ready && runId !== undefined && runIndex !== undefined ? { id: runId, index: runIndex } : null,
      request,
      startNow,
      open,
      release,
      next,
      previous,
      end: close,
    }),
    [ready, runId, runIndex, request, startNow, open, release, next, previous, close],
  );

  const activeSteps = ready && runId !== undefined ? tourSteps(runId) : [];
  const activeStep = runIndex === undefined ? undefined : activeSteps[runIndex];
  const place = activeStep && runIndex !== undefined ? stepPlace(activeSteps, runIndex) : null;
  return (
    <TourContext value={api}>
      {children}
      {activeStep && place && runId !== undefined && (
        <TourOverlay
          key={runId}
          step={activeStep}
          title={tourTitle(runId)}
          index={place.index}
          count={place.count}
          onNext={next}
          onPrevious={previous}
          onEnd={close}
          onLost={lose}
          onOpen={holdFocus}
        />
      )}
    </TourContext>
  );
}

export function useTour(): TourApi {
  const api = useContext(TourContext);
  if (!api) throw new Error("useTour needs the TourProvider (root layout)");
  return api;
}
