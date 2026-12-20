/**
 * Brush geometry for the ink-wash plate reveal (`usePlateInk`): a centreline in, a calligraphy stroke out. The stroke is
 * a filled outline whose width follows the pressure of a brush (a pressed start, a living middle, a tapered exit), with
 * ragged edges where the ink catches the paper's fibres and a few bristle streaks that run dry towards the end.
 * Everything is seeded, so a card always draws the same way.
 */

export interface Pt {
  x: number;
  y: number;
}

/** Centreline samples are this far apart: fine enough that the outline reads as a curve at plate sizes. */
const SAMPLE_STEP_PX = 2;
/** How much of the stroke the brush takes to press down, as a share of its length. */
const PRESS_SHARE = 0.07;
/** The pressed start swells past the stroke's width by this factor before it settles. */
const PRESS_SWELL = 1.2;
/** How much of the stroke the brush takes to lift off. */
const TAIL_SHARE = 0.22;
/** The thinnest the lifted tip gets, as a share of the width. */
const TIP_SHARE = 0.08;
/** Slow swelling along the stroke, as a share of the width: the hand's pressure never holds still. */
const PRESSURE_WANDER = 0.2;
/** The length over which the pressure wanders once, in px. */
const PRESSURE_WAVE_PX = 26;
/** Fine raggedness of each edge, as a share of the width: ink bleeding into the fibres. */
const EDGE_FRAY = 0.14;
/** Bristle streaks per stroke and their width, as a share of the stroke's. */
const BRISTLES = 3;
const BRISTLE_SHARE = 0.3;
/** The length over which a bristle's ink comes and goes, in px. */
const BRISTLE_WAVE_PX = 7;
/** Bristle gaps shorter than this many samples are filled: a dry streak is a gap you can see. */
const MIN_RUN_SAMPLES = 3;
/** Random values the noise eases between before it repeats: more waves than any plate's stroke has. */
const NOISE_KNOTS = 64;
/** Each stroke starts its noise somewhere in the first half of the knots, so no two strokes wave alike. */
const NOISE_PHASE_SPAN = NOISE_KNOTS / 2;
/** The brush's first touch, as a share of the stroke's width, before it presses down. */
const FIRST_TOUCH = 0.55;
/** How sharply the lifted tip thins: under 1, the stroke stays full longer, then flicks off. */
const TAIL_CURVE = 0.7;
/** Each sample steps this far through the fray noise: neighbours differ, so the edge is rough, not wavy. */
const FRAY_STEP = 1.7;
/** A stroke's two edges read the noise this far apart, so they fray independently. */
const EDGES_APART = 40;
/** The bristles spread across this share of the stroke's width. */
const BRISTLE_SPREAD = 0.7;
/** Each bristle starts to dry within this share of the stroke left after `dryFrom`. */
const DRY_JITTER = 0.4;
/**
 * Past where a bristle dries, a sample is bare paper where the noise falls below a line that climbs from -0.7 (only its
 * deepest dips) to 1.1 (above any noise: bare all the way) by the stroke's end.
 */
const DRY_RAMP = 1.8;
const DRY_FLOOR = 0.7;
/** A blot's outline: this many points, and how far its lobes and ripples push out, as shares of its radius. */
const BLOT_POINTS = 36;
const BLOT_LOBE = 0.16;
const BLOT_RIPPLE = 0.08;
/** How many times the lobes come round a blot, and how far apart its two noise readings sit. */
const BLOT_WAVES = 6;
const BLOT_RIPPLE_APART = 20;

/** A seeded generator (mulberry32): the same card draws the same strokes every time. */
export function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Smooth one-dimensional noise in [-1, 1]: random values at whole numbers, eased between them. */
export function smoothNoise(rand: () => number): (x: number) => number {
  const knots = Array.from({ length: NOISE_KNOTS }, () => rand() * 2 - 1);
  return (x: number) => {
    const i = Math.floor(x);
    const f = x - i;
    const e = f * f * (3 - 2 * f);
    const a = knots[((i % NOISE_KNOTS) + NOISE_KNOTS) % NOISE_KNOTS] ?? 0;
    const b = knots[(((i + 1) % NOISE_KNOTS) + NOISE_KNOTS) % NOISE_KNOTS] ?? 0;
    return a + (b - a) * e;
  };
}

/** Points along an arc around `c`, from angle `a0` to `a1` (radians, clockwise on screen when `a1 > a0`). */
export function arc(c: Pt, r: number, a0: number, a1: number): Pt[] {
  const steps = Math.max(2, Math.ceil((Math.abs(a1 - a0) * r) / SAMPLE_STEP_PX));
  return Array.from({ length: steps + 1 }, (_, i) => {
    const a = a0 + ((a1 - a0) * i) / steps;
    return { x: c.x + Math.cos(a) * r, y: c.y + Math.sin(a) * r };
  });
}

/** The polyline through `pts`, resampled every `SAMPLE_STEP_PX`, and its length. */
function resample(pts: Pt[]): { pts: Pt[]; len: number } {
  const first = pts[0];
  if (!first) return { pts: [], len: 0 };
  const out: Pt[] = [first];
  let len = 0;
  let next = SAMPLE_STEP_PX;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1]!;
    const b = pts[i]!;
    const seg = Math.hypot(b.x - a.x, b.y - a.y);
    while (seg > 0 && len + seg >= next) {
      const t = (next - len) / seg;
      out.push({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
      next += SAMPLE_STEP_PX;
    }
    len += seg;
  }
  const last = pts[pts.length - 1]!;
  const tail = out[out.length - 1]!;
  if (Math.hypot(last.x - tail.x, last.y - tail.y) > SAMPLE_STEP_PX / 4) out.push(last);
  return { pts: out, len };
}

/** Moves each point along its normal by a slow wave of up to `amp` px: a hand, not a ruler. */
export function wobble(pts: Pt[], amp: number, rand: () => number): Pt[] {
  const { pts: even } = resample(pts);
  const wave = smoothNoise(rand);
  const phase = rand() * NOISE_PHASE_SPAN;
  return even.map((p, i) => {
    const n = normalAt(even, i);
    const d = wave(phase + (i * SAMPLE_STEP_PX) / PRESSURE_WAVE_PX) * amp;
    return { x: p.x + n.x * d, y: p.y + n.y * d };
  });
}

function normalAt(pts: Pt[], i: number): Pt {
  const a = pts[Math.max(0, i - 1)]!;
  const b = pts[Math.min(pts.length - 1, i + 1)]!;
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const l = Math.hypot(dx, dy) || 1;
  return { x: -dy / l, y: dx / l };
}

/** The brush's pressure at `t` (0 at the first touch, 1 as it leaves the paper), as a share of the stroke's width. */
function pressure(t: number): number {
  if (t < PRESS_SHARE) return FIRST_TOUCH + (PRESS_SWELL - FIRST_TOUCH) * Math.sin(((t / PRESS_SHARE) * Math.PI) / 2);
  if (t < 2 * PRESS_SHARE) return PRESS_SWELL + (1 - PRESS_SWELL) * ((t - PRESS_SHARE) / PRESS_SHARE);
  if (t > 1 - TAIL_SHARE) return Math.max(TIP_SHARE, Math.pow((1 - t) / TAIL_SHARE, TAIL_CURVE));
  return 1;
}

const f1 = (n: number) => n.toFixed(1);

function outline(left: Pt[], right: Pt[]): string {
  if (left.length < 2) return "";
  const back = [...right].reverse();
  return `M${left.map((p) => `${f1(p.x)} ${f1(p.y)}`).join("L")}L${back.map((p) => `${f1(p.x)} ${f1(p.y)}`).join("L")}Z`;
}

export interface Brush {
  /** The stroke's body: one filled outline. */
  body: string;
  /** Thin streaks along it that run dry towards the end (flying white). */
  bristles: string[];
  /** The centreline, for the mask that reveals the stroke as the brush moves. */
  spine: string;
  /** The centreline's length in px. */
  len: number;
  /** The widest the stroke gets, in px. */
  maxWidth: number;
}

/**
 * A calligraphy stroke along `path` (drawn in its order) about `width` px wide. `dryFrom` is where, as a share of its
 * length, the bristles start to run out of ink.
 */
export function brush(path: Pt[], width: number, rand: () => number, dryFrom = 0.6): Brush {
  const { pts, len } = resample(path);
  const wander = smoothNoise(rand);
  const fray = smoothNoise(rand);
  const phase = rand() * NOISE_PHASE_SPAN;
  const widths = pts.map((_, i) => {
    const s = i * SAMPLE_STEP_PX;
    // The last sample can sit a little short of a full step past the one before it, so `s` may overrun `len`.
    return width * pressure(len === 0 ? 0 : Math.min(1, s / len)) * (1 + PRESSURE_WANDER * wander(phase + s / PRESSURE_WAVE_PX));
  });
  const normals = pts.map((_, i) => normalAt(pts, i));
  const side = (sign: 1 | -1, offset: (i: number) => number, half: (i: number) => number, ragged: number) =>
    pts.map((p, i) => {
      const n = normals[i]!;
      const d = offset(i) + sign * half(i) * (1 + EDGE_FRAY * fray(ragged + i * FRAY_STEP));
      return { x: p.x + n.x * d, y: p.y + n.y * d };
    });

  const body = outline(
    side(
      1,
      () => 0,
      (i) => widths[i]! / 2,
      phase,
    ),
    side(
      -1,
      () => 0,
      (i) => widths[i]! / 2,
      phase + EDGES_APART,
    ),
  );

  const bristles: string[] = [];
  for (let b = 0; b < BRISTLES; b++) {
    const across = (b / (BRISTLES - 1) - 0.5) * BRISTLE_SPREAD;
    const ink = smoothNoise(rand);
    const own = rand() * NOISE_PHASE_SPAN;
    const dry = dryFrom + rand() * (1 - dryFrom) * DRY_JITTER;
    const wet = pts.map((_, i) => {
      const t = len === 0 ? 0 : Math.min(1, (i * SAMPLE_STEP_PX) / len);
      if (t < dry) return true;
      // The further past `dry`, the more of the streak is bare paper.
      return ink(own + (i * SAMPLE_STEP_PX) / BRISTLE_WAVE_PX) > ((t - dry) / (1 - dry)) * DRY_RAMP - DRY_FLOOR;
    });
    const offset = (i: number) => across * widths[i]!;
    const half = (i: number) => (widths[i]! * BRISTLE_SHARE) / 2;
    const left = side(1, offset, half, own);
    const right = side(-1, offset, half, own + EDGES_APART);
    let from = -1;
    for (let i = 0; i <= pts.length; i++) {
      if (i < pts.length && wet[i]) {
        if (from < 0) from = i;
      } else if (from >= 0) {
        if (i - from >= MIN_RUN_SAMPLES) bristles.push(outline(left.slice(from, i), right.slice(from, i)));
        from = -1;
      }
    }
  }

  const spine = `M${pts.map((p) => `${f1(p.x)} ${f1(p.y)}`).join("L")}`;
  return { body, bristles, spine, len, maxWidth: Math.max(...widths, width) };
}

/** A straight horizontal reveal path from `x0` to `x1` at `y`, with a slight hand wobble. */
export function sweep(x0: number, x1: number, y: number, amp: number, rand: () => number): Pt[] {
  return wobble(
    [
      { x: x0, y },
      { x: x1, y },
    ],
    amp,
    rand,
  );
}

/** A closed, uneven blot around `c` with radii `rx`, `ry`: the shape a watercolour bloom dries to. */
export function blot(c: Pt, rx: number, ry: number, rand: () => number): string {
  const lobes = smoothNoise(rand);
  const phase = rand() * NOISE_PHASE_SPAN;
  const pts = Array.from({ length: BLOT_POINTS }, (_, i) => {
    const a = (i / BLOT_POINTS) * Math.PI * 2;
    // Wrap the noise so the outline closes without a seam.
    const k =
      1 + BLOT_LOBE * lobes(phase + BLOT_WAVES * Math.sin(a)) + BLOT_RIPPLE * lobes(phase + BLOT_RIPPLE_APART + BLOT_WAVES * Math.cos(a));
    return { x: c.x + Math.cos(a) * rx * k, y: c.y + Math.sin(a) * ry * k };
  });
  return `M${pts.map((p) => `${f1(p.x)} ${f1(p.y)}`).join("L")}Z`;
}
