/**
 * Draws one card plate's ink paint-in (`usePlateInk`) onto a canvas at a moment of its timeline: the brush strokes
 * revealed along their spines, the ink soaking out around them, the art's own contours, the name written, the paper
 * that covers the plate until its colour comes, wiping away to the right, and a wash of the card's pigments riding just
 * ahead of that edge. The plate under it never moves: everything that does is drawn here, from one clock, so the edge,
 * the wash and the ink can't drift apart. Pure drawing from serialisable data: the worker
 * (`ink-render.worker.ts`) and the main-thread fallback (`ink-renderer.ts`) both run it, so a plate looks the same either
 * way. It never reads the page.
 *
 * Two clocks drive it: the strokes (`tStroke`) and the colour (`tColour`). They run together while a plate paints, and
 * apart while it erases (the colour drains first, the strokes wipe after).
 */

/** One plate, from the first touch of the brush to the finished card (`INK_MS` in `plate-ink-scene`). */
export interface InkTimes {
  inkMs: number;
  bleedMs: number;
}

export interface InkStroke {
  body: string;
  bristles: string[];
  ink: number;
  /** When it starts and how long it takes, in ms from the plate's first touch. */
  start: number;
  dur: number;
}

export interface InkReveal {
  d: string;
  len: number;
  width: number;
  start: number;
  dur: number;
}

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** The paper wiping off the plate to show its colour, and the pigment wash riding its edge. */
export interface InkWipe {
  /** When it starts and how long it takes, in ms from the first touch, and its easing (`cubic-bezier`). */
  start: number;
  dur: number;
  ease: [number, number, number, number];
  /** The sheet's paper (`--paper`), resolved: what covers the plate until the wipe passes. */
  paper: string;
  /** The card's pigments (`--pigment-*`), resolved, top to bottom across the wash. */
  pigments: string[];
}

/** Everything a plate's drawing needs, in CSS px of its padding box. */
export interface InkPlateData {
  w: number;
  h: number;
  /** Device pixels per CSS px the canvas is drawn at. */
  scale: number;
  times: InkTimes;
  strokes: InkStroke[];
  reveals: InkReveal[];
  bleedPx: number;
  bleedInk: number;
  bristleInk: number;
  wipe: InkWipe;
  art: (Box & { url: string }) | null;
  /** The name's box; it arrives written in ink as a bitmap (`InkAssets`). */
  name: Box | null;
  nameInk: number;
  /** The ink colour of the sheet the plate sits on. */
  ink: string;
}

/** What arrives after the data: drawn elsewhere or loaded. Either may be missing; the plate draws without it. */
export interface InkAssets {
  /** The art reduced to its contours in ink (`inkSketch`). */
  sketch?: CanvasImageSource | null;
  /** The name written in ink. */
  nameInk?: CanvasImageSource | null;
}

type Canvas2D = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
type AnyCanvas = HTMLCanvasElement | OffscreenCanvas;
/** A canvas to draw scratch layers on: `OffscreenCanvas` where there is one, a detached `<canvas>` otherwise. */
export type MakeCanvas = (w: number, h: number) => AnyCanvas;

/** The ink lifts away from here to there, as shares of the timeline, while the colour wipes in under it. */
const RESOLVE_FROM = 0.58;
const RESOLVE_TO = 0.92;
/** The paper's edge as it wipes off: this soft, in px. */
const WIPE_EDGE_PX = 64;
/** The pigment wash: this wide, and this strong at its densest (thin over the plate, as watercolour is). */
const WASH_BAND_PX = 72;
const WASH_ALPHA = 0.5;
/** Where the band sits around the wipe's leading edge: most of it ahead, wetting the paper the colour comes to. */
const WASH_LEAD = 0.65;
/** The wash comes up fast as the wipe starts, holds, and dries off before it ends (shares of the wipe). */
const WASH_KEYS: [number, number][] = [
  [0, 0],
  [0.12, 1],
  [0.8, 1],
  [1, 0],
];
/** The plate's art fades in from transparent at its left edge to full at 55% across (its mask in `CardPlate`). */
const ART_FADE_SHARE = 0.55;
/** The art sits cover-cropped at `object-[center_30%]` on the plate. */
const ART_FOCUS_Y = 0.3;

/** The easings: the brush presses, travels and lifts; ink soaks out. */
const BRUSH_EASE = cubicBezier(0.5, 0, 0.25, 1);
const SOAK_EASE = cubicBezier(0, 0, 0.58, 1);

/** Newton steps, then bisection, to this precision when solving a bezier for its x. */
const BEZIER_EPSILON = 1e-4;
const BEZIER_NEWTON_STEPS = 6;
const BEZIER_BISECT_STEPS = 24;

/** A CSS `cubic-bezier()` timing function. */
export function cubicBezier(x1: number, y1: number, x2: number, y2: number): (p: number) => number {
  const cx = 3 * x1;
  const bx = 3 * (x2 - x1) - cx;
  const ax = 1 - cx - bx;
  const cy = 3 * y1;
  const by = 3 * (y2 - y1) - cy;
  const ay = 1 - cy - by;
  const x = (t: number) => ((ax * t + bx) * t + cx) * t;
  const dx = (t: number) => (3 * ax * t + 2 * bx) * t + cx;
  const y = (t: number) => ((ay * t + by) * t + cy) * t;
  return (p: number) => {
    if (p <= 0) return 0;
    if (p >= 1) return 1;
    let t = p;
    for (let i = 0; i < BEZIER_NEWTON_STEPS; i++) {
      const err = x(t) - p;
      if (Math.abs(err) < BEZIER_EPSILON) return y(t);
      const d = dx(t);
      if (Math.abs(d) < BEZIER_EPSILON) break;
      t -= err / d;
    }
    let lo = 0;
    let hi = 1;
    t = p;
    for (let i = 0; i < BEZIER_BISECT_STEPS; i++) {
      const v = x(t);
      if (Math.abs(v - p) < BEZIER_EPSILON) break;
      if (v < p) lo = t;
      else hi = t;
      t = (lo + hi) / 2;
    }
    return y(t);
  };
}

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
/** Progress through a part of the timeline that starts at `start` and takes `dur`. */
const progress = (t: number, start: number, dur: number) => (dur > 0 ? clamp01((t - start) / dur) : t >= start ? 1 : 0);

function keyed(keys: [number, number][], p: number): number {
  for (let i = 1; i < keys.length; i++) {
    const [p0, v0] = keys[i - 1]!;
    const [p1, v1] = keys[i]!;
    if (p <= p1) return v0 + ((v1 - v0) * (p - p0)) / Math.max(p1 - p0, BEZIER_EPSILON);
  }
  return keys[keys.length - 1]![1];
}

function context(canvas: AnyCanvas): Canvas2D {
  const ctx = canvas.getContext("2d") as Canvas2D | null;
  if (!ctx) throw new Error("no 2d context");
  return ctx;
}

/** The part of an `iw`×`ih` image that `drawCover` shows in a `w`×`h` box: centred across, a third of the way down. */
export function coverCrop(iw: number, ih: number, w: number, h: number): { sx: number; sy: number; sw: number; sh: number } {
  const cover = Math.max(w / iw, h / ih);
  const sw = Math.min(iw, w / cover);
  const sh = Math.min(ih, h / cover);
  return { sx: (iw - sw) / 2, sy: (ih - sh) * ART_FOCUS_Y, sw, sh };
}

/** Draws `img` into `box` cover-cropped as the plate shows it, a third of the way down. */
export function drawCover(ctx: Canvas2D, img: CanvasImageSource & { width: number; height: number }, box: Box) {
  const iw = img.width;
  const ih = img.height;
  if (!iw || !ih) return;
  const cover = Math.max(box.w / iw, box.h / ih);
  const dw = iw * cover;
  const dh = ih * cover;
  ctx.save();
  ctx.beginPath();
  ctx.rect(box.x, box.y, box.w, box.h);
  ctx.clip();
  ctx.drawImage(img, box.x + (box.w - dw) / 2, box.y + (box.h - dh) * ART_FOCUS_Y, dw, dh);
  ctx.restore();
}

/**
 * One plate's drawing. Keeps its parsed paths and the layers that don't change from frame to frame (the inked strokes
 * and name, the pigment band), and redraws the canvas only when a clock moved.
 */
export class PlateDrawer {
  private readonly ctx: Canvas2D;
  private readonly mask: Canvas2D;
  private readonly layer: Canvas2D;
  private readonly bodies: Path2D[];
  private readonly bristles: Path2D[][];
  private readonly spines: Path2D[];
  private readonly wipeEase: (p: number) => number;
  /** When the last stroke is down and soaked in. */
  private readonly strokedAt: number;
  private assets: InkAssets = {};
  /** The strokes, sketch and name in ink, without the soaked-in halo (which fades in): drawn once per asset. */
  private inked: AnyCanvas | null = null;
  /** The whole ink layer once every stroke is down: from then on only its opacity changes. */
  private inkDone: AnyCanvas | null = null;
  /** The pigment wash: a soft band in the card's colours, drawn once and slid along the wipe. */
  private wash: AnyCanvas | null = null;
  private drawnAt: [number, number] | null = null;

  constructor(
    private readonly canvas: AnyCanvas,
    private readonly data: InkPlateData,
    private readonly make: MakeCanvas,
  ) {
    const pw = Math.max(1, Math.round(data.w * data.scale));
    const ph = Math.max(1, Math.round(data.h * data.scale));
    canvas.width = pw;
    canvas.height = ph;
    this.ctx = context(canvas);
    this.mask = context(make(pw, ph));
    this.layer = context(make(pw, ph));
    this.bodies = data.strokes.map((s) => new Path2D(s.body));
    this.bristles = data.strokes.map((s) => s.bristles.map((b) => new Path2D(b)));
    this.spines = data.reveals.map((r) => new Path2D(r.d));
    this.wipeEase = cubicBezier(...data.wipe.ease);
    this.strokedAt = Math.max(
      0,
      ...data.reveals.map((r) => r.start + r.dur),
      ...data.strokes.map((s) => s.start + s.dur / 2 + data.times.bleedMs),
    );
  }

  /** New assets (the art's sketch, the name) redraw the layers made from them. */
  setAssets(assets: InkAssets) {
    this.assets = { ...this.assets, ...assets };
    this.inked = null;
    this.inkDone = null;
    this.drawnAt = null;
  }

  /** Builds the layers made from the assets now, not when a frame first needs them. */
  prepare() {
    this.inked ??= this.paintInked();
    this.wash ??= this.paintWash();
  }

  /** The end of the timeline, in ms from the first touch: a clock past it shows the finished plate. */
  get end(): number {
    return this.data.times.inkMs;
  }

  /** Draws the plate at these times (ms from its first touch; below zero, not started). False if nothing changed. */
  draw(tStroke: number, tColour: number): boolean {
    const end = this.end;
    const ts = Math.min(Math.max(tStroke, -1), end);
    const tc = Math.min(Math.max(tColour, -1), end);
    if (this.drawnAt && this.drawnAt[0] === ts && this.drawnAt[1] === tc) return false;
    this.drawnAt = [ts, tc];
    const { ctx } = this;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = "source-over";
    ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    this.drawPaper(tc);
    this.drawWash(tc);
    this.drawInk(ts, tc);
    return true;
  }

  /** Clears a scratch layer to transparent and sets it to draw in plate px. */
  private fresh(g: Canvas2D) {
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.globalAlpha = 1;
    g.globalCompositeOperation = "source-over";
    g.clearRect(0, 0, g.canvas.width, g.canvas.height);
    g.setTransform(this.data.scale, 0, 0, this.data.scale, 0, 0);
  }

  /** Where the paper's edge has got to at `t`: from a whole edge left of the plate (all covered) to its right side. */
  private front(t: number): number {
    const { wipe, w } = this.data;
    return -WIPE_EDGE_PX + (w + WIPE_EDGE_PX) * this.wipeEase(progress(t, wipe.start, wipe.dur));
  }

  /** The paper over the plate, until the wipe has passed: soft at its left edge, solid to the right of it. */
  private drawPaper(t: number) {
    const { data, ctx } = this;
    const front = this.front(t);
    if (front >= data.w) return;
    ctx.save();
    ctx.setTransform(data.scale, 0, 0, data.scale, 0, 0);
    const edge = ctx.createLinearGradient(front, 0, front + WIPE_EDGE_PX, 0);
    edge.addColorStop(0, "rgba(0,0,0,0)");
    edge.addColorStop(1, "#000");
    // The gradient's alpha shapes the paper: drawn as a mask over a solid fill of it.
    ctx.fillStyle = data.wipe.paper;
    ctx.fillRect(Math.max(0, front), 0, data.w - Math.max(0, front), data.h);
    ctx.globalCompositeOperation = "destination-in";
    ctx.fillStyle = edge;
    ctx.fillRect(Math.max(0, front), 0, data.w - Math.max(0, front), data.h);
    ctx.restore();
  }

  /** The pigment wash, riding the paper's edge as it wipes across. */
  private drawWash(t: number) {
    const { data, ctx } = this;
    const { wipe } = data;
    const p = progress(t, wipe.start, wipe.dur);
    const alpha = WASH_ALPHA * keyed(WASH_KEYS, p);
    if (alpha <= 0) return;
    const wash = (this.wash ??= this.paintWash());
    // Where the paper turns solid: the wash wets it just ahead of the colour.
    const lead = this.front(t) + WIPE_EDGE_PX;
    ctx.save();
    ctx.setTransform(data.scale, 0, 0, data.scale, 0, 0);
    ctx.globalAlpha = alpha;
    ctx.drawImage(wash, lead - WASH_BAND_PX * (1 - WASH_LEAD), 0, WASH_BAND_PX, data.h);
    ctx.restore();
  }

  /** Stages 1 and 2: the strokes and the name in ink, shown only where the brush has reached, lifting as colour comes. */
  private drawInk(ts: number, tc: number) {
    const { data, ctx } = this;
    const p = tc / data.times.inkMs;
    const lift = 1 - clamp01((p - RESOLVE_FROM) / (RESOLVE_TO - RESOLVE_FROM));
    if (lift <= 0 || ts < 0) return;
    const ink = ts >= this.strokedAt ? (this.inkDone ??= this.inkAt(ts, true)) : this.inkAt(ts, false);
    if (!ink) return;
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = lift;
    ctx.drawImage(ink, 0, 0);
    ctx.restore();
  }

  /** The ink as the brush has left it at `ts`; `keep` draws it on a canvas of its own to reuse. */
  private inkAt(ts: number, keep: boolean): AnyCanvas | null {
    const { data, layer } = this;
    const mask = keep ? context(this.make(this.mask.canvas.width, this.mask.canvas.height)) : this.mask;
    const inked = (this.inked ??= this.paintInked());

    // What the brush has reached: each reveal's spine stroked up to where it has got.
    this.fresh(mask);
    mask.lineCap = "round";
    mask.lineJoin = "round";
    mask.strokeStyle = "#000";
    let any = false;
    data.reveals.forEach((r, i) => {
      const e = BRUSH_EASE(progress(ts, r.start, r.dur));
      if (e <= 0) return;
      any = true;
      mask.lineWidth = r.width;
      mask.setLineDash([r.len, r.len + 2 * r.width]);
      mask.lineDashOffset = (r.len + r.width) * (1 - e);
      mask.stroke(this.spines[i]!);
    });
    mask.setLineDash([]);
    if (!any) return null;

    // The ink under it: the halo soaking out around each stroke, then the strokes, sketch and name.
    this.fresh(layer);
    layer.strokeStyle = data.ink;
    layer.lineWidth = data.bleedPx;
    layer.lineJoin = "round";
    data.strokes.forEach((s, i) => {
      const soak = SOAK_EASE(progress(ts, s.start + s.dur / 2, data.times.bleedMs));
      if (soak <= 0) return;
      layer.globalAlpha = data.bleedInk * soak;
      layer.stroke(this.bodies[i]!);
    });
    layer.globalAlpha = 1;
    layer.setTransform(1, 0, 0, 1, 0, 0);
    layer.drawImage(inked, 0, 0);

    mask.setTransform(1, 0, 0, 1, 0, 0);
    mask.globalCompositeOperation = "source-in";
    mask.drawImage(layer.canvas, 0, 0);
    return mask.canvas;
  }

  private paintInked(): AnyCanvas {
    const { data, assets } = this;
    const c = this.make(this.mask.canvas.width, this.mask.canvas.height);
    const g = context(c);
    g.setTransform(data.scale, 0, 0, data.scale, 0, 0);
    if (assets.sketch && data.art) g.drawImage(assets.sketch, data.art.x, data.art.y, data.art.w, data.art.h);
    g.fillStyle = data.ink;
    data.strokes.forEach((s, i) => {
      g.globalAlpha = s.ink;
      g.fill(this.bodies[i]!);
      g.globalAlpha = data.bristleInk;
      for (const b of this.bristles[i]!) g.fill(b);
    });
    if (assets.nameInk && data.name) {
      g.globalAlpha = data.nameInk;
      g.drawImage(assets.nameInk, data.name.x, data.name.y, data.name.w, data.name.h);
    }
    return c;
  }

  /** The wash band: the card's pigments top to bottom, soft at both sides. */
  private paintWash(): AnyCanvas {
    const { data } = this;
    const w = Math.max(1, Math.round(WASH_BAND_PX * data.scale));
    const h = Math.max(1, Math.round(data.h * data.scale));
    const c = this.make(w, h);
    const g = context(c);
    const pigments = data.wipe.pigments.length > 0 ? data.wipe.pigments : [data.ink];
    const down = g.createLinearGradient(0, 0, 0, h);
    pigments.forEach((p, i) => down.addColorStop(pigments.length === 1 ? 0 : i / (pigments.length - 1), p));
    if (pigments.length === 1) down.addColorStop(1, pigments[0]!);
    g.fillStyle = down;
    g.fillRect(0, 0, w, h);
    g.globalCompositeOperation = "destination-in";
    const across = g.createLinearGradient(0, 0, w, 0);
    across.addColorStop(0, "rgba(0,0,0,0)");
    across.addColorStop(1 - WASH_LEAD, "#000");
    across.addColorStop(1, "rgba(0,0,0,0)");
    g.fillStyle = across;
    g.fillRect(0, 0, w, h);
    return c;
  }
}

/** A made-up plate for `warmUp`: every kind of part a real one has, at a token size, in px and ms. */
const WARM_W = 64;
const WARM_H = 16;
const WARM_PLATE: InkPlateData = {
  w: WARM_W,
  h: WARM_H,
  scale: 1,
  times: { inkMs: 2400, bleedMs: 600 },
  strokes: [{ body: "M2 2L62 2L62 5L2 5Z", bristles: ["M2 3L62 3L62 4L2 4Z"], ink: 0.8, start: 0, dur: 200 }],
  reveals: [{ d: "M2 4L62 4", len: 60, width: 6, start: 0, dur: 200 }],
  bleedPx: 3,
  bleedInk: 0.08,
  bristleInk: 0.5,
  wipe: { start: 950, dur: 1200, ease: [0.45, 0, 0.25, 1], paper: "#f4e8d7", pigments: ["#4a6584", "#b0513b"] },
  art: { x: 30, y: 0, w: 34, h: WARM_H, url: "" },
  name: { x: 2, y: 2, w: 20, h: 12 },
  nameInk: 0.88,
  ink: "#1b1918",
};
/** Moments of its timeline that between them use every drawing a plate does: strokes, soaking, the wash. */
const WARM_TIMES = [100, 500, 1000, 1500, 2000, 2300];

/** A small filled image, as the sketch and the name arrive (an `ImageBitmap` where the context can make one). */
function warmImage(make: MakeCanvas, w: number, h: number): CanvasImageSource {
  const c = make(w, h);
  const g = context(c);
  g.fillStyle = "#888";
  g.fillRect(0, 0, w, h);
  return "transferToImageBitmap" in c ? c.transferToImageBitmap() : c;
}

/**
 * Draws a made-up plate through every stage on a scrap canvas, so the GPU builds the programs real plates use before any
 * plate moves, not in the middle of the first paint. Then reads a pixel back, which makes the GPU do it now.
 */
export function warmUp(make: MakeCanvas) {
  const target = make(WARM_W, WARM_H);
  const drawer = new PlateDrawer(target, WARM_PLATE, make);
  drawer.setAssets({
    sketch: warmImage(make, WARM_PLATE.art!.w, WARM_H),
    nameInk: warmImage(make, WARM_PLATE.name!.w, WARM_PLATE.name!.h),
  });
  drawer.prepare();
  for (const t of WARM_TIMES) drawer.draw(t, t);
  (target.getContext("2d") as Canvas2D | null)?.getImageData(0, 0, 1, 1);
}

/** Edge strengths below this percentile are paper, above the upper one full ink. */
const EDGE_FLOOR_PCT = 0.72;
const EDGE_FULL_PCT = 0.96;
/** Shadows: luminance under this is washed with diluted ink, up to `SHADOW_INK` at black. */
const SHADOW_FROM = 0.45;
const SHADOW_INK = 0.32;
/** A flat image has no edges: the edge range is kept above zero so the scaling below never divides by it. */
const MIN_EDGE_RANGE = 1e-3;
/** Edge strength is raised to this power: faint edges thin away, strong ones stay, so it reads as ink lines. */
const LINE_GAMMA = 1.3;
/** Paper grain: each pixel's ink varies by up to this share, so lines look absorbed, not printed. */
const GRAIN = 0.35;
/** Every pixel of a sample this coarse is enough to find the percentiles. */
const PERCENTILE_STRIDE = 5;
/** Luminance weights (Rec. 601) and the byte range. */
const LUMA = [0.299, 0.587, 0.114] as const;
const BYTE = 255;

/**
 * The art reduced to its contours and darkest shadows in one ink colour on transparent paper, cropped and faded as it
 * sits on the plate, at `w`×`h` CSS px and `scale` device px each. `rgb` is the ink.
 */
export function inkSketch(
  art: CanvasImageSource & { width: number; height: number },
  w: number,
  h: number,
  scale: number,
  rgb: [number, number, number],
  make: MakeCanvas,
): AnyCanvas | null {
  const cw = Math.max(1, Math.round(w * scale));
  const ch = Math.max(1, Math.round(h * scale));
  const canvas = make(cw, ch);
  const ctx = canvas.getContext("2d", { willReadFrequently: true }) as Canvas2D | null;
  if (!ctx) return null;
  drawCover(ctx, art, { x: 0, y: 0, w: cw, h: ch });
  const src = ctx.getImageData(0, 0, cw, ch).data;

  const lum = new Float32Array(cw * ch);
  for (let i = 0; i < cw * ch; i++) lum[i] = (LUMA[0] * src[i * 4]! + LUMA[1] * src[i * 4 + 1]! + LUMA[2] * src[i * 4 + 2]!) / BYTE;
  const at = (x: number, y: number) => lum[Math.min(ch - 1, Math.max(0, y)) * cw + Math.min(cw - 1, Math.max(0, x))]!;
  // Softened a little so the JPEG's noise doesn't read as lines.
  const soft = new Float32Array(cw * ch);
  for (let y = 0; y < ch; y++)
    for (let x = 0; x < cw; x++) {
      let s = 0;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) s += at(x + dx, y + dy);
      soft[y * cw + x] = s / 9;
    }
  const sAt = (x: number, y: number) => soft[Math.min(ch - 1, Math.max(0, y)) * cw + Math.min(cw - 1, Math.max(0, x))]!;

  // Sobel: how sharply the light changes at each pixel.
  const edge = new Float32Array(cw * ch);
  for (let y = 0; y < ch; y++)
    for (let x = 0; x < cw; x++) {
      const gx = sAt(x + 1, y - 1) + 2 * sAt(x + 1, y) + sAt(x + 1, y + 1) - sAt(x - 1, y - 1) - 2 * sAt(x - 1, y) - sAt(x - 1, y + 1);
      const gy = sAt(x - 1, y + 1) + 2 * sAt(x, y + 1) + sAt(x + 1, y + 1) - sAt(x - 1, y - 1) - 2 * sAt(x, y - 1) - sAt(x + 1, y - 1);
      edge[y * cw + x] = Math.hypot(gx, gy);
    }
  const sample: number[] = [];
  for (let i = 0; i < edge.length; i += PERCENTILE_STRIDE) sample.push(edge[i]!);
  sample.sort((a, b) => a - b);
  const floor = sample[Math.floor(sample.length * EDGE_FLOOR_PCT)] ?? 0;
  const full = Math.max(floor + MIN_EDGE_RANGE, sample[Math.floor(sample.length * EDGE_FULL_PCT)] ?? 1);

  const out = ctx.createImageData(cw, ch);
  let grain = 0x9e3779b9;
  for (let y = 0; y < ch; y++)
    for (let x = 0; x < cw; x++) {
      const i = y * cw + x;
      const line = Math.min(1, Math.max(0, (edge[i]! - floor) / (full - floor)));
      const shadow = Math.max(0, (SHADOW_FROM - soft[i]!) / SHADOW_FROM) * SHADOW_INK;
      const fade = Math.min(1, x / (cw * ART_FADE_SHARE));
      grain = (Math.imul(grain, 1664525) + 1013904223) >>> 0;
      const fibre = 1 - GRAIN + GRAIN * (grain / 4294967296);
      const alpha = Math.max(Math.pow(line, LINE_GAMMA), shadow) * fade * fibre;
      out.data[i * 4] = rgb[0];
      out.data[i * 4 + 1] = rgb[1];
      out.data[i * 4 + 2] = rgb[2];
      out.data[i * 4 + 3] = Math.round(alpha * BYTE);
    }
  ctx.putImageData(out, 0, 0);
  return canvas;
}
