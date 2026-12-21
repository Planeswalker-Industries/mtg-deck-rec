/// <reference lib="webworker" />

import { InkStage, type AddPlate, type Clocks } from "./ink-stage";

/**
 * Paints card plates' ink off the main thread (`ink-renderer.ts`). Each plate's canvas arrives here once, transferred
 * from the page; from then on the page only sends its clocks when they change, and this worker redraws every moving
 * plate each frame on its own. A page busy mounting a long list or rendering never holds the brush still.
 */

export type InkWorkerMessage =
  ({ type: "add"; canvas: OffscreenCanvas } & AddPlate) | { type: "clocks"; id: number; clocks: Clocks } | { type: "remove"; id: number };

/** Without a frame callback in this worker, about a 60 Hz frame. */
const FALLBACK_FRAME_MS = 16;
/** Heavy work (an art sketch, a plate's copies) per frame, in ms: the rest of the frame stays the brush's. */
const HEAVY_BUDGET_MS = 4;

const scope = self as unknown as DedicatedWorkerGlobalScope;

function frame(run: () => void) {
  if (typeof scope.requestAnimationFrame === "function") scope.requestAnimationFrame(() => run());
  else setTimeout(run, FALLBACK_FRAME_MS);
}

/** Heavy jobs wait their turn: at least one a frame, more while the frame's budget lasts. */
const heavyJobs: (() => void)[] = [];
let heavyScheduled = false;
function runHeavy() {
  heavyScheduled = false;
  const start = performance.now();
  do heavyJobs.shift()?.();
  while (heavyJobs.length > 0 && performance.now() - start < HEAVY_BUDGET_MS);
  if (heavyJobs.length > 0) {
    heavyScheduled = true;
    frame(runHeavy);
  }
}

const stage = new InkStage({
  make: (w, h) => new OffscreenCanvas(w, h),
  frame,
  heavy: (job) => {
    heavyJobs.push(job);
    if (heavyScheduled) return;
    heavyScheduled = true;
    frame(runHeavy);
  },
});

scope.addEventListener("message", (event: MessageEvent<InkWorkerMessage>) => {
  const msg = event.data;
  if (msg.type === "add") stage.add(msg.canvas, msg);
  else if (msg.type === "clocks") stage.clocks(msg.id, msg.clocks);
  else stage.remove(msg.id);
});
