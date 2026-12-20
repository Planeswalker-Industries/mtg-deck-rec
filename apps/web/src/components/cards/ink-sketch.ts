/**
 * The ink drawing of a plate's art, for the ink-wash reveal (`usePlateInk`): the art crop as it sits on the plate
 * (cover-cropped, a third of the way down, faded in from the left), reduced to its contours and its darkest shadows in
 * one ink colour on transparent paper. The plate inks this sketch before the colour washes in, so the painting is drawn
 * from its own lines rather than a generic flourish.
 */

import { onFrame } from "./ink-frames";

/** The art sits cover-cropped at `object-[center_30%]` on the plate; the sketch crops it the same way. */
const ART_FOCUS_Y = 0.3;
/** The plate's art fades in from transparent at its left edge to full at 55% across (its mask in `CardPlate`). */
const ART_FADE_SHARE = 0.55;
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
/** Sharper than the screen's pixels is wasted work. */
const MAX_SCALE = 2;
/** Every pixel of a sample this coarse is enough to find the percentiles. */
const PERCENTILE_STRIDE = 5;

/** Sketches kept, most recent last: a few screens of plates (each a small PNG), not every card a long session shows. */
const SKETCH_CACHE_SIZE = 300;

const cache = new Map<string, Promise<string | null>>();
/** Sketches already drawn, for a plate that wants one now or not at all (an erase). */
const drawn = new Map<string, string | null>();

const keyOf = (url: string, w: number, h: number, ink: string) => `${url}|${Math.round(w)}x${Math.round(h)}|${ink}`;

/** A canvas-normalised colour ("#1b1918") as RGB, or null if the canvas can't read it. */
function rgbOf(ctx: CanvasRenderingContext2D, css: string): [number, number, number] | null {
  ctx.fillStyle = css;
  const hex = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(ctx.fillStyle);
  return hex ? [parseInt(hex[1]!, 16), parseInt(hex[2]!, 16), parseInt(hex[3]!, 16)] : null;
}

function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => resolve(img);
    img.onerror = reject;
    img.src = url;
  });
}

async function draw(url: string, w: number, h: number, ink: string): Promise<string | null> {
  const img = await loadImage(url).catch(() => null);
  if (!img) return null;
  // The pixel work runs in a frame's budget, with the other plates' (`onFrame`), not all at once as images arrive.
  return new Promise((resolve) => onFrame(() => resolve(drawSync(img, w, h, ink))));
}

function drawSync(img: HTMLImageElement, w: number, h: number, ink: string): string | null {
  const scale = Math.min(window.devicePixelRatio || 1, MAX_SCALE);
  const cw = Math.max(1, Math.round(w * scale));
  const ch = Math.max(1, Math.round(h * scale));
  const canvas = document.createElement("canvas");
  canvas.width = cw;
  canvas.height = ch;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return null;
  const rgb = rgbOf(ctx, ink);
  if (!rgb) return null;

  const cover = Math.max(cw / img.naturalWidth, ch / img.naturalHeight);
  const dw = img.naturalWidth * cover;
  const dh = img.naturalHeight * cover;
  ctx.drawImage(img, (cw - dw) / 2, (ch - dh) * ART_FOCUS_Y, dw, dh);
  const src = ctx.getImageData(0, 0, cw, ch).data;

  // Luminance, softened a little so the JPEG's noise doesn't read as lines.
  const lum = new Float32Array(cw * ch);
  for (let i = 0; i < cw * ch; i++) lum[i] = (0.299 * src[i * 4]! + 0.587 * src[i * 4 + 1]! + 0.114 * src[i * 4 + 2]!) / 255;
  const at = (x: number, y: number) => lum[Math.min(ch - 1, Math.max(0, y)) * cw + Math.min(cw - 1, Math.max(0, x))]!;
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
      out.data[i * 4 + 3] = Math.round(alpha * 255);
    }
  ctx.putImageData(out, 0, 0);
  return canvas.toDataURL("image/png");
}

/**
 * The sketch of `url` at `w`×`h` CSS px in `ink` (any CSS colour), as a PNG data URL; null when the image can't be read
 * (no CORS, offline). Each size and colour is drawn once per page.
 */
export function inkSketch(url: string, w: number, h: number, ink: string): Promise<string | null> {
  const key = keyOf(url, w, h, ink);
  let job = cache.get(key);
  if (job) cache.delete(key);
  else
    job = draw(url, w, h, ink)
      .catch(() => null)
      .then((sketch) => {
        if (cache.has(key)) drawn.set(key, sketch);
        return sketch;
      });
  cache.set(key, job);
  if (cache.size > SKETCH_CACHE_SIZE) {
    const oldest = cache.keys().next().value!;
    cache.delete(oldest);
    drawn.delete(oldest);
  }
  return job;
}

/** The sketch if it is already drawn; undefined if not (null if it can't be). */
export function drawnSketch(url: string, w: number, h: number, ink: string): string | null | undefined {
  return drawn.get(keyOf(url, w, h, ink));
}
