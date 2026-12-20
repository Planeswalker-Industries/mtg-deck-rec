"use client";

import { useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { cn } from "cn";
import { ProgressBar } from "@/components/ui/progress-bar";
import { WARMING_UP_LABEL, useWarmingUpPhrase } from "@/lib/api/warm-up";
import { useIsClient } from "@/lib/use-is-client";
import { CardBack } from "./card-back";

const CARDS = 5;
/** Each card leaves a beat after the one above it, so the split ripples down the stack. */
const SHUFFLE_STAGGER_S = 0.07;
/** At rest the stack fans a little: each card sits this far right and up of the one above it. */
const REST_STEP_PX = 2;
/** And turns this much more than the one above it, around the middle card. */
const REST_TILT_DEG = 1.5;
/** The middle card of the five, the one that sits square at rest. */
const MIDDLE_CARD = 2;
/** How far a card splits to its side, each lower card a little further, so the halves spread like a riffle. */
const SPLIT_X_PX = 40;
const SPLIT_X_STEP_PX = 4;
/** How far a card lifts as it splits, each lower card a little higher. */
const SPLIT_LIFT_PX = 16;
const SPLIT_LIFT_STEP_PX = 3;
/** How far a split card tips toward its side. */
const SPLIT_TILT_DEG = 10;

/** A held shuffle (a page loading) waits this long before it fades in: a quick load shows only the outline. */
const SHOW_DELAY_MS = 250;
/** The fade in after the hold: short, so the shuffle reads as arriving rather than blinking on. */
const FADE_MS = 200;
/** The fade's keyframes (globals.css), in CSS so a page's loading fallback fades in from the server's HTML. */
const FADE_KEYFRAMES = "page-loading-in";
/**
 * A shuffle that mounts this soon after one went away is the same wait handed on (a page's server fallback giving way
 * to its browser load, Next Steps' opening shuffle to the step's own): it carries on, so it doesn't blink out and back.
 */
const HANDOFF_MS = 500;
/** Once on screen, a shuffle stays at least this long (owner, 2026-12-20), so a quick answer never flashes it. */
const MIN_SHOWN_MS = 500;
/** What the shuffle leaves inert under it: the page and the footer, never the header, whose links stay in reach. */
const UNDER_SHROUD = "[data-under-shroud]";

/** The last shuffle to go away: when its wait began and when it went (the page clock), or none yet. */
let lastShuffle: { startedAt: number; goneAt: number } | null = null;
/** A copy of a shuffle that went before its half second was up, held on screen until it is, and its release. */
let lingering: { ghost: HTMLElement; timer: number; release: () => void } | null = null;
/** How many shuffles hold the page inert (one over another, or a lingering copy). */
let holding = 0;
/** What had focus when the page went inert, so it gets it back. */
let focusBefore: HTMLElement | null = null;

/** Makes the page under the shuffle inert, so nothing there can be tapped, swiped or focused; returns its release. */
function holdPage(): () => void {
  holding += 1;
  if (holding === 1) {
    focusBefore = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    for (const el of document.querySelectorAll<HTMLElement>(UNDER_SHROUD)) el.inert = true;
  }
  let released = false;
  return () => {
    if (released) return;
    released = true;
    holding -= 1;
    if (holding > 0) return;
    for (const el of document.querySelectorAll<HTMLElement>(UNDER_SHROUD)) el.inert = false;
    // Inert took focus away; the control the player last used gets it back, unless they have moved on since.
    if (focusBefore?.isConnected && (document.activeElement === null || document.activeElement === document.body)) {
      focusBefore.focus({ preventScroll: true });
    }
    focusBefore = null;
  };
}

/** Takes a lingering copy down at once: a new shuffle carries on from it. */
function endLinger() {
  if (lingering === null) return;
  window.clearTimeout(lingering.timer);
  lingering.ghost.remove();
  lingering.release();
  lingering = null;
}

/**
 * Leaves a still-silent copy of a shuffle that went too soon on screen for what is left of its half second. The copy
 * is outside React, so the page under it can render; it keeps the page inert and the tour waiting (`data-shuffle`).
 */
function linger(layer: HTMLElement, ms: number) {
  endLinger();
  const ghost = layer.cloneNode(true) as HTMLElement;
  ghost.removeAttribute("role");
  ghost.removeAttribute("aria-label");
  ghost.setAttribute("aria-hidden", "true");
  ghost.style.animation = "none";
  document.body.append(ghost);
  // The copy's cards start their loop over; the document's clock puts them back on the beat they had.
  for (const animation of ghost.getAnimations({ subtree: true })) animation.startTime = 0;
  const release = holdPage();
  lingering = { ghost, release, timer: window.setTimeout(endLinger, ms) };
}

/**
 * The loading shuffle, the one look every wait uses: a small stack of cards shuffling in the middle of a dimmed,
 * blurred window, with its label under it as plain text. It covers everything on screen, and the page and footer
 * under it are inert, so nothing there can be tapped or swiped by accident; the header's links still take a tap. It
 * sits in <body> (a portal once hydrated), so no sheet's stacking can paint over it. Once shown it stays at least half
 * a second. With reduced motion it's a still, fanned stack.
 *
 * `detail` is one sentence under the label on what is happening; `loader` adds a sweeping pill bar for work with no
 * steps to count; `children` sit under those (a count and a bar for a load that knows its length). `hold` is for a
 * page loading (`PageLoading`): a quarter second's wait and a fade before it shows, so a quick load never shows it.
 * While a recommendation request is being retried (`warm-up.ts`) the label says a run of warming-up lines instead
 * ("Stacking the deck…"), so a slow first load reads as work in progress, not as a fault; its accessible name says
 * "Warming up" once.
 */
export function ShuffleDeck({
  label,
  detail,
  loader = false,
  hold = false,
  children,
}: {
  label: string;
  detail?: string;
  loader?: boolean;
  hold?: boolean;
  children?: ReactNode;
}) {
  const phrase = useWarmingUpPhrase();
  const shown = phrase ?? label;
  const name = phrase ? WARMING_UP_LABEL : label;
  const client = useIsClient();
  const layer = useRef<HTMLDivElement>(null);
  // The layer as last drawn: the server's copy, then the portal's. React clears `layer` before the unmount cleanup.
  const drawn = useRef<HTMLDivElement | null>(null);
  // When this wait began on the page clock (the document timeline's): handed on from a shuffle just gone, or read
  // from the server copy's fade, or now. Settled in the first layout pass.
  const startedAt = useRef<number | null>(null);
  const [handedOn] = useState(() => {
    if (lastShuffle === null) return null;
    return performance.now() - lastShuffle.goneAt < HANDOFF_MS ? lastShuffle.startedAt : null;
  });

  // Each layer drawn (the server's, then the portal's) takes the wait's start, so its fade carries on where it was.
  useLayoutEffect(() => {
    const el = layer.current;
    if (!el) return;
    drawn.current = el;
    const fade = el.getAnimations().find((a) => a instanceof CSSAnimation && a.animationName === FADE_KEYFRAMES);
    if (startedAt.current === null) {
      const running = fade?.startTime;
      startedAt.current = handedOn ?? (typeof running === "number" ? running : performance.now());
    }
    if (fade) fade.startTime = startedAt.current;
  }, [client, handedOn]);

  // While shown: a copy still lingering gives way, the page goes inert; when it goes, a copy stays out the half second.
  useLayoutEffect(() => {
    endLinger();
    const release = holdPage();
    return () => {
      const now = performance.now();
      const began = startedAt.current ?? now;
      lastShuffle = { startedAt: began, goneAt: now };
      const visibleAt = began + (hold ? SHOW_DELAY_MS : 0);
      const left = visibleAt + MIN_SHOWN_MS - now;
      if (drawn.current && now >= visibleAt && left > 0) linger(drawn.current, left);
      release();
    };
  }, [hold]);

  const shroud = (
    <div
      ref={layer}
      role="status"
      aria-label={name}
      // A tour waits behind it (`tour-dom.ts`): nothing on the page is ready to explain yet.
      data-shuffle
      // Taps fall through to the header; the page under it is inert (`holdPage`).
      className="pointer-events-none fixed inset-0 z-70 flex flex-col items-center justify-center gap-4 bg-background/80 backdrop-blur-sm"
      style={hold ? { animation: `${FADE_KEYFRAMES} ${FADE_MS}ms ease-out ${SHOW_DELAY_MS}ms both` } : undefined}
    >
      <ShuffleStack />
      {/* Hidden from screen readers: the layer's name says it once, not a new line every few seconds. */}
      <p aria-hidden className="text-sm font-semibold text-muted-foreground">
        {shown}
      </p>
      {detail && <p className="max-w-xs text-center text-sm text-muted-foreground">{detail}</p>}
      {loader && <ProgressBar value={null} label={name} className="w-48" />}
      {children && <div className="flex max-w-xs flex-col items-center gap-1.5 text-center text-sm text-muted-foreground">{children}</div>}
    </div>
  );
  // The server's HTML draws it in place, so a page's fallback shuffles before hydrating; after that it moves to <body>.
  return client ? createPortal(shroud, document.body) : shroud;
}

/** One card's rest and split pose, as the custom properties `shuffle-split` (globals.css) moves it between. */
function cardPose(i: number): CSSProperties {
  const side = i % 2 === 0 ? -1 : 1;
  const rest = { x: i * REST_STEP_PX, y: -i * REST_STEP_PX, tilt: (i - MIDDLE_CARD) * REST_TILT_DEG };
  const restTransform = `translate(${rest.x}px, ${rest.y}px) rotate(${rest.tilt}deg)`;
  return {
    zIndex: CARDS - i,
    // The still pose under the animation, and all reduced motion shows.
    transform: restTransform,
    animationDelay: `${i * SHUFFLE_STAGGER_S}s`,
    "--rest": restTransform,
    "--split": `translate(${side * (SPLIT_X_PX + i * SPLIT_X_STEP_PX)}px, ${-(SPLIT_LIFT_PX + i * SPLIT_LIFT_STEP_PX)}px) rotate(${side * SPLIT_TILT_DEG}deg)`,
  } as CSSProperties;
}

/**
 * The shuffling stack on its own: five card backs that split left and right and settle back, or a still fanned stack
 * with reduced motion. A CSS animation, so a page's loading fallback shuffles from the server's HTML before (or
 * without) hydrating. A stack the browser renders sets its loop to the document's clock before it paints, so two such
 * stacks, one replacing the other, keep the same beat; a fallback that never hydrates keeps its own.
 */
export function ShuffleStack() {
  const stack = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    // The document timeline's zero: every stack on the page then runs the same loop, each card at its own delay.
    for (const animation of stack.current?.getAnimations({ subtree: true }) ?? []) animation.startTime = 0;
  }, []);

  return (
    <div ref={stack} className="relative w-28">
      {Array.from({ length: CARDS }, (_, i) => (
        <div key={i} className={cn("animate-shuffle-split", i > 0 && "absolute inset-0")} style={cardPose(i)}>
          <CardBack sizes="112px" eager />
        </div>
      ))}
    </div>
  );
}
