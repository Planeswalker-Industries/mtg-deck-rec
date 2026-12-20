"use client";

import { useId, type CSSProperties } from "react";
import type { CardSummary } from "@mtg/core/contract";
import { arc, blot, brush, seeded, sweep, wobble, type Brush, type Pt } from "./ink-brush";

/*
 * One card plate painted in with an ink brush (`usePlateInk`): where the strokes, the passes over the art and the
 * colour blooms go, when each plays, and the overlay that draws them. Erasing plays the same animations backwards.
 */

/*
 * The timeline of one plate, in ms from the brush's first touch. Three stages overlap: the outline (0–1000), the
 * interior detail (the name, the art's own contours, the actions; 360–1300) and the colour wash (950–2400), and the ink
 * lifts away as the colour settles so the plate ends exactly as it renders.
 */
/** One plate, from the first touch of the brush to the finished card. */
export const INK_MS = 2400;
/** Erasing a plate wipes its strokes backwards in this share of the time they took (`usePlateInk`; the colour drains faster). */
export const ERASE_SHARE = 0.25;
/** The brush runs each long edge in this long: a deliberate stroke, slow enough to watch. */
export const EDGE_MS = 720;
/** The left edge, pressed down first. */
const LEFT_CAP_MS = 200;
/** The bottom edge follows the top a beat behind, as a second stroke would. */
const BOTTOM_LAG_MS = 80;
/** The top edge starts as the left cap turns the corner. */
const TOP_FROM_MS = 90;
/** The right edge closes the outline. */
const RIGHT_CAP_MS = 190;
/** The name is written from here, at this many px a ms: a little faster than the edges, as handwriting is. */
const NAME_FROM_MS = 360;
const NAME_PX_PER_MS = 0.45;
/** The art's contours are inked in three horizontal passes, each this long, this far apart. */
const ART_FROM_MS = 480;
const ART_PASS_MS = 560;
const ART_PASS_GAP_MS = 100;
/** The ring around each action button, one after the other. */
const BUTTON_RING_MS = 240;
const BUTTON_GAP_MS = 110;
/** The divider before the actions is drawn this long. */
const DIVIDER_MS = 150;
/** Ink soaks outward from a stroke over this long, starting halfway through it. */
const BLEED_MS = 600;
/** Colour starts to bloom here, the left of the plate first, the right up to `BLOOM_SPREAD_MS` later. */
export const BLOOM_FROM_MS = 950;
const BLOOM_SPREAD_MS = 300;
/** One bloom, from a drop of pigment to its widest. */
const BLOOM_MS = 1050;
/** Rows of one column start together, give or take this much: one hand, not a machine. */
const ROW_JITTER_MS = 80;
/** Each column starts as the brush reaches it, overlapping the one before by the rest of this share. */
export const COLUMN_LEAD = 0.85;

/** The bottom brush moves a little faster than the top, ending only three quarters of its lag after it. */
const BOTTOM_CATCH_UP_MS = BOTTOM_LAG_MS / 4;
/** The right cap starts as the top edge's brush turns the corner, a quarter of its length before that edge ends. */
const RIGHT_CAP_OVERLAP_MS = RIGHT_CAP_MS / 4;
/** Where each stroke's bristles start to run dry, as a share of its length: the long edges late, the short caps early. */
const LEFT_CAP_DRY_FROM = 0.75;
const EDGE_DRY_FROM = 0.7;
const RIGHT_CAP_DRY_FROM = 0.5;
const RING_DRY_FROM = 0.55;
/** The right cap lifts off lighter than the pressed left one. */
const RIGHT_CAP_WEIGHT = 0.9;
/** The divider stops this far short of the outline at each end, so the strokes don't run into each other. */
const DIVIDER_INSET_PX = 2;
/** A button's ring starts at about ten past eight on a clock face, give or take this much of a turn. */
const RING_START_TURN = -0.35;
const RING_START_SPREAD_TURN = 0.1;
/** The plate's name is `text-sm`: its size when the computed style can't be read. */
const NAME_FALLBACK_PX = 14;
/** The darker wet edge a watercolour bloom dries with, in px at any scale. */
const PIGMENT_EDGE_PX = 1.5;
/** The strokes' reveal mask reaches a plate's size past each side, so a round brush cap or its bleed is never cut. */
const MASK_REACH = 1;

/** The outline's brush, in px: about a border and a half. */
const OUTLINE_PX = 2.4;
/** The left cap is where the brush pressed down: a touch heavier. */
const LEFT_CAP_WEIGHT = 1.15;
/** The outline's centreline sits this far inside the padding box, so the brush rides the plate's edge. */
const OUTLINE_INSET_PX = 1.4;
/** The corner radius of the outline: the plate's `rounded-lg`, less the border and the inset. */
const OUTLINE_RADIUS_PX = 6;
/** A hand drawing a straight edge wanders this far either side of it. */
const EDGE_WOBBLE_PX = 0.6;
/** Finer strokes for the interior: the divider and the button rings. */
const DETAIL_PX = 1.4;
/** A ring sits this far inside its button. */
const RING_INSET_PX = 4;
/** A ring stops short of closing by this share of a turn, as a quick brush circle does. */
const RING_GAP_TURN = 0.1;
/** The halo of ink soaked into the fibres around a stroke, in px. */
const BLEED_PX = 3;
/** The reveal mask's stroke reaches this far past a stroke's own halo. */
const REVEAL_MARGIN_PX = 2;
/** The name's reveal stroke, as a multiple of its font size: tall enough for ascenders and descenders. */
const NAME_REVEAL_EM = 1.8;
/** The art passes, as shares of its height; each pass is `ART_PASS_SHARE` of the height tall. */
const ART_PASSES = [0.2, 0.5, 0.8];
const ART_PASS_SHARE = 0.42;
const ART_PASS_WOBBLE_PX = 2;
/** Where the four colour blooms start across the plate (each nudged up to `BLOOM_NUDGE` further right). */
const BLOOM_XS = [0.1, 0.36, 0.6, 0.84];
const BLOOM_NUDGE = 0.08;
/** Blooms start between these shares of the plate's height. */
const BLOOM_Y_FROM = 0.3;
const BLOOM_Y_SPAN = 0.4;
/**
 * A bloom ends at this multiple of its farthest-corner ellipse (160%): its soft edge, 40% wide in globals.css, then
 * clears every corner, so the plate is whole before the ink lifts.
 */
const BLOOM_TO = 1.6;
/** Ink of the outline and of the finer strokes; bristles are lighter, the dry streaks of the brush. */
const OUTLINE_INK = 0.86;
const DETAIL_INK = 0.76;
const BRISTLE_INK = 0.5;
const NAME_INK = 0.88;
/** How dense the bleed halo gets at its darkest. */
const BLEED_INK = 0.08;
/** A colourless card blooms in ochre; a coloured one in its colours' pigments, in WUBRG order. */
const PIGMENT_ORDER = "WUBRG";

interface Stroke {
  brush: Brush;
  start: number;
  dur: number;
  ink: number;
}

interface Reveal {
  d: string;
  len: number;
  width: number;
  start: number;
  dur: number;
}

interface Bloom {
  cx: number;
  cy: number;
  blot: string;
  pigment: string;
  start: number;
}

export interface Scene {
  w: number;
  h: number;
  /** When this plate starts, after its column's offset; set by whoever plays it. */
  delay: number;
  /** This plate's own offset from its row, so one column doesn't move as a block. */
  jitter: number;
  strokes: Stroke[];
  reveals: Reveal[];
  blooms: Bloom[];
  name: { text: string; x: number; y: number; font: CSSProperties } | null;
  art: { x: number; y: number; w: number; h: number; url: string } | null;
  /** Where each bloom starts, as `x% y%` of the plate's parts. */
  bloomAt: string[];
  /** When the last stroke is down and its ink soaked in: the wireframe an erase starts from, before the colour. */
  inkedAt: number;
}

/** Where `target` sits inside `el`'s padding box, which is where the overlay draws. */
function boxIn(el: HTMLElement, target: Element | null) {
  if (!target) return null;
  const outer = el.getBoundingClientRect();
  const r = target.getBoundingClientRect();
  return { x: r.left - outer.left - el.clientLeft, y: r.top - outer.top - el.clientTop, w: r.width, h: r.height };
}

function reveal(stroke: Stroke): Reveal {
  return {
    d: stroke.brush.spine,
    len: stroke.brush.len,
    width: stroke.brush.maxWidth + 2 * BLEED_PX + REVEAL_MARGIN_PX,
    start: stroke.start,
    dur: stroke.dur,
  };
}

/** Lays out the strokes, passes and blooms for `el` as it is now (through `sceneFor`, which keeps them). */
function plan(el: HTMLElement, card: CardSummary, art: string | undefined): Scene {
  const rand = seeded(card.id * 2654435761);
  const jitter = rand() * ROW_JITTER_MS;
  const w = el.clientWidth;
  const h = el.clientHeight;
  const d = OUTLINE_INSET_PX;
  const r = OUTLINE_RADIUS_PX;
  const strokes: Stroke[] = [];

  // Stage 1: the silhouette, left cap, top and bottom edges left to right, right cap.
  const tl = { x: d + r, y: d + r };
  const bl = { x: d + r, y: h - d - r };
  const tr = { x: w - d - r, y: d + r };
  const br = { x: w - d - r, y: h - d - r };
  const leftCap = [...arc(tl, r, -Math.PI / 2, -Math.PI), ...arc(bl, r, Math.PI, Math.PI / 2)];
  strokes.push({
    brush: brush(leftCap, OUTLINE_PX * LEFT_CAP_WEIGHT, rand, LEFT_CAP_DRY_FROM),
    start: 0,
    dur: LEFT_CAP_MS,
    ink: OUTLINE_INK,
  });
  const top = wobble([{ x: d + r, y: d }, { x: tr.x, y: d }, ...arc(tr, r, -Math.PI / 2, 0)], EDGE_WOBBLE_PX, rand);
  strokes.push({ brush: brush(top, OUTLINE_PX, rand, EDGE_DRY_FROM), start: TOP_FROM_MS, dur: EDGE_MS, ink: OUTLINE_INK });
  const bottom = wobble([{ x: d + r, y: h - d }, { x: br.x, y: h - d }, ...arc(br, r, Math.PI / 2, 0)], EDGE_WOBBLE_PX, rand);
  strokes.push({
    brush: brush(bottom, OUTLINE_PX, rand, EDGE_DRY_FROM),
    start: TOP_FROM_MS + BOTTOM_LAG_MS,
    dur: EDGE_MS - BOTTOM_CATCH_UP_MS,
    ink: OUTLINE_INK,
  });
  const rightCap = [
    { x: w - d, y: tr.y },
    { x: w - d, y: br.y },
  ];
  strokes.push({
    brush: brush(rightCap, OUTLINE_PX * RIGHT_CAP_WEIGHT, rand, RIGHT_CAP_DRY_FROM),
    start: TOP_FROM_MS + EDGE_MS - RIGHT_CAP_OVERLAP_MS,
    dur: RIGHT_CAP_MS,
    ink: OUTLINE_INK,
  });

  // Stage 2: the divider before the actions as the top brush passes it, then a ring around each button.
  const actionsEl = el.querySelector("[data-ink-actions]");
  const actions = boxIn(el, actionsEl);
  if (actions && actionsEl) {
    const passed = TOP_FROM_MS + EDGE_MS * (actions.x / Math.max(w, 1));
    const divider = wobble(
      [
        { x: actions.x, y: d + DIVIDER_INSET_PX },
        { x: actions.x, y: h - d - DIVIDER_INSET_PX },
      ],
      EDGE_WOBBLE_PX / 2,
      rand,
    );
    strokes.push({ brush: brush(divider, DETAIL_PX, rand), start: passed, dur: DIVIDER_MS, ink: DETAIL_INK });
    actionsEl.querySelectorAll("button").forEach((button, i) => {
      const b = boxIn(el, button);
      if (!b) return;
      const radius = Math.min(b.w, b.h) / 2 - RING_INSET_PX;
      if (radius <= 0) return;
      const from = (RING_START_TURN + rand() * RING_START_SPREAD_TURN) * 2 * Math.PI;
      const ring = arc({ x: b.x + b.w / 2, y: b.y + b.h / 2 }, radius, from, from + Math.PI * 2 * (1 - RING_GAP_TURN));
      strokes.push({
        brush: brush(ring, DETAIL_PX, rand, RING_DRY_FROM),
        start: passed + DIVIDER_MS + i * BUTTON_GAP_MS,
        dur: BUTTON_RING_MS,
        ink: DETAIL_INK,
      });
    });
  }

  const reveals = strokes.map(reveal);

  // The name, written left to right over where the real one will be.
  let name: Scene["name"] = null;
  const nameEl = el.querySelector<HTMLElement>("[data-ink-name]");
  const nameBox = boxIn(el, nameEl);
  if (nameEl && nameBox && nameBox.w > 0) {
    const style = getComputedStyle(nameEl);
    const size = parseFloat(style.fontSize) || NAME_FALLBACK_PX;
    const y = nameBox.y + nameBox.h / 2;
    name = {
      text: nameEl.textContent,
      x: nameBox.x,
      y,
      font: { fontFamily: style.fontFamily, fontWeight: style.fontWeight, fontSize: style.fontSize, letterSpacing: style.letterSpacing },
    };
    const path = sweep(nameBox.x, nameBox.x + nameBox.w, y, EDGE_WOBBLE_PX, rand);
    reveals.push({
      d: `M${path.map((p) => `${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join("L")}`,
      len: nameBox.w,
      width: size * NAME_REVEAL_EM,
      start: NAME_FROM_MS,
      dur: nameBox.w / NAME_PX_PER_MS,
    });
  }

  // The art's own contours, inked in three passes.
  let artScene: Scene["art"] = null;
  const artBox = boxIn(el, el.querySelector("[data-ink-art]"));
  if (art && artBox && artBox.w > 0 && artBox.h > 0) {
    artScene = { ...artBox, url: art };
    ART_PASSES.forEach((share, i) => {
      const y = artBox.y + artBox.h * share;
      const path = sweep(artBox.x, artBox.x + artBox.w, y, ART_PASS_WOBBLE_PX, rand);
      reveals.push({
        d: `M${path.map((p) => `${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join("L")}`,
        len: artBox.w,
        width: artBox.h * ART_PASS_SHARE,
        start: ART_FROM_MS + i * ART_PASS_GAP_MS,
        dur: ART_PASS_MS,
      });
    });
  }

  // Stage 3: colour blooms out of the inked plate, each in one of the card's pigments.
  const area = boxIn(el, el.firstElementChild) ?? { x: 0, y: 0, w, h };
  const colours = [...PIGMENT_ORDER].filter((c) => card.colorIdentity.includes(c)).map((c) => c.toLowerCase());
  const pigments = colours.length > 0 ? colours : ["c"];
  const bloomAt: string[] = [];
  const blooms = BLOOM_XS.map((x0, i): Bloom => {
    const px = x0 + rand() * BLOOM_NUDGE;
    const py = BLOOM_Y_FROM + rand() * BLOOM_Y_SPAN;
    const start = BLOOM_FROM_MS + px * BLOOM_SPREAD_MS + rand() * ROW_JITTER_MS;
    const centre: Pt = { x: area.x + px * area.w, y: area.y + py * area.h };
    // The CSS bloom is a farthest-corner ellipse: √2 times the farthest side, each way.
    const rx = Math.SQRT2 * Math.max(px, 1 - px) * area.w * BLOOM_TO;
    const ry = Math.SQRT2 * Math.max(py, 1 - py) * area.h * BLOOM_TO;
    bloomAt.push(`${(px * 100).toFixed(1)}% ${(py * 100).toFixed(1)}%`);
    return { cx: centre.x, cy: centre.y, blot: blot(centre, rx, ry, rand), pigment: pigments[i % pigments.length]!, start };
  });

  const inkedAt = Math.max(...reveals.map((r) => r.start + r.dur), ...strokes.map((s) => s.start + s.dur / 2 + BLEED_MS));
  return { w, h, delay: 0, jitter, inkedAt, strokes, reveals, blooms, name, art: artScene, bloomAt };
}

/** Laid-out plates kept for reuse, most recent last: a deck page's worth several times over. */
const SCENE_CACHE_SIZE = 600;
const scenes = new Map<string, Scene>();

/**
 * The plate's strokes, passes and blooms: laid out once per card and plate shape, then reused for every paint and erase
 * (a copy, so each can set its own `delay`).
 */
export function sceneFor(el: HTMLElement, card: CardSummary, art: string | undefined): Scene {
  // The shape is the plate's size and where its name and actions sit (a quantity or a found check moves the name).
  const outer = el.getBoundingClientRect();
  const at = (selector: string) => {
    const r = el.querySelector(selector)?.getBoundingClientRect();
    return r ? `${Math.round(r.left - outer.left)}+${Math.round(r.width)}` : "-";
  };
  const key = `${card.id}|${art ?? ""}|${el.clientWidth}x${el.clientHeight}|${at("[data-ink-name]")}|${at("[data-ink-actions]")}`;
  let scene = scenes.get(key);
  if (scene) scenes.delete(key);
  else scene = plan(el, card, art);
  scenes.set(key, scene);
  if (scenes.size > SCENE_CACHE_SIZE) scenes.delete(scenes.keys().next().value!);
  return { ...scene, delay: 0 };
}

/** When a part of the timeline that runs `start` to `start + dur` plays, after the plate's own delay. */
function slot(scene: Scene, start: number, dur: number): { delay: number; dur: number } {
  return { delay: scene.delay + start, dur };
}

/** The `animation` shorthand for one part of the timeline. */
function play(scene: Scene, name: string, start: number, dur: number, easing: string): string {
  const t = slot(scene, start, dur);
  return `${name} ${Math.round(t.dur)}ms ${easing} ${Math.round(t.delay)}ms both`;
}

/** Custom properties the plate's own CSS reads (globals.css), for this scene as it plays. */
export function sceneVars(scene: Scene): Record<string, string> {
  const whole = slot(scene, 0, INK_MS);
  const vars: Record<string, string> = {
    "--ink-delay": `${Math.round(whole.delay)}ms`,
    "--ink-ms": `${Math.round(whole.dur)}ms`,
    "--ink-bloom-ms": `${Math.round(slot(scene, 0, BLOOM_MS).dur)}ms`,
    "--ink-bloom-to": `${BLOOM_TO * 100}%`,
  };
  scene.blooms.forEach((b, i) => {
    vars[`--ink-at-${i + 1}`] = scene.bloomAt[i] ?? "50% 50%";
    vars[`--ink-bloom-${i + 1}-delay`] = `${Math.round(slot(scene, b.start, BLOOM_MS).delay)}ms`;
  });
  return vars;
}

/** The ink and the pigment over a plate while it paints in or erases. Unmounted once it is whole again. */
export function InkLayer({ scene, sketch }: { scene: Scene; sketch: string | null }) {
  const maskId = `ink${useId().replace(/[^\w-]/g, "")}`;
  const { w, h } = scene;
  return (
    <span data-ink-layer aria-hidden className="pointer-events-none absolute inset-0">
      <svg width={w} height={h} className="absolute inset-0 overflow-visible mix-blend-multiply">
        {scene.blooms.map((b, i) => (
          <g
            key={i}
            style={{
              transformOrigin: `${b.cx}px ${b.cy}px`,
              animation: play(scene, "ink-spread", b.start, BLOOM_MS, "var(--ink-bloom-ease)"),
            }}
          >
            <path
              d={b.blot}
              vectorEffect="non-scaling-stroke"
              style={{
                fill: `var(--pigment-${b.pigment})`,
                stroke: `var(--pigment-${b.pigment})`,
                strokeWidth: PIGMENT_EDGE_PX,
                animation: play(scene, "ink-pigment", b.start, BLOOM_MS, "linear"),
              }}
            />
          </g>
        ))}
      </svg>
      <svg width={w} height={h} className="absolute inset-0 overflow-visible" style={{ color: "var(--foreground)" }}>
        <defs>
          <mask
            id={maskId}
            maskUnits="userSpaceOnUse"
            x={-w * MASK_REACH}
            y={-h * MASK_REACH}
            width={w * (1 + 2 * MASK_REACH)}
            height={h * (1 + 2 * MASK_REACH)}
          >
            {scene.reveals.map((r, i) => (
              <path
                key={i}
                d={r.d}
                fill="none"
                stroke="#fff"
                strokeWidth={r.width}
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeDasharray={`${r.len} ${r.len + 2 * r.width}`}
                style={
                  {
                    "--ink-len": `${(r.len + r.width).toFixed(1)}px`,
                    animation: play(scene, "ink-draw", r.start, r.dur, "var(--ink-brush-ease)"),
                  } as CSSProperties
                }
              />
            ))}
          </mask>
        </defs>
        <g mask={`url(#${maskId})`} style={{ animation: play(scene, "ink-resolve", 0, INK_MS, "linear") }}>
          {sketch && scene.art && (
            <image href={sketch} x={scene.art.x} y={scene.art.y} width={scene.art.w} height={scene.art.h} preserveAspectRatio="none" />
          )}
          {scene.strokes.map((s, i) => (
            <g key={i}>
              <path
                d={s.brush.body}
                fill="none"
                stroke="currentColor"
                strokeWidth={BLEED_PX}
                strokeOpacity={BLEED_INK}
                strokeLinejoin="round"
                style={{ animation: play(scene, "ink-bleed", s.start + s.dur / 2, BLEED_MS, "ease-out") }}
              />
              <path d={s.brush.body} fill="currentColor" fillOpacity={s.ink} />
              {s.brush.bristles.map((b, j) => (
                <path key={j} d={b} fill="currentColor" fillOpacity={BRISTLE_INK} />
              ))}
            </g>
          ))}
          {scene.name && (
            <text
              x={scene.name.x}
              y={scene.name.y}
              dominantBaseline="central"
              fill="currentColor"
              fillOpacity={NAME_INK}
              style={scene.name.font}
            >
              {scene.name.text}
            </text>
          )}
        </g>
      </svg>
    </span>
  );
}
