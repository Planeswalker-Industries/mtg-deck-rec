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
import { onFrame } from "./ink-frames";
import { drawnSketch, inkSketch } from "./ink-sketch";
import { trackPlate, untrackPlate } from "./plate-motion";
import { BLOOM_FROM_MS, COLUMN_LEAD, EDGE_MS, ERASE_SHARE, INK_MS, InkLayer, sceneFor, sceneVars, type Scene } from "./plate-ink-scene";
import { PlateScopeContext } from "./plate-scope";

/** The strokes wipe at this rate: the painting run backwards, four times as fast. */
const WIPE_RATE = -1 / ERASE_SHARE;
/** The colour drains back into the ink this fast, so an erase starts from the wireframe and wipes from there. */
const DRAIN_RATE = -12;
/** How long the colour stage (from the first bloom to the end) takes to drain at `DRAIN_RATE`; the strokes wait for it. */
const DRAIN_MS = (INK_MS - BLOOM_FROM_MS) / -DRAIN_RATE;
/** The plate's own animation, the last of its colour: it says when a paint is done. */
const PLATE_ANIMATION = "plate-ink";
/** The overlay's strokes and their soaked-in ink; every other `ink-*` animation is the colour. */
const STROKE_ANIMATIONS = new Set(["ink-draw", "ink-bleed"]);

type PlateScene = Scene & {
  /** Erasing a whole plate: the colour drains and the strokes wipe after this lag, the brush's column order. */
  erase?: { lagMs: number };
};

interface Latest {
  card: CardSummary;
  art: string | undefined;
  leaving: boolean;
  onGone: (() => void) | undefined;
}

interface Plate {
  latest: RefObject<Latest>;
  setScene: Dispatch<SetStateAction<PlateScene | null>>;
  /** The plate is whole: its overlay and painting state go. */
  whole: () => void;
}

const plates = new Map<HTMLElement, Plate>();
let observer: IntersectionObserver | null = null;

function reducedMotion(): boolean {
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

const isInk = (a: CSSAnimation) => a.animationName === PLATE_ANIMATION || a.animationName.startsWith("ink-");
const isColour = (a: CSSAnimation) => isInk(a) && !STROKE_ANIMATIONS.has(a.animationName);

/** The painting animations of each of `els`, from one look at the page's animations (one style pass, not one each). */
function animationsOf(els: Set<HTMLElement>): Map<HTMLElement, CSSAnimation[]> {
  const out = new Map<HTMLElement, CSSAnimation[]>();
  if (els.size === 0) return out;
  for (const a of document.getAnimations()) {
    if (!(a instanceof CSSAnimation) || !isInk(a) || !(a.effect instanceof KeyframeEffect)) continue;
    const plate = a.effect.target?.closest<HTMLElement>("[data-ink]");
    if (!plate || !els.has(plate)) continue;
    const list = out.get(plate);
    if (list) list.push(a);
    else out.set(plate, [a]);
  }
  return out;
}

/**
 * Calls the plate's `onGone` once its erase reaches blank paper, unless it was shown again first. If the animations it
 * waited on finish short of blank (they turned round and back) or are replaced, it looks again at the plate's current
 * ones rather than give up: a plate whose report never comes would hold its whole list still.
 */
function watchErase(el: HTMLElement, anims: CSSAnimation[]) {
  const plate = plates.get(el);
  if (!plate) return;
  const again = () => {
    if (!plate.latest.current.leaving || plates.get(el) !== plate) return;
    const now = animationsOf(new Set([el])).get(el) ?? [];
    // Anything left playing forward is turned round: the plate is leaving.
    for (const a of now) if (a.playbackRate > 0) a.updatePlaybackRate(isColour(a) ? DRAIN_RATE : WIPE_RATE);
    if (now.every((a) => (Number(a.currentTime) || 0) <= 0)) plate.latest.current.onGone?.();
    else watchErase(el, now);
  };
  void Promise.all(anims.map((a) => a.finished)).then(
    () => {
      if (!plate.latest.current.leaving) return;
      if (anims.every((a) => (Number(a.currentTime) || 0) <= 0)) plate.latest.current.onGone?.();
      else again();
    },
    // Cancelled (the plate's animations were replaced, or it left the page): look at what it has now.
    again,
  );
}

/** Clears the plate's painting once every part of it has finished playing forward (it was shown again). */
function watchPaint(el: HTMLElement, anims: CSSAnimation[]) {
  const plate = plates.get(el);
  if (!plate) return;
  void Promise.all(anims.map((a) => a.finished)).then(
    () => {
      if (!plate.latest.current.leaving && plates.get(el) === plate) plate.whole();
    },
    () => {},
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
      plate.setScene(scene);
    });
  }
}

function plateObserver(): IntersectionObserver {
  observer ??= new IntersectionObserver(onIntersect);
  return observer;
}

/*
 * Turning plates: every plate a filter hides or shows again in one commit is handled together, in a microtask after it,
 * reading the page once (their boxes, then their animations) and then writing.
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
  const anims = animationsOf(new Set(looks.filter((l) => l.ink === "run").map((l) => l.el)));
  const whole: typeof looks = [];

  for (const look of looks) {
    const { el, leaving, ink, box } = look;
    const plate = plates.get(el);
    if (!plate) continue;
    if (ink === "run") {
      // Mid-paint or mid-erase: turn round from here. Going, the colour drains first and the strokes follow.
      const own = anims.get(el) ?? [];
      for (const a of own) a.updatePlaybackRate(leaving ? (isColour(a) ? DRAIN_RATE : WIPE_RATE) : 1);
      if (leaving) watchErase(el, own);
      else watchPaint(el, own);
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
    if (ink === "wait" || !inView || reducedMotion()) plate.latest.current.onGone?.();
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
      if (!plate?.latest.current.leaving || el.dataset.ink === "run") return;
      const scene = sceneFor(el, plate.latest.current.card, plate.latest.current.art);
      plate.setScene({ ...scene, erase: { lagMs: Math.max(0, lagMs - (performance.now() - asked)) } });
    });
  }
}

/*
 * A whole plate's erase, once its overlay is on the page: set every animation to the finished plate, then drain the
 * colour back to the wireframe and wipe the strokes from there. Batched like the turns.
 */
const erasing = new Map<HTMLElement, PlateScene>();

function startErase(el: HTMLElement, scene: PlateScene) {
  if (erasing.size === 0) queueMicrotask(flushErases);
  erasing.set(el, scene);
}

function flushErases() {
  const batch = new Map(erasing);
  erasing.clear();
  const anims = animationsOf(new Set(batch.keys()));
  for (const [el, scene] of batch) {
    const plate = plates.get(el);
    // Shown again while its erase was being laid out: it stays whole.
    if (!plate?.latest.current.leaving) {
      plate?.whole();
      continue;
    }
    const own = anims.get(el) ?? [];
    const lag = scene.erase?.lagMs ?? 0;
    for (const a of own) {
      if (isColour(a)) {
        a.currentTime = (Number(a.effect?.getComputedTiming().endTime) || 0) + lag * -DRAIN_RATE;
        a.updatePlaybackRate(DRAIN_RATE);
      } else {
        a.currentTime = scene.delay + scene.inkedAt + (lag + DRAIN_MS) * -WIPE_RATE;
        a.updatePlaybackRate(WIPE_RATE);
      }
    }
    watchErase(el, own);
  }
}

/** The ink colour of the sheet a plate sits on, read once per list. */
const inkOfList = new WeakMap<Element, string>();
function inkOf(el: HTMLElement): string {
  const list = el.parentElement ?? el;
  let ink = inkOfList.get(list);
  if (!ink) {
    const style = getComputedStyle(el);
    ink = style.getPropertyValue("--foreground").trim() || style.color;
    inkOfList.set(list, ink);
  }
  return ink;
}

function finish(el: HTMLElement, vars: Iterable<string>) {
  delete el.dataset.ink;
  for (const v of vars) el.style.removeProperty(v);
}

const noSubscribe = () => () => {};

/**
 * Paints a card plate in with an ink brush as it scrolls into view: its outline traced in calligraphy strokes, the name
 * written and the art's own contours inked inside, then the card's colours blooming out of the ink like watercolour in
 * paper until the plate stands exactly as it renders (`plate-ink-scene`, the `ink-*` keyframes in globals.css). Every
 * plate in view paints at once, each column as the brush reaches it, left to right. Plates that came with the server's
 * HTML are already on screen, so they stay put; plates a visitor's action brings (a build, a view toggle, a card added)
 * are painted.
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
  const vars = useRef<string[]>([]);
  const [scene, setScene] = useState<PlateScene | null>(null);
  const [sketch, setSketch] = useState<string | null>(null);

  useLayoutEffect(() => {
    latest.current = { card, art, leaving, onGone };
  });

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const whole = () => {
      finish(el, vars.current);
      setScene(null);
      setSketch(null);
    };
    plates.set(el, { latest, setScene, whole });
    if (scope) trackPlate(el, scope);
    const done = (e: AnimationEvent) => {
      // A finished erase is the presence's to clear (`onGone`): the plate must stay blank until it goes.
      if (e.target !== el || e.animationName !== PLATE_ANIMATION || latest.current.leaving) return;
      whole();
    };
    el.addEventListener("animationend", done);
    if (!fromServer.current && !reducedMotion()) {
      el.dataset.ink = "wait";
      plateObserver().observe(el);
    }
    return () => {
      plates.delete(el);
      if (scope) untrackPlate(el);
      turns.delete(el);
      erasing.delete(el);
      observer?.unobserve(el);
      el.removeEventListener("animationend", done);
      finish(el, vars.current);
    };
  }, [ref, scope]);

  // The plate's own animations start in the same frame as the overlay's, so stroke and colour stay in step.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || !scene) return;
    const next = sceneVars(scene);
    vars.current = Object.keys(next);
    for (const [k, v] of Object.entries(next)) el.style.setProperty(k, v);
    el.dataset.ink = "run";
    if (scene.erase) startErase(el, scene);
    const art = scene.art;
    if (!art) return;
    // The art's sketch: an erase uses one already drawn or goes without; a paint has one drawn, in a frame's budget.
    onFrame(() => {
      if (!el.isConnected) return;
      const ink = inkOf(el);
      if (scene.erase) {
        const drawn = drawnSketch(art.url, art.w, art.h, ink);
        if (drawn) setSketch(drawn);
      } else void inkSketch(art.url, art.w, art.h, ink).then(setSketch);
    });
  }, [ref, scene]);

  // Hidden by a filter, or shown again: erase from here, or paint back in from here.
  const wasLeaving = useRef(false);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || leaving === wasLeaving.current) return;
    wasLeaving.current = leaving;
    turn(el, leaving);
  }, [ref, leaving]);

  return scene ? <InkLayer scene={scene} sketch={sketch} /> : null;
}
