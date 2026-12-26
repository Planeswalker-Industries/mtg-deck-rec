"use client";

import {
  useContext,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type Dispatch,
  type ReactNode,
  type RefObject,
  type SetStateAction,
} from "react";
import type { CardSummary } from "@mtg/core/contract";
import { cardAnimationsEnabled } from "@/lib/card-animations";
import { onFrame } from "./ink-frames";
import { inkRenderer } from "./ink-renderer";
import { now } from "./ink-stage";
import { trackPlate, untrackPlate } from "./plate-motion";
import {
  COLUMN_LEAD,
  EDGE_MS,
  ERASE_SHARE,
  INK_MS,
  InkLayer,
  inkData,
  sceneFor,
  WIPE_FROM_MS,
  type InkColours,
  type Scene,
} from "./plate-ink-scene";
import { PlateScopeContext } from "./plate-scope";

/** The strokes wipe at this rate: the painting run backwards, four times as fast. */
const WIPE_RATE = -1 / ERASE_SHARE;
/** The colour drains back into the ink this fast, so an erase starts from the wireframe and wipes from there. */
const DRAIN_RATE = -12;
/** How long the colour stage (from the wipe's start to the end) takes to drain at `DRAIN_RATE`; the strokes wait for it. */
const DRAIN_MS = (INK_MS - WIPE_FROM_MS) / -DRAIN_RATE;
/**
 * The plate's own paper and border stay off until here (a share of `INK_MS`), then settle to their usual colours, as
 * the wash nearly dries.
 */
const PAPER_FROM = 0.68;
/** The colour's wipe starts here, as a share of `INK_MS` (`plate-ink-scene` sets it in ms; the canvas draws it). */
const WIPE_FROM = WIPE_FROM_MS / INK_MS;
/** The plate's parts come on under the paper at once: a step this short, as a share of `INK_MS`. */
const ON_STEP = 0.001;
/** The colour comes in muted, as wet watercolour does, and dries to full by the end. */
const WET_TINT = "saturate(0.2) sepia(0.25) brightness(1.06)";
/** The canvas (by now only the last of the wash) gives way to the plate in the last stretch. */
const CANVAS_FADE_FROM = 0.97;
/** Sharper than two device px per CSS px is wasted work for a 48 px plate. */
const MAX_INK_SCALE = 2;
/** The card colours a plate's pigments come in (`--pigment-*`); `c` is colourless ochre. */
const PIGMENT_KEYS = ["w", "u", "b", "r", "g", "c"];

type PlateScene = Scene & {
  /** A new paint or erase: its canvas is new (one can be handed to a worker only once). */
  id: number;
  /** Erasing a whole plate: the colour drains and the strokes wipe after this lag, the brush's column order. */
  erase?: { lagMs: number };
};

interface Latest {
  card: CardSummary;
  art: string | undefined;
  leaving: boolean;
  onGone: (() => void) | undefined;
}

/**
 * One of a plate's two clocks (the strokes, the colour) as this hook keeps it: its local time in ms (the plate's start
 * delay included), its rate, and when that was so (`performance.now()`). The page's animations and the renderer are set
 * from these, never read back: a turn changes a clock at once, so rapid filter changes can't stack up on each other.
 */
interface Clock {
  t: number;
  rate: number;
  at: number;
}

interface Running {
  id: number;
  delay: number;
  /** The end of the timeline in local time: the start delay and the plate's paint. */
  end: number;
  stroke: Clock;
  colour: Clock;
  /** What follows the colour clock on the page: the paper and border, the plate's parts, the canvas's hand-over. */
  parts: Animation[];
  /** When the clocks run out in their current direction: a check that the plate is whole, or gone. */
  timer: number | null;
}

interface Plate {
  latest: RefObject<Latest>;
  setScene: Dispatch<SetStateAction<PlateScene | null>>;
  /** The plate is whole: its overlay and painting state go. */
  whole: () => void;
  running: Running | null;
}

const plates = new Map<HTMLElement, Plate>();
let observer: IntersectionObserver | null = null;
let nextSceneId = 1;

/** Plates come and go whole: reduced motion, or the account page's Card animations switch is off. */
function still(): boolean {
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches || !cardAnimationsEnabled();
}

/** Where a clock stands at `when`: never before its start, and never past the end while playing forward. */
function standing(c: Clock, end: number, when: number): number {
  const t = c.t + (when - c.at) * c.rate;
  return Math.max(0, c.rate > 0 ? Math.min(t, end) : t);
}

/**
 * Sets a running plate's clocks from now: the page's parts follow the colour (rate first, then time, both at once), the
 * renderer gets both, and the check for when they run out is set again.
 */
function setClocks(el: HTMLElement, run: Running, stroke: Omit<Clock, "at">, colour: Omit<Clock, "at">) {
  const at = performance.now();
  run.stroke = { ...stroke, at };
  run.colour = { ...colour, at };
  for (const anim of run.parts) {
    anim.playbackRate = colour.rate;
    anim.currentTime = colour.t;
  }
  inkRenderer().clocks(run.id, {
    at: now(),
    stroke: { t: stroke.t - run.delay, rate: stroke.rate },
    colour: { t: colour.t - run.delay, rate: colour.rate },
  });
  settleWhenDone(el, run);
}

/** A frame or two past the clocks' end, so the last frame drawn is the finished (or blank) plate. */
const SETTLE_SLACK_MS = 34;

/**
 * When both clocks run out: playing forward, the plate is whole; playing back, it is gone. A turn in between sets a new
 * check and this one is dropped, so a plate never waits on a report that can't come.
 */
function settleWhenDone(el: HTMLElement, run: Running) {
  if (run.timer !== null) window.clearTimeout(run.timer);
  const { stroke, colour, end } = run;
  const forward = colour.rate > 0;
  const left = forward
    ? Math.max((end - stroke.t) / stroke.rate, (end - colour.t) / colour.rate)
    : Math.max(stroke.t / -stroke.rate, colour.t / -colour.rate);
  run.timer = window.setTimeout(
    () => {
      run.timer = null;
      const plate = plates.get(el);
      if (plate?.running !== run) return;
      const leaving = plate.latest.current.leaving;
      if (forward && !leaving) plate.whole();
      else if (!forward && leaving) plate.latest.current.onGone?.();
      // Otherwise a turn is on its way (the flag changed this commit): it sets its own check.
    },
    Math.max(0, left) + SETTLE_SLACK_MS,
  );
}

/** Turns a running plate round from where it stands: back when leaving (colour drains, strokes wipe), forward otherwise. */
function turnPlate(el: HTMLElement, run: Running, leaving: boolean) {
  const when = performance.now();
  setClocks(
    el,
    run,
    { t: standing(run.stroke, run.end, when), rate: leaving ? WIPE_RATE : 1 },
    { t: standing(run.colour, run.end, when), rate: leaving ? DRAIN_RATE : 1 },
  );
}

/**
 * Starts every plate that came into view in one pass, all at once, except that each column waits for the brush to
 * cross the ones to its left: the whole screen is painted left to right. Each lays its strokes out in a coming frame
 * (`onFrame`), counting the wait against its column's delay, so many plates arriving never stall the page.
 */
function onIntersect(entries: IntersectionObserverEntry[]) {
  const shown = entries.filter((e) => e.isIntersecting);
  if (shown.length === 0) return;
  const firstLeft = Math.min(...shown.map((e) => e.boundingClientRect.left));
  const asked = performance.now();
  for (const entry of shown) {
    const el = entry.target as HTMLElement;
    observer?.unobserve(el);
    const box = entry.boundingClientRect;
    const columns = box.width > 0 ? (box.left - firstLeft) / box.width : 0;
    onFrame(() => {
      const plate = plates.get(el);
      // Hidden while it waited: it already said it was gone, so it stays blank paper.
      if (!plate || el.dataset.ink !== "wait" || plate.latest.current.leaving) return;
      const scene = sceneFor(el, plate.latest.current.card, plate.latest.current.art);
      scene.delay = columns * EDGE_MS * COLUMN_LEAD + scene.jitter - (performance.now() - asked);
      plate.setScene({ ...scene, id: nextSceneId++ });
    });
  }
}

function plateObserver(): IntersectionObserver {
  observer ??= new IntersectionObserver(onIntersect);
  return observer;
}

/*
 * Turning plates: every plate a filter hides or shows again in one commit is handled together, in a microtask after it,
 * reading the page once (their boxes) and then writing.
 */
const turns = new Map<HTMLElement, boolean>();

function turn(el: HTMLElement, leaving: boolean) {
  if (turns.size === 0) queueMicrotask(flushTurns);
  turns.set(el, leaving);
}

function flushTurns() {
  const batch = [...turns];
  turns.clear();
  const looks = batch.map(([el, leaving]) => ({ el, leaving, ink: el.dataset.ink, box: el.getBoundingClientRect() }));
  const whole: typeof looks = [];

  for (const look of looks) {
    const { el, leaving, ink, box } = look;
    const plate = plates.get(el);
    if (!plate) continue;
    if (ink === "run") {
      // Mid-paint or mid-erase: turn round from here. Going, the colour drains first and the strokes follow.
      if (plate.running) turnPlate(el, plate.running, leaving);
      else if (leaving) plate.latest.current.onGone?.();
      continue;
    }
    if (!leaving) {
      // Shown again before its paint started (its queued start gave up when it was hidden): watch for it afresh, which
      // reports it at once if it's on screen.
      if (ink === "wait" && observer) {
        observer.unobserve(el);
        observer.observe(el);
      }
      continue;
    }
    const inView = box.bottom > 0 && box.top < window.innerHeight && box.right > 0 && box.left < window.innerWidth;
    // Never seen (waiting to scroll into view), out of sight, or nothing moves: nothing to erase.
    if (ink === "wait" || !inView || still()) plate.latest.current.onGone?.();
    else whole.push(look);
  }

  // Whole plates erase right to left, the brush taking back its last column first, each from its kept strokes.
  if (whole.length === 0) return;
  const right = Math.max(...whole.map((l) => l.box.left));
  const asked = performance.now();
  for (const { el, box } of whole) {
    const columns = box.width > 0 ? (right - box.left) / box.width : 0;
    const lagMs = columns * EDGE_MS * COLUMN_LEAD * ERASE_SHARE;
    onFrame(() => {
      const plate = plates.get(el);
      if (!plate?.latest.current.leaving) return;
      // Started painting meanwhile: turn that round instead.
      if (el.dataset.ink === "run") {
        if (plate.running) turnPlate(el, plate.running, true);
        else plate.latest.current.onGone?.();
        return;
      }
      const scene = sceneFor(el, plate.latest.current.card, plate.latest.current.art);
      plate.setScene({ ...scene, id: nextSceneId++, erase: { lagMs: Math.max(0, lagMs - (performance.now() - asked)) } });
    });
  }
}

/**
 * A whole plate's erase, once its parts exist: from the finished plate, drain the colour back to the wireframe and wipe
 * the strokes from there.
 */
function startErase(el: HTMLElement, run: Running, scene: PlateScene) {
  const plate = plates.get(el);
  // Shown again while its erase was being laid out: it stays whole.
  if (!plate?.latest.current.leaving) {
    plate?.whole();
    return;
  }
  const lag = scene.erase?.lagMs ?? 0;
  setClocks(
    el,
    run,
    { t: run.delay + scene.inkedAt + (lag + DRAIN_MS) * -WIPE_RATE, rate: WIPE_RATE },
    { t: run.delay + INK_MS + lag * -DRAIN_RATE, rate: DRAIN_RATE },
  );
}

/** Per list, read once: the ink and paper of the sheet it sits on, and the pigments. */
const coloursOfList = new WeakMap<Element, InkColours>();
function coloursOf(el: HTMLElement): InkColours {
  const list = el.parentElement ?? el;
  let colours = coloursOfList.get(list);
  if (!colours) {
    const style = getComputedStyle(el);
    const pigments: Record<string, string> = {};
    for (const k of PIGMENT_KEYS) pigments[k] = style.getPropertyValue(`--pigment-${k}`).trim();
    const ink = style.getPropertyValue("--foreground").trim() || style.color;
    colours = { ink, paper: style.getPropertyValue("--paper").trim() || ink, pigments };
    coloursOfList.set(list, colours);
  }
  return colours;
}

/** A colour as RGB bytes, through a 1px canvas (any CSS colour the browser can paint). */
const rgbCache = new Map<string, [number, number, number]>();
function rgbOf(colour: string): [number, number, number] {
  let rgb = rgbCache.get(colour);
  if (!rgb) {
    const c = document.createElement("canvas");
    c.width = 1;
    c.height = 1;
    const ctx = c.getContext("2d", { willReadFrequently: true });
    if (ctx) {
      ctx.fillStyle = colour;
      ctx.fillRect(0, 0, 1, 1);
      const [r, g, b] = ctx.getImageData(0, 0, 1, 1).data;
      rgb = [r ?? 0, g ?? 0, b ?? 0];
    } else rgb = [0, 0, 0];
    rgbCache.set(colour, rgb);
  }
  return rgb;
}

/** The name written in `colour` at the plate's scale, for the canvas (an `ImageBitmap` where it can be handed over). */
function nameBitmap(scene: Scene, colour: string, scale: number): ImageBitmap | null {
  const name = scene.name;
  if (!name || typeof OffscreenCanvas === "undefined") return null;
  const c = new OffscreenCanvas(Math.max(1, Math.ceil(name.w * scale)), Math.max(1, Math.ceil(name.h * scale)));
  const ctx = c.getContext("2d");
  if (!ctx) return null;
  ctx.scale(scale, scale);
  const f = name.font;
  ctx.font = `${String(f.fontWeight ?? "")} ${String(f.fontSize ?? "")} ${String(f.fontFamily ?? "")}`;
  if (f.letterSpacing && f.letterSpacing !== "normal" && "letterSpacing" in ctx) ctx.letterSpacing = String(f.letterSpacing);
  ctx.textBaseline = "middle";
  ctx.fillStyle = colour;
  ctx.fillText(name.text, 0, name.h / 2);
  return c.transferToImageBitmap();
}

/** Starts a scene's parts on the plate, hands its canvas to the renderer and returns them. */
function play(el: HTMLElement, scene: PlateScene): Running | null {
  const canvas = el.querySelector<HTMLCanvasElement>(":scope > canvas[data-ink-layer]");
  if (!canvas) return null;
  const timing: KeyframeEffectOptions = { duration: INK_MS, delay: scene.delay, fill: "both", easing: "linear" };
  const parts: Animation[] = [];
  const add = (anim: Animation) => parts.push(anim);

  // The plate's own paper and border come in late, as the colour settles.
  const off = { backgroundColor: "transparent", borderColor: "transparent" };
  add(
    el.animate(
      [
        { ...off, offset: 0 },
        { ...off, offset: PAPER_FROM },
      ],
      timing,
    ),
  );
  // The plate itself never moves: its parts come on under the canvas's paper as the wipe starts (the paper then wipes
  // off to the right, drawn with the ink), and dry from muted to full. Opacity and filter: the compositor's.
  for (const child of el.children) {
    if (child === canvas || !(child instanceof HTMLElement)) continue;
    add(
      child.animate(
        [
          { opacity: 0, filter: WET_TINT, offset: 0 },
          { opacity: 0, filter: WET_TINT, offset: WIPE_FROM },
          { opacity: 1, filter: WET_TINT, offset: WIPE_FROM + ON_STEP },
          { opacity: 1, filter: "none", offset: 1 },
        ],
        timing,
      ),
    );
  }
  add(
    canvas.animate(
      [
        { opacity: 1, offset: 0 },
        { opacity: 1, offset: CANVAS_FADE_FROM },
        { opacity: 0, offset: 1 },
      ],
      timing,
    ),
  );

  const at = performance.now();
  const run: Running = {
    id: scene.id,
    delay: scene.delay,
    end: scene.delay + INK_MS,
    stroke: { t: 0, rate: 1, at },
    colour: { t: 0, rate: 1, at },
    parts,
    timer: null,
  };
  for (const anim of parts) anim.currentTime = 0;
  const colours = coloursOf(el);
  const scale = Math.min(window.devicePixelRatio || 1, MAX_INK_SCALE);
  inkRenderer().add(canvas, {
    id: run.id,
    data: inkData(scene, colours, scale),
    nameInk: nameBitmap(scene, colours.ink, scale),
    inkRgb: rgbOf(colours.ink),
    clocks: { at: now(), stroke: { t: -run.delay, rate: 1 }, colour: { t: -run.delay, rate: 1 } },
  });
  return run;
}

function stop(run: Running | null) {
  if (!run) return;
  if (run.timer !== null) window.clearTimeout(run.timer);
  for (const anim of run.parts) anim.cancel();
  inkRenderer().remove(run.id);
}

const noSubscribe = () => () => {};

/**
 * Paints a card plate in with an ink brush as it scrolls into view: its outline traced in calligraphy strokes, the name
 * written and the art's own contours inked inside, then the card's colours blooming out of the ink like watercolour in
 * paper until the plate stands exactly as it renders (`plate-ink-scene`, drawn by `ink-canvas` off the main thread
 * where it can be). Every plate in view paints at once, each column as the brush reaches it, left to right. Plates that
 * came with the server's HTML are already on screen, so they stay put; plates a visitor's action brings (a build, a view
 * toggle, a card added) are painted.
 *
 * The timeline lives here: a clock for the strokes and one for the colour, which set the plate's own fades on the
 * compositor (Web Animations) and the canvas, wherever it is drawn. Nothing is read back from the animations, and a
 * timer, not an animation event, says when a plate is whole or gone.
 *
 * `leaving` (a filter hid it, `usePlatePresence`) erases it: the colour drains back into the ink and the strokes wipe,
 * from wherever the plate had got to, and `onGone` is called once the paper is blank. Shown again before then, it turns
 * round and paints back in from there. Inside a `PlateScope` its moves are eased (`plate-motion`). Returns the overlay
 * to render as the plate's last child.
 */
export function usePlateInk(
  ref: RefObject<HTMLElement | null>,
  card: CardSummary,
  art: string | undefined,
  leaving = false,
  onGone?: () => void,
): ReactNode {
  // True only in the render that hydrates server HTML; the ref keeps the first render's answer.
  const hydrating = useSyncExternalStore(
    noSubscribe,
    () => false,
    () => true,
  );
  const fromServer = useRef(hydrating);
  const scope = useContext(PlateScopeContext);
  const latest = useRef<Latest>({ card, art, leaving, onGone });
  const [scene, setScene] = useState<PlateScene | null>(null);
  /** The scene whose canvas has been handed to the renderer, which a canvas can be only once. */
  const played = useRef(0);

  useLayoutEffect(() => {
    latest.current = { card, art, leaving, onGone };
  });

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const plate: Plate = {
      latest,
      setScene,
      whole: () => {
        delete el.dataset.ink;
        stop(plate.running);
        plate.running = null;
        setScene(null);
      },
      running: null,
    };
    plates.set(el, plate);
    if (scope) trackPlate(el, scope);
    if (!fromServer.current && !still()) {
      el.dataset.ink = "wait";
      // Made now, not at the first paint, so the renderer is warmed up before any plate needs it.
      inkRenderer();
      plateObserver().observe(el);
    }
    return () => {
      plates.delete(el);
      if (scope) untrackPlate(el);
      turns.delete(el);
      observer?.unobserve(el);
      stop(plate.running);
      plate.running = null;
      delete el.dataset.ink;
    };
  }, [ref, scope]);

  // The plate's parts start in the same frame its canvas mounts, so stroke and colour stay in step.
  useLayoutEffect(() => {
    const el = ref.current;
    const plate = el ? plates.get(el) : undefined;
    if (!el || !plate || !scene) return;
    /*
     * The same scene again: Next keeps a left page mounted but hidden (Activity), and shows it again with the same state
     * and DOM while its effects run afresh. Its canvas is spent, so the scene is dropped: the plate is painted again if
     * the effect above set it waiting, and stands whole otherwise. One left while being erased is gone.
     */
    if (played.current === scene.id) {
      setScene(null);
      if (plate.latest.current.leaving) plate.latest.current.onGone?.();
      return;
    }
    played.current = scene.id;
    el.dataset.ink = "run";
    const run = play(el, scene);
    if (!run) {
      // No canvas to paint on: the plate comes in whole, or goes, at once.
      plate.whole();
      if (plate.latest.current.leaving) plate.latest.current.onGone?.();
      return;
    }
    plate.running = run;
    if (scene.erase) startErase(el, run, scene);
    else settleWhenDone(el, run);
    return () => {
      if (plate.running === run) {
        stop(run);
        plate.running = null;
      }
    };
  }, [ref, scene]);

  // Hidden by a filter, or shown again: erase from here, or paint back in from here.
  const wasLeaving = useRef(false);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || leaving === wasLeaving.current) return;
    wasLeaving.current = leaving;
    turn(el, leaving);
  }, [ref, leaving]);

  return scene ? <InkLayer key={scene.id} scene={scene} /> : null;
}
