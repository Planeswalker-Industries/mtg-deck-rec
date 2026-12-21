"use client";

import { useEffect, useRef, useSyncExternalStore, type ReactNode, type RefObject } from "react";
import { Sparkles } from "lucide-react";
import type { Finish } from "@mtg/core/contract";
import { cn } from "cn";
import styles from "./foil-card.module.css";

/**
 * How long after the last scroll event the page counts as at rest: longer than the gap between a mouse wheel's notches,
 * so one turn of the wheel reads as one scroll and the glint doesn't flicker between them.
 */
const SCROLL_REST_MS = 150;
/** Set on the root while the page scrolls; a still foil's scroll glint shows only then (`foil-card.module.css`). */
const SCROLLING_ATTRIBUTE = "data-foil-scrolling";
/**
 * Set on a still foil's own box (its surface, or its list row) while its one-time sweep waits its turn or plays, with
 * `--glint-delay` saying where in the wave it starts, so anything beside the card can play in step. The crossing itself
 * starts `--glint-lead` later (set on the box by `foil-card.module.css`, 0 without scroll-driven animations), once the
 * resting streak has faded. A grid card's pocket gets both as well (`POCKET_SELECTOR`), so its finish label shimmers
 * with the card.
 */
const SWEEP_ATTRIBUTE = "data-glint-sweep";
/**
 * The item that holds a still foil and what sits beside it (its finish label): a grid card's pocket, or the list row,
 * which is the box itself. The box's own timing does not reach a label outside it, so the sweep marks this too.
 */
const POCKET_SELECTOR = "li";
/**
 * The longest wait in one wave of sweeps (the card furthest right and down): a screen of foils sweeps as one diagonal
 * wave, left before right and top before bottom, that is over within 1.3 s with each card's 700 ms crossing.
 */
const SWEEP_WAVE_MS = 600;
/** The share of a card in view before it counts as seen: a card barely past the edge would sweep where nobody sees it. */
const IN_VIEW_SHARE = 0.5;

/** Whether a copy of this finish reflects: `FoilCard` shows it as a foil, and an interactive one casts its own shadow. */
export function reflects(finish: Finish | undefined): finish is "foil" | "etched" {
  return finish === "foil" || finish === "etched";
}

export function FoilCard({
  finish,
  interactive = false,
  flash = false,
  onDark = false,
  sensor = false,
  children,
}: {
  finish: Finish | undefined;
  interactive?: boolean;
  /**
   * With `interactive`: a streak of light crosses the card each time its face lands (an enlarged card the player opened,
   * not a preview).
   */
  flash?: boolean;
  /** With `interactive`: the card floats on the zoom's dark layer, where its shadow has to be deeper and wider to show. */
  onDark?: boolean;
  /**
   * With `interactive`: the phone's orientation tilts the card too (an enlarged card the player opened); the zoom shows
   * the control that asks for it where the browser needs a say-so (`useTiltSensor`).
   */
  sensor?: boolean;
  children: ReactNode;
}) {
  if (!reflects(finish)) return children;
  if (interactive)
    return (
      <TiltingCard finish={finish} flash={flash} onDark={onDark} sensor={sensor}>
        {children}
      </TiltingCard>
    );
  return <StillCard finish={finish}>{children}</StillCard>;
}

/** A grid pocket's foil: the card stays still, and its reflection glints as it scrolls and sweeps once as it appears. */
function StillCard({ finish, children }: { finish: Finish; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useStillFoil(ref);
  return (
    <div ref={ref} className={`${styles.surface} ${styles.glintTimeline} ${styles.glint}`} data-finish={finish}>
      {children}
    </div>
  );
}

/**
 * The class a list row takes when it shows a foil or etched copy's art, which makes the row the foil's own box. The row
 * is the glint's timeline: it clips its content (`overflow: hidden`), which makes the row, not the page, the scrollport
 * of anything inside it. It is also what is watched into view and carries the sweep.
 */
export function glintTimeline(finish: Finish | undefined): string | undefined {
  return reflects(finish) ? styles.glintTimeline : undefined;
}

/** A foil or etched row's glint, laid over the art it sits in; the row carries `glintTimeline`. */
export function FoilGlint({ finish }: { finish: Finish | undefined }) {
  if (!reflects(finish)) return null;
  return <RowGlint finish={finish} />;
}

/**
 * A shiny finish's word beside its card ("Foil", "Also etched"): a sparkle, then the word in the finish's ink, which
 * the card's sweep crosses too when the label sits in the card's list row or grid pocket. The word stays a plain text
 * node, so the label reads, and is found, as just that word.
 */
export function FinishInk({ finish, children }: { finish: "foil" | "etched"; children: string }) {
  return (
    <span data-finish-label={finish} className={styles.finishLabel}>
      <Sparkles aria-hidden className={styles.finishIcon} />
      <span className={styles.finishInk}>{children}</span>
    </span>
  );
}

function RowGlint({ finish }: { finish: Finish }) {
  const ref = useRef<HTMLSpanElement>(null);
  useStillFoil(ref);
  return <span ref={ref} aria-hidden data-finish={finish} className={`pointer-events-none absolute inset-0 ${styles.glint}`} />;
}

/**
 * Each still foil's own box on the page: its glint's element, whether it has been seen (come into view) yet, and the
 * elements a sweep marks (the box, and its pocket when that is another element), found once while it is on the page.
 */
const foils = new Map<Element, { glint: Element; seen: boolean; marked: HTMLElement[] }>();
const inView = new Set<Element>();
/** The boxes sweeping now, each with its sweep's animation (null until the browser has made it). */
const sweeping = new Map<Element, Animation | null>();
let observer: IntersectionObserver | null = null;
let reduceMotion: MediaQueryList | null = null;
let lastScrollAt = 0;
let restTimer: number | null = null;

const scrolling = () => restTimer !== null;
const share = (value: number) => Math.min(1, Math.max(0, value));

/**
 * The one listener every still foil shares, on the document's capture phase so it also hears panels that scroll. It
 * writes the root attribute only when scrolling starts and once the page has rested, never on every event. A scroll
 * takes over from the sweeps still waiting their turn (they end, and their cards brighten with the scroll); a sweep
 * already crossing its card finishes, and the stylesheet holds that card's scroll glint until it has.
 */
function onScroll() {
  lastScrollAt = performance.now();
  if (scrolling() || reduceMotion?.matches) return;
  document.documentElement.setAttribute(SCROLLING_ATTRIBUTE, "");
  restTimer = window.setTimeout(settle, SCROLL_REST_MS);
  for (const [box, run] of sweeping) if ((run?.effect?.getComputedTiming().progress ?? null) === null) endSweep(box);
}

/** Waits out the rest from the latest scroll event, then lets the glint fade. */
function settle() {
  const wait = lastScrollAt + SCROLL_REST_MS - performance.now();
  if (wait > 0) {
    restTimer = window.setTimeout(settle, wait);
    return;
  }
  restTimer = null;
  document.documentElement.removeAttribute(SCROLLING_ATTRIBUTE);
}

/** A foil seen for the first time while the page is at rest sweeps; one first seen during a scroll was glinted on. */
function onView(entries: IntersectionObserverEntry[]) {
  const wave: [Element, DOMRectReadOnly][] = [];
  for (const entry of entries) {
    const box = entry.target;
    const foil = foils.get(box);
    if (!foil) continue;
    if (entry.intersectionRatio < IN_VIEW_SHARE) {
      inView.delete(box);
      continue;
    }
    inView.add(box);
    if (foil.seen) continue;
    foil.seen = true;
    wave.push([box, entry.boundingClientRect]);
  }
  sweep(wave);
}

/**
 * Sweeps these boxes as one diagonal wave from the first of them: each waits by its place on the screen. All the
 * writes come first, then one look at the animations they made, which the box's sweep then waits on to end.
 */
function sweep(wave: (readonly [Element, DOMRectReadOnly])[]) {
  if (wave.length === 0 || scrolling() || reduceMotion?.matches) return;
  const place = (rect: DOMRectReadOnly) => (share(rect.left / window.innerWidth) + share(rect.top / window.innerHeight)) / 2;
  const first = Math.min(...wave.map(([, rect]) => place(rect)));
  for (const [box, rect] of wave) {
    const delay = `${Math.round((place(rect) - first) * SWEEP_WAVE_MS)}ms`;
    for (const marked of foils.get(box)?.marked ?? []) {
      marked.style.setProperty("--glint-delay", delay);
      marked.setAttribute(SWEEP_ATTRIBUTE, "");
    }
    sweeping.set(box, null);
  }
  for (const [box] of wave) {
    const glint = foils.get(box)?.glint;
    const run = box
      .getAnimations({ subtree: true })
      .find(
        (a) =>
          a.timeline === document.timeline &&
          a.effect instanceof KeyframeEffect &&
          a.effect.pseudoElement === "::before" &&
          a.effect.target === glint,
      );
    if (!run) {
      endSweep(box);
      continue;
    }
    sweeping.set(box, run);
    // Finished, or cancelled (a scroll ended it, or the card left the page): the box is as it was.
    void run.finished.then(
      () => endSweep(box, run),
      () => endSweep(box, run),
    );
  }
}

/** Ends a box's sweep (only `run`'s, when given: a later sweep of the same box is not this one's to end). */
function endSweep(box: Element, run?: Animation) {
  if (!sweeping.has(box) || (run && sweeping.get(box) !== run)) return;
  sweeping.delete(box);
  for (const marked of foils.get(box)?.marked ?? []) {
    marked.removeAttribute(SWEEP_ATTRIBUTE);
    marked.style.removeProperty("--glint-delay");
  }
}

/**
 * Sweeps every still foil in view again, as one wave: the player just asked for foils (the collection's Finish
 * filter). Call it from that choice's own handler. Cards it brings onto the page sweep as they come into view.
 */
export function replayFoilSweeps() {
  if (scrolling() || reduceMotion?.matches) return;
  // Every look at the layout first, then the writes.
  const wave = [...inView].filter((box) => !sweeping.has(box)).map((box) => [box, box.getBoundingClientRect()] as const);
  sweep(wave);
}

/**
 * Registers a still foil's own box (the nearest `glintTimeline`, from the glint's element): the shared scroll listener
 * and the one observer that sees foils come into view exist while at least one still foil is on the page. The scroll
 * glint itself needs scroll-driven animations (the stylesheet decides); the sweep does not.
 */
function useStillFoil(ref: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const glint = ref.current;
    const box = styles.glintTimeline && glint?.closest(`.${CSS.escape(styles.glintTimeline)}`);
    if (!glint || !box) return;
    if (foils.size === 0) {
      reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
      observer = new IntersectionObserver(onView, { threshold: IN_VIEW_SHARE });
      document.addEventListener("scroll", onScroll, { capture: true, passive: true });
    }
    const pocket = box.closest<HTMLElement>(POCKET_SELECTOR);
    foils.set(box, { glint, seen: false, marked: pocket && pocket !== box ? [box as HTMLElement, pocket] : [box as HTMLElement] });
    observer?.observe(box);
    return () => {
      endSweep(box);
      observer?.unobserve(box);
      foils.delete(box);
      inView.delete(box);
      if (foils.size > 0) return;
      observer?.disconnect();
      observer = null;
      document.removeEventListener("scroll", onScroll, { capture: true });
      if (restTimer !== null) window.clearTimeout(restTimer);
      restTimer = null;
      document.documentElement.removeAttribute(SCROLLING_ATTRIBUTE);
    };
  }, [ref]);
}

/**
 * Access to the phone's orientation sensor, for the page's life (never stored beyond it):
 *
 * - `none`: nothing to follow or ask for: no sensor API, or a primary pointer that can hover (a mouse or a touchpad,
 *   touchscreen laptops included), which tilts the card itself and would fight a sensor's steady readings.
 * - `open`: the browser hands readings over without a permission call: follow them.
 * - `unasked`: the browser has a permission call, which works only from a press: the zoom shows a control for it.
 *   Some browsers answer it with a system prompt, others at once.
 * - `asking`: that press was made and the answer has not come yet.
 * - `granted` / `refused`: the answer, kept so the next card opened neither asks again nor offers the control.
 */
type SensorAccess = "none" | "open" | "unasked" | "asking" | "granted" | "refused";
/** `following`: an opened enlarged foil is taking its tilt from the sensor, which has sent a reading. */
interface SensorState {
  access: SensorAccess;
  following: boolean;
}
/** The browser's sensor event class, with the static permission call some browsers have and TypeScript's DOM types leave out. */
type OrientationEventClass = typeof DeviceOrientationEvent & { requestPermission?: () => Promise<PermissionState> };

/**
 * How far the phone turns from the way it was held when the card opened to tip the card all the way (`--foil-x` or
 * `--foil-y` at 1): a turn of the wrist, as when catching the light on a card in hand, without moving the arm.
 */
const SENSOR_RANGE_DEG = 20;
/** Half a turn: a change in a sensor angle is taken the short way round, within half a turn either way. */
const HALF_TURN_DEG = 180;
/** A primary pointer that cannot hover: a phone or a tablet, held and touched (`initialSensorAccess`). */
const HELD_DEVICE_QUERY = "(hover: none)";

const SERVER_SENSOR: SensorState = { access: "none", following: false };
let sensorNow: SensorState | null = null;
const sensorListeners = new Set<() => void>();

function sensorSnapshot(): SensorState {
  sensorNow ??= { access: initialSensorAccess(), following: false };
  return sensorNow;
}

/**
 * The sensor is for a device held in the hand and touched, the same test the zoom's hint uses (`hover: none`): a
 * primary pointer that can hover tilts the card itself, and the permission call exists on desktop browsers too. That
 * test alone is enough: a touch-first device reports `hover: none`, and a laptop's touchscreen doesn't make it so.
 * Read once for the page; a tablet docked to a keyboard keeps the answer it started with until the page reloads.
 */
function initialSensorAccess(): SensorAccess {
  if (typeof DeviceOrientationEvent === "undefined" || !window.matchMedia(HELD_DEVICE_QUERY).matches) return "none";
  return typeof (DeviceOrientationEvent as OrientationEventClass).requestPermission === "function" ? "unasked" : "open";
}

function setSensor(next: Partial<SensorState>) {
  const current = sensorSnapshot();
  if (Object.entries(next).every(([key, value]) => current[key as keyof SensorState] === value)) return;
  sensorNow = { ...current, ...next };
  for (const listener of sensorListeners) listener();
}

function subscribeSensor(listener: () => void) {
  sensorListeners.add(listener);
  return () => {
    sensorListeners.delete(listener);
  };
}

const sensorAllowed = (access: SensorAccess) => access === "open" || access === "granted";

/**
 * Asks for the sensor (with a system prompt, in a browser that shows one). Call it straight from the press on the
 * zoom's control, before any await: the call works only from a press. Whatever the answer, the control goes; a
 * failure counts as a refusal.
 */
function askForSensor() {
  const request = (DeviceOrientationEvent as OrientationEventClass).requestPermission;
  if (sensorSnapshot().access !== "unasked" || !request) return;
  setSensor({ access: "asking" });
  const refuse = () => setSensor({ access: "refused" });
  try {
    request.call(DeviceOrientationEvent).then((answer) => setSensor({ access: answer === "granted" ? "granted" : "refused" }), refuse);
  } catch {
    refuse();
  }
}

/**
 * For the enlarged card's layer: `ask` when the sensor needs the player's say-so (pressed from a control, never on
 * its own), and whether the open card follows the sensor now.
 */
export function useTiltSensor(): { ask: (() => void) | undefined; following: boolean } {
  const state = useSyncExternalStore(subscribeSensor, sensorSnapshot, () => SERVER_SENSOR);
  return { ask: state.access === "unasked" ? askForSensor : undefined, following: state.following };
}

/** A change in an angle, the short way round. */
function turnBetween(from: number, to: number) {
  return ((((to - from + HALF_TURN_DEG) % (2 * HALF_TURN_DEG)) + 2 * HALF_TURN_DEG) % (2 * HALF_TURN_DEG)) - HALF_TURN_DEG;
}

const clampTilt = (value: number) => Math.min(1, Math.max(-1, value));

/**
 * Only a preview listens to the pointer, on the window: a collection can have thousands of pockets. Still foils share
 * one scroll listener and one observer (`useStillFoil`) and move their glint in CSS. Two sources write the same two
 * values (`tiltTo`), which drive everything that moves on the card in CSS (its tilt, the sheen, the rim and the
 * shadow): the pointer, and with `sensor` (an enlarged card the player opened) the phone's orientation. A finger held
 * on the screen wins over the sensor; let go, the card goes back to the sensor's tilt.
 */
function TiltingCard({
  finish,
  flash,
  onDark,
  sensor,
  children,
}: {
  finish: Finish;
  flash: boolean;
  onDark: boolean;
  sensor: boolean;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const card = ref.current!;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)");
    let frame = 0;
    /** A finger holding and sliding the card: it owns the tilt until it lifts. */
    let held = false;
    /** How the phone was held at its first reading (and the screen's rotation then); the tilt is the change from it. */
    let baseline: { beta: number; gamma: number; angle: number } | null = null;
    /** The sensor's latest tilt, which the card goes back to when a finger lets go. */
    let reading: { x: number; y: number } | null = null;
    let listening = false;
    /** Where the light is, each from -1 to 1 (0 is the card lying flat): left to right, and top to bottom. */
    function tiltTo(x: number, y: number) {
      card.style.setProperty("--foil-x", String(x));
      card.style.setProperty("--foil-y", String(y));
    }
    /** One write a frame, whichever source asks: the latest wins. */
    function schedule(x: number, y: number) {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => tiltTo(x, y));
    }
    function reset() {
      cancelAnimationFrame(frame);
      held = false;
      card.style.removeProperty("--foil-x");
      card.style.removeProperty("--foil-y");
    }
    /** A finger let go: back to the sensor's tilt when there is one, else flat. */
    function settle() {
      if (!reading) return reset();
      held = false;
      schedule(reading.x, reading.y);
    }
    function move(e: PointerEvent) {
      if (!e.isPrimary || reduce.matches || (e.pointerType !== "mouse" && !e.buttons)) return;
      if (e.pointerType !== "mouse") held = true;
      // Viewport coordinates keep the reflection steady as the card's bounds change.
      schedule((2 * e.clientX) / window.innerWidth - 1, (2 * e.clientY) / window.innerHeight - 1);
    }
    function release(e: PointerEvent) {
      if (e.isPrimary && e.pointerType !== "mouse") settle();
    }
    /**
     * A reading from the phone's orientation sensor. Beta (front to back) and gamma (left to right) are angles in the
     * phone's own frame, whichever way up the screen is; turned by the screen's rotation, tipping the top of the phone
     * away moves the light the same way on screen in portrait and either landscape. A rotation of the screen takes a
     * fresh baseline: the phone was turned a quarter round on purpose, not tilted.
     */
    function orient(e: DeviceOrientationEvent) {
      if (e.beta === null || e.gamma === null) return;
      const angle = (screen.orientation as ScreenOrientation | undefined)?.angle ?? 0;
      if (!baseline || baseline.angle !== angle) baseline = { beta: e.beta, gamma: e.gamma, angle };
      const frontBack = turnBetween(baseline.beta, e.beta);
      const sideways = turnBetween(baseline.gamma, e.gamma);
      const turn = (angle * Math.PI) / HALF_TURN_DEG;
      reading = {
        x: clampTilt((frontBack * Math.sin(turn) + sideways * Math.cos(turn)) / SENSOR_RANGE_DEG),
        y: clampTilt((frontBack * Math.cos(turn) - sideways * Math.sin(turn)) / SENSOR_RANGE_DEG),
      };
      setSensor({ following: true });
      if (!held) schedule(reading.x, reading.y);
    }
    /**
     * Listens to the sensor only while this opened card is up, allowed and motion is welcome. The readings never leave
     * the device: they stay in this closure, only ever tilt the card, are sent nowhere and stored nowhere, and are gone
     * when the card closes (`/privacy` promises no tracking).
     */
    function follow() {
      const want = sensor && !reduce.matches && sensorAllowed(sensorSnapshot().access);
      if (want === listening) return;
      listening = want;
      baseline = null;
      reading = null;
      if (want) window.addEventListener("deviceorientation", orient);
      else {
        window.removeEventListener("deviceorientation", orient);
        setSensor({ following: false });
      }
    }
    function onReduce() {
      reset();
      follow();
    }
    window.addEventListener("pointermove", move, true);
    window.addEventListener("pointerup", release, true);
    window.addEventListener("pointercancel", settle, true);
    window.addEventListener("blur", reset);
    reduce.addEventListener("change", onReduce);
    follow();
    const unsubscribe = sensor ? subscribeSensor(follow) : undefined;
    return () => {
      unsubscribe?.();
      if (listening) {
        window.removeEventListener("deviceorientation", orient);
        setSensor({ following: false });
      }
      reset();
      window.removeEventListener("pointermove", move, true);
      window.removeEventListener("pointerup", release, true);
      window.removeEventListener("pointercancel", settle, true);
      window.removeEventListener("blur", reset);
      reduce.removeEventListener("change", onReduce);
    };
  }, [sensor]);
  return (
    <div ref={ref} data-finish={finish} className={cn(styles.surface, styles.tilt, flash && styles.flash, onDark && styles.onDark)}>
      {children}
      {/* The card's edge catching the light: its own layer, since a shadow on the surface would paint under the image. */}
      <span aria-hidden data-foil-rim="" className={styles.rim} />
    </div>
  );
}
