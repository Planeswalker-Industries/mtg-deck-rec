"use client";

/*
 * A little of the ink's heavy work each frame (laying out strokes, drawing an art sketch), so a change that touches
 * many plates never stalls the page: each frame runs queued jobs until its budget is spent and leaves the rest for the
 * next. What is already moving keeps moving meanwhile, and each plate turns as soon as its job has run.
 */

/** Work per frame, in ms: a quarter of a 60 Hz frame, so the browser keeps the rest for style, layout and paint. */
const FRAME_BUDGET_MS = 4;
/**
 * And at most this many jobs a frame: a job that starts a plate also has React mount its overlay after it, work the
 * budget can't see, so a few plates a frame keeps that commit small too.
 */
const MAX_JOBS_PER_FRAME = 4;

const jobs: (() => void)[] = [];
let scheduled = false;

function run() {
  scheduled = false;
  const start = performance.now();
  let done = 0;
  try {
    // At least one job a frame, however slow, so the queue always drains.
    do {
      jobs.shift()?.();
      done += 1;
    } while (jobs.length > 0 && done < MAX_JOBS_PER_FRAME && performance.now() - start < FRAME_BUDGET_MS);
  } finally {
    // A job that throws mustn't leave the plates queued behind it waiting for good.
    if (jobs.length > 0) schedule();
  }
}

function schedule() {
  if (scheduled) return;
  scheduled = true;
  requestAnimationFrame(run);
}

/** Runs `job` in a coming frame, after the jobs queued before it. */
export function onFrame(job: () => void) {
  jobs.push(job);
  schedule();
}

/** Calls `flush` once at the next frame with everything `add`ed until then: many reports, one update. */
export function frameBatch<T>(flush: (items: T[]) => void): (item: T) => void {
  let items: T[] = [];
  let pending = false;
  return (item: T) => {
    items.push(item);
    if (pending) return;
    pending = true;
    requestAnimationFrame(() => {
      const batch = items;
      items = [];
      pending = false;
      flush(batch);
    });
  };
}
