"use client";

import { onFrame } from "./ink-frames";
import type { InkWorkerMessage } from "./ink-render.worker";
import { InkStage, type AddPlate, type Clocks } from "./ink-stage";

/**
 * Where card plates' ink is drawn: in a worker (`ink-render.worker.ts`) where the browser can hand a canvas to one, so
 * the brush keeps moving however busy the page is; on the main thread otherwise (no `OffscreenCanvas`, a policy that
 * refuses the worker's script, or `localStorage["spellchasm:ink-renderer"] = "main"` to compare). The drawing is the
 * same either way (`ink-canvas`).
 */
export interface InkRenderer {
  add(canvas: HTMLCanvasElement, plate: AddPlate): void;
  clocks(id: number, clocks: Clocks): void;
  remove(id: number): void;
}

/** A setting to force the main-thread renderer, to compare the two. */
const RENDERER_KEY = "spellchasm:ink-renderer";

function canvasMaker(w: number, h: number): HTMLCanvasElement | OffscreenCanvas {
  if (typeof OffscreenCanvas !== "undefined") return new OffscreenCanvas(w, h);
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  return c;
}

function mainRenderer(): InkRenderer {
  const stage = new InkStage({
    make: canvasMaker,
    frame: (run) => requestAnimationFrame(() => run()),
    heavy: onFrame,
  });
  return {
    add: (canvas, plate) => stage.add(canvas, plate),
    clocks: (id, clocks) => stage.clocks(id, clocks),
    remove: (id) => stage.remove(id),
  };
}

function workerRenderer(onFail: () => void): InkRenderer | null {
  if (typeof Worker === "undefined" || typeof OffscreenCanvas === "undefined") return null;
  if (!("transferControlToOffscreen" in HTMLCanvasElement.prototype)) return null;
  let worker: Worker;
  try {
    worker = new Worker(new URL("./ink-render.worker.ts", import.meta.url));
  } catch {
    return null;
  }
  // A worker that dies leaves the plates it held to finish without their ink (the plate itself still comes in):
  // every later plate is drawn on the main thread.
  worker.addEventListener("error", onFail);
  const post = (msg: InkWorkerMessage, transfer: Transferable[] = []) => worker.postMessage(msg, transfer);
  return {
    add: (canvas, plate) => {
      const off = canvas.transferControlToOffscreen();
      const transfer: Transferable[] = [off];
      if (plate.nameInk) transfer.push(plate.nameInk);
      post({ type: "add", canvas: off, ...plate }, transfer);
    },
    clocks: (id, clocks) => post({ type: "clocks", id, clocks }),
    remove: (id) => post({ type: "remove", id }),
  };
}

let renderer: InkRenderer | null = null;

/** The renderer for this page, made on first use. */
export function inkRenderer(): InkRenderer {
  if (renderer) return renderer;
  const forceMain = (() => {
    try {
      return localStorage.getItem(RENDERER_KEY) === "main";
    } catch {
      return false;
    }
  })();
  renderer = (forceMain ? null : workerRenderer(() => (renderer = mainRenderer()))) ?? mainRenderer();
  return renderer;
}
