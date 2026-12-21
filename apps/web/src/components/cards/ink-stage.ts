import { coverCrop, inkSketch, PlateDrawer, warmUp, type InkPlateData, type MakeCanvas } from "./ink-canvas";

/**
 * The plates being painted, wherever they are drawn (`ink-render.worker.ts`, or the main thread when there is no
 * worker): their drawers, their clocks, their art, and one loop that redraws each plate whose clock moved. The page
 * owns the clocks (`usePlateInk`); here they are only read, so a plate drawn late or not at all never holds its list.
 */

/** One of a plate's two clocks, as the page last set it: its time then (ms from the first touch) and its rate. */
export interface Clock {
  t: number;
  rate: number;
}

export interface Clocks {
  /** When the page read them, as `performance.timeOrigin + performance.now()` (the same in a worker and the page). */
  at: number;
  stroke: Clock;
  colour: Clock;
}

export interface AddPlate {
  id: number;
  data: InkPlateData;
  nameInk: ImageBitmap | null;
  /** The ink as RGB bytes, for the art's sketch. */
  inkRgb: [number, number, number];
  clocks: Clocks;
}

export interface StageHost {
  make: MakeCanvas;
  /** The next frame (`requestAnimationFrame` where the context has one). */
  frame: (run: () => void) => void;
  /** Runs heavy work (the sketch's pixels) now or in a coming frame's budget. */
  heavy: (job: () => void) => void;
}

/** Art and sketches kept, most recent last: a few screens of plates. */
const ART_CACHE_SIZE = 300;

interface Live {
  drawer: PlateDrawer;
  clocks: Clocks;
  end: number;
}

export function now(): number {
  return performance.timeOrigin + performance.now();
}

function timeAt(c: Clock, at: number, end: number, when: number): number {
  return Math.min(end, Math.max(-1, c.t + (when - at) * c.rate));
}

/** Whether a clock still moves at `when`: not stopped, and not run past either end. */
function moving(c: Clock, at: number, end: number, when: number): boolean {
  if (c.rate === 0) return false;
  const t = c.t + (when - at) * c.rate;
  return c.rate > 0 ? t < end : t > -1;
}

export class InkStage {
  private readonly plates = new Map<number, Live>();
  private readonly art = new Map<string, Promise<ImageBitmap | null>>();
  private readonly sketches = new Map<string, Promise<CanvasImageSource | null>>();
  private readonly fits = new Map<string, Promise<ImageBitmap | null>>();
  private scheduled = false;

  constructor(private readonly host: StageHost) {
    // The GPU's programs for every kind of drawing, ready before the first plate needs them.
    warmUp(host.make);
  }

  add(canvas: HTMLCanvasElement | OffscreenCanvas, plate: AddPlate) {
    const drawer = new PlateDrawer(canvas, plate.data, this.host.make);
    drawer.setAssets({ nameInk: plate.nameInk });
    this.plates.set(plate.id, { drawer, clocks: plate.clocks, end: drawer.end });
    const art = plate.data.art;
    if (art) {
      const scale = plate.data.scale;
      void this.loadArt(art.url)
        .then((full) => (full ? this.fitted(full, art.url, art.w, art.h, scale) : null))
        .then((bitmap) => {
          if (!bitmap || this.plates.get(plate.id)?.drawer !== drawer) return;
          void this.sketchOf(bitmap, art.url, art.w, art.h, scale, plate.inkRgb).then((sketch) => {
            if (this.plates.get(plate.id)?.drawer !== drawer) return;
            drawer.setAssets({ sketch });
            // Its layers are built in a coming frame's budget, one plate at a time, before it needs them.
            this.host.heavy(() => {
              if (this.plates.get(plate.id)?.drawer === drawer) drawer.prepare();
            });
            this.schedule();
          });
        });
    } else this.host.heavy(() => drawer.prepare());
    this.schedule();
  }

  clocks(id: number, clocks: Clocks) {
    const live = this.plates.get(id);
    if (!live) return;
    live.clocks = clocks;
    this.schedule();
  }

  remove(id: number) {
    this.plates.delete(id);
  }

  private schedule() {
    if (this.scheduled) return;
    this.scheduled = true;
    this.host.frame(() => this.tick());
  }

  private tick() {
    this.scheduled = false;
    const when = now();
    let again = false;
    for (const live of this.plates.values()) {
      const { clocks, end, drawer } = live;
      drawer.draw(timeAt(clocks.stroke, clocks.at, end, when), timeAt(clocks.colour, clocks.at, end, when));
      if (moving(clocks.stroke, clocks.at, end, when) || moving(clocks.colour, clocks.at, end, when)) again = true;
    }
    if (again) this.schedule();
  }

  private loadArt(url: string): Promise<ImageBitmap | null> {
    let job = this.art.get(url);
    if (!job) {
      job = fetch(url, { mode: "cors", credentials: "omit" })
        .then((r) => (r.ok ? r.blob() : Promise.reject(new Error(String(r.status)))))
        .then((blob) => createImageBitmap(blob))
        .catch(() => null);
      this.art.set(url, job);
      if (this.art.size > ART_CACHE_SIZE) this.art.delete(this.art.keys().next().value!);
    }
    return job;
  }

  /**
   * The art cropped and scaled to the plate's art box as it decodes, so only a strip the plate's size ever reaches the
   * GPU (the full crop is several times larger, and every plate of a column needs its own in the same frame).
   */
  private fitted(full: ImageBitmap, url: string, w: number, h: number, scale: number): Promise<ImageBitmap | null> {
    const pw = Math.max(1, Math.round(w * scale));
    const ph = Math.max(1, Math.round(h * scale));
    const key = `${url}|${pw}x${ph}`;
    let job = this.fits.get(key);
    if (!job) {
      const { sx, sy, sw, sh } = coverCrop(full.width, full.height, w, h);
      job = createImageBitmap(full, sx, sy, sw, sh, { resizeWidth: pw, resizeHeight: ph, resizeQuality: "high" }).catch(() => null);
      this.fits.set(key, job);
      if (this.fits.size > ART_CACHE_SIZE) this.fits.delete(this.fits.keys().next().value!);
    }
    return job;
  }

  private sketchOf(
    bitmap: ImageBitmap,
    url: string,
    w: number,
    h: number,
    scale: number,
    rgb: [number, number, number],
  ): Promise<CanvasImageSource | null> {
    const key = `${url}|${Math.round(w)}x${Math.round(h)}|${scale}|${rgb.join(",")}`;
    let job = this.sketches.get(key);
    if (!job) {
      job = new Promise((resolve) => this.host.heavy(() => resolve(inkSketch(bitmap, w, h, scale, rgb, this.host.make))));
      this.sketches.set(key, job);
      if (this.sketches.size > ART_CACHE_SIZE) this.sketches.delete(this.sketches.keys().next().value!);
    }
    return job;
  }
}
