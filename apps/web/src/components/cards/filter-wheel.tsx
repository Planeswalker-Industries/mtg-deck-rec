"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import Image from "next/image";
import { AnimatePresence, motion, useReducedMotion, type PanInfo } from "motion/react";
import type { ManaColor } from "@mtg/core/collection";
import { cn } from "cn";
import { MANA_SYMBOL_URL } from "@/components/deck/color-identity";
import { useIsClient } from "@/lib/use-is-client";
import { FOCUS_RING } from "@/lib/constants";
import { buttonVariants } from "@/components/ui/button";

/** The wheel's diameter on a 390 px phone: each wedge's icon gets a full 44 px target with room around it. */
const WHEEL_PX = 300;
/** From sm up the wheel hangs under its button, a little smaller, this far below it. */
const POPOVER_WHEEL_PX = 280;
const POPOVER_GAP_PX = 8;
/** The wheel never comes closer than this to the screen's sides (narrow phones; a popover near the edge). */
const WHEEL_SIDE_GAP_PX = 24;
/** The brass rim's width around the wedges. */
const RIM_PX = 5;
/** The hub's radius as a share of the wheel's: big enough for a 44 px target and a short line of text. */
const HUB_SHARE = 0.3;
/** Where a wedge's icon sits between the hub and the rim (0 at the hub, 1 at the rim). */
const ICON_SPOT = 0.55;
/** A wedge's icon: a 44 px touch target holding a 32 px pip. */
const ICON_TARGET_PX = 44;
/** Off, a wedge keeps this much of its colour, and its icon this much of its strength. */
const OFF_FILL_OPACITY = 0.28;
const OFF_ICON_OPACITY = 0.4;
/** A swipe this far up or down, or this fast, puts the wheel away. */
const DISMISS_OFFSET_PX = 80;
const DISMISS_VELOCITY_PX_S = 500;
/** How small the wheel starts as it grows out of its button. */
const CLOSED_SCALE = 0.12;
/** The wheel's open and close: a quick spring with a little give. */
const WHEEL_SPRING = { type: "spring", stiffness: 420, damping: 32 } as const;
/** The first wedge is centred straight up. */
const TOP_DEG = -90;
/** Turning a wedge on pops its icon: up to this size and back, quickly. Turning one off just fades. */
const POP_SCALE = [1, 1.3, 1];
const POP_S = 0.28;
/**
 * A scroll this soon after the visitor's own wheel, touch or scroll key is theirs, and closes a popover; any other
 * scroll is the page adjusting itself (scroll anchoring as the filter bar grows a row, the list easing to its new height
 * as a filter applies) and leaves the wheel open. Long enough for a fling's momentum.
 */
const USER_SCROLL_MS = 800;
/** Keys that scroll the page. Space only from outside the wheel: on a wedge it presses the wedge. */
const SCROLL_KEYS = new Set(["PageUp", "PageDown", "Home", "End", " ", "ArrowUp", "ArrowDown"]);
/** The middle mouse button, which starts the browser's autoscroll. */
const MIDDLE_BUTTON = 1;

/** From this width up (Tailwind's `sm`) a wheel opens as a popover under its button rather than mid-screen. */
const POPOVER_MIN_WIDTH_PX = 640;

/**
 * The colour wheel's wedges, clockwise from the top: WUBRG round the wheel as on the colour pie, with Colorless at the
 * bottom between Black and Red. Each colour is the pie's own pastel (the `--mana-*` tokens), mixed a little into the
 * paper so it melds.
 */
export const WHEEL_COLORS: readonly { key: ManaColor | "C"; fill: string }[] = [
  { key: "W", fill: "color-mix(in oklch, var(--mana-w) 85%, var(--paper))" },
  { key: "U", fill: "color-mix(in oklch, var(--mana-u) 85%, var(--paper))" },
  { key: "B", fill: "color-mix(in oklch, var(--mana-b) 85%, var(--paper))" },
  { key: "C", fill: "color-mix(in oklch, var(--mana-c) 85%, var(--paper))" },
  { key: "R", fill: "color-mix(in oklch, var(--mana-r) 85%, var(--paper))" },
  { key: "G", fill: "color-mix(in oklch, var(--mana-g) 85%, var(--paper))" },
];
/** Every mana value wedge: a brass wash on the paper. */
export const MANA_WEDGE_FILL = "color-mix(in oklch, var(--brass-light) 55%, var(--paper))";
/** A pip in a wheel's wedge, and the smaller pips in the button that opens it. */
export const WHEEL_PIP_PX = 32;
export const BUTTON_PIP_PX = 20;

export interface WheelSegment {
  key: string;
  label: string;
  on: boolean;
  onToggle: () => void;
  /** The wedge's colour (a CSS colour). */
  fill: string;
  icon: ReactNode;
}

const polar = (r: number, deg: number) => {
  const rad = (deg * Math.PI) / 180;
  return { x: r * Math.cos(rad), y: r * Math.sin(rad) };
};

/** An annular wedge from `a0` to `a1` degrees between radii `r0` and `r1`, around (0, 0). */
function wedgePath(r0: number, r1: number, a0: number, a1: number) {
  const large = a1 - a0 > 180 ? 1 : 0;
  const p0 = polar(r1, a0);
  const p1 = polar(r1, a1);
  const p2 = polar(r0, a1);
  const p3 = polar(r0, a0);
  return `M ${p0.x} ${p0.y} A ${r1} ${r1} 0 ${large} 1 ${p1.x} ${p1.y} L ${p2.x} ${p2.y} A ${r0} ${r0} 0 ${large} 0 ${p3.x} ${p3.y} Z`;
}

/** Where a wheel's button sits on the screen: its middle, and its edges for a popover to hang under or sit over. */
export interface WheelAnchor {
  x: number;
  y: number;
  top: number;
  bottom: number;
}

/**
 * A radial filter menu: each wedge toggles one filter (full colour on, faded off, a pop as it turns on), and `hub`
 * sits in the middle (a toggle or a label). On phones the page dims and the wheel grows out of its button to the middle
 * of the screen; a tap on the dim, Escape or a swipe up or down shrinks it back. As a `popover` (from sm up) it hangs
 * under its button instead (over it when there's no room below), with no dim. `centredOnButton` opens it around its
 * button's middle instead, at every width; a click outside, Escape or scrolling the page closes it (the
 * visitor's scrolling, not the page moving itself as a filter applies). The first wedge takes the focus as it opens.
 */
export function FilterWheel({
  label,
  open,
  onClose,
  anchor,
  popover,
  centredOnButton = false,
  segments,
  hub,
}: {
  label: string;
  open: boolean;
  onClose: () => void;
  /** The button it opens from, for where it grows out of and shrinks back into. */
  anchor: WheelAnchor | null;
  popover: boolean;
  /** A true radial menu: the wheel opens around its button's middle (kept on the screen), at every width. */
  centredOnButton?: boolean;
  segments: readonly WheelSegment[];
  hub?: ReactNode;
}) {
  const reduce = useReducedMotion();
  const dragged = useRef(false);
  const wheel = useRef<HTMLDivElement>(null);
  const client = useIsClient();

  // The page passes a new onClose each render; the listeners read the latest one, so they're set up once per opening
  // (and the focus moves to the first wedge once, not on every toggle).
  const close = useRef(onClose);
  useEffect(() => {
    close.current = onClose;
  }, [onClose]);
  useEffect(() => {
    if (!open) return;
    wheel.current?.querySelector("button")?.focus({ preventScroll: true });
    let scrolledAt = -Infinity;
    // Held while the visitor drags the page's scrollbar, or while the middle button's autoscroll runs.
    let holding = false;
    const inWheel = (target: EventTarget | null) => target instanceof Node && Boolean(wheel.current?.contains(target));
    const scrolling = () => {
      scrolledAt = performance.now();
    };
    const onKey = (e: KeyboardEvent) => {
      holding = false;
      if (e.key === "Escape") close.current();
      else if (SCROLL_KEYS.has(e.key) && !(e.key === " " && inWheel(e.target))) scrolling();
    };
    // A finger on a wedge jitters a little as it taps; only a touch moving outside the wheel scrolls.
    const onTouchMove = (e: TouchEvent) => {
      if (!inWheel(e.target)) scrolling();
    };
    // A press on the page's own scrollbar lands on the root element (in browsers that send one); the middle button
    // starts autoscroll anywhere. Either scrolls until the next press or key.
    const onPointerDown = (e: PointerEvent) => {
      holding = e.target === document.documentElement || e.button === MIDDLE_BUTTON;
    };
    // Letting go of the scrollbar ends its drag; the middle button's autoscroll runs on until the next press.
    const onPointerUp = (e: PointerEvent) => {
      if (e.button !== MIDDLE_BUTTON) holding = false;
    };
    // A popover hangs from its button; once the visitor scrolls the page (or a panel it sits in, such as the deck
    // tool's sidebar), it would hang from nothing. Captured, so a scroll inside any panel reaches it. Only their own
    // scrolling counts: the page moving itself while a filter applies must not close the wheel being used.
    const onScroll = () => {
      if (holding || performance.now() - scrolledAt < USER_SCROLL_MS) close.current();
    };
    const passive = { passive: true, capture: true };
    window.addEventListener("keydown", onKey);
    if (popover) {
      window.addEventListener("wheel", scrolling, passive);
      window.addEventListener("touchmove", onTouchMove, passive);
      window.addEventListener("pointerdown", onPointerDown, { capture: true });
      window.addEventListener("pointerup", onPointerUp, { capture: true });
      document.addEventListener("scroll", onScroll, passive);
    }
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("wheel", scrolling, { capture: true });
      window.removeEventListener("touchmove", onTouchMove, { capture: true });
      window.removeEventListener("pointerdown", onPointerDown, { capture: true });
      window.removeEventListener("pointerup", onPointerUp, { capture: true });
      document.removeEventListener("scroll", onScroll, { capture: true });
    };
  }, [open, popover]);

  const viewport = typeof window !== "undefined" ? { width: window.innerWidth, height: window.innerHeight } : null;
  const px = Math.min(popover ? POPOVER_WHEEL_PX : WHEEL_PX, viewport ? viewport.width - 2 * WHEEL_SIDE_GAP_PX : Infinity);
  const r = WHEEL_PX / 2;
  const rWedge = r - RIM_PX;
  const rHub = r * HUB_SHARE;
  const step = 360 / segments.length;
  const keepOn = (at: number, room: number) => Math.min(Math.max(at, WHEEL_SIDE_GAP_PX), room - px - WHEEL_SIDE_GAP_PX);
  // Where it sits when it doesn't sit mid-screen: around its button's middle, or (a popover) centred under the button,
  // over it when there's no room below, else as far down as fits. Always kept on the screen.
  const placed =
    anchor && viewport && (centredOnButton || popover)
      ? centredOnButton
        ? { left: keepOn(anchor.x - px / 2, viewport.width), top: keepOn(anchor.y - px / 2, viewport.height) }
        : {
            left: keepOn(anchor.x - px / 2, viewport.width),
            top:
              anchor.bottom + POPOVER_GAP_PX + px <= viewport.height - WHEEL_SIDE_GAP_PX
                ? anchor.bottom + POPOVER_GAP_PX
                : anchor.top - POPOVER_GAP_PX - px >= WHEEL_SIDE_GAP_PX
                  ? anchor.top - POPOVER_GAP_PX - px
                  : keepOn(viewport.height, viewport.height),
          }
      : null;
  // Grows out of the button and shrinks back into it: from the button's middle to where the wheel sits.
  const from =
    anchor && viewport
      ? placed
        ? { x: anchor.x - (placed.left + px / 2), y: anchor.y - (placed.top + px / 2), scale: CLOSED_SCALE, opacity: 0 }
        : { x: anchor.x - viewport.width / 2, y: anchor.y - viewport.height / 2, scale: CLOSED_SCALE, opacity: 0 }
      : { scale: CLOSED_SCALE, opacity: 0 };

  function onDragEnd(_: unknown, info: PanInfo) {
    if (Math.abs(info.offset.y) > DISMISS_OFFSET_PX || Math.abs(info.velocity.y) > DISMISS_VELOCITY_PX_S) onClose();
  }

  // A tap toggles; the end of a swipe that started on a wedge doesn't.
  const toggle = (segment: WheelSegment) => () => {
    if (!dragged.current) segment.onToggle();
  };

  // Into the body: a wheel opened from inside a transformed panel (the phone overlay) would otherwise be fixed to it.
  if (!client) return null;
  return createPortal(
    <AnimatePresence>
      {open && (
        <div className={cn("fixed inset-0 z-50", !placed && "flex items-center justify-center")}>
          <motion.div
            aria-hidden
            className={cn("absolute inset-0", !popover && "bg-(--wood-bar)/55")}
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onClick={onClose}
          />
          <motion.div
            ref={wheel}
            role="dialog"
            aria-label={label}
            className={cn("rounded-full shadow-lift", placed ? "absolute" : "relative")}
            style={{ width: px, height: px, touchAction: popover ? undefined : "none", ...placed }}
            initial={reduce ? { opacity: 0 } : from}
            animate={{ x: 0, y: 0, scale: 1, opacity: 1 }}
            exit={reduce ? { opacity: 0 } : from}
            transition={WHEEL_SPRING}
            drag={popover ? false : "y"}
            dragSnapToOrigin
            dragElastic={0.6}
            onPointerDown={() => {
              dragged.current = false;
            }}
            onDragStart={() => {
              dragged.current = true;
            }}
            onDragEnd={onDragEnd}
          >
            <svg viewBox={`${-r} ${-r} ${WHEEL_PX} ${WHEEL_PX}`} className="absolute inset-0 size-full" aria-hidden>
              {/* The paper disc under the wedges, so a faded wedge reads as paper, not as the dim behind. */}
              <circle r={r} fill="var(--paper)" />
              {segments.map((s, i) => {
                const mid = TOP_DEG + i * step;
                return (
                  <path
                    key={s.key}
                    d={wedgePath(rHub, rWedge, mid - step / 2, mid + step / 2)}
                    fill={s.fill}
                    fillOpacity={s.on ? 1 : OFF_FILL_OPACITY}
                    stroke="var(--brass)"
                    strokeOpacity={0.55}
                    strokeWidth={1.5}
                    className="cursor-pointer transition-[fill-opacity] duration-200"
                    onClick={toggle(s)}
                  />
                );
              })}
              {/* The aged rim: a brass band with a darker hairline inside it, as a sheet's edge. */}
              <circle r={r - RIM_PX / 2} fill="none" stroke="var(--brass)" strokeWidth={RIM_PX} />
              <circle r={rWedge} fill="none" stroke="var(--brass-deep)" strokeWidth={1} />
              <circle r={rHub} fill="var(--paper-raised)" stroke="var(--brass)" strokeWidth={2} />
            </svg>
            {segments.map((s, i) => {
              const at = polar(rHub + (rWedge - rHub) * ICON_SPOT, TOP_DEG + i * step);
              return (
                <motion.button
                  key={s.key}
                  type="button"
                  animate={s.on && !reduce ? { scale: POP_SCALE } : { scale: 1 }}
                  transition={{ duration: POP_S, ease: "easeOut" }}
                  aria-pressed={s.on}
                  aria-label={s.label}
                  onClick={toggle(s)}
                  className={`${FOCUS_RING} absolute flex items-center justify-center rounded-full transition-opacity duration-200`}
                  style={{
                    width: ICON_TARGET_PX,
                    height: ICON_TARGET_PX,
                    left: `calc(50% + ${(at.x / WHEEL_PX) * 100}% - ${ICON_TARGET_PX / 2}px)`,
                    top: `calc(50% + ${(at.y / WHEEL_PX) * 100}% - ${ICON_TARGET_PX / 2}px)`,
                    opacity: s.on ? 1 : OFF_ICON_OPACITY,
                  }}
                >
                  {s.icon}
                </motion.button>
              );
            })}
            {hub && (
              <div
                className="absolute top-1/2 left-1/2 flex -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full"
                style={{ width: `${HUB_SHARE * 100}%`, height: `${HUB_SHARE * 100}%` }}
              >
                {hub}
              </div>
            )}
          </motion.div>
        </div>
      )}
    </AnimatePresence>,
    document.body,
  );
}

/**
 * Which of a page's wheels is open, and where it opens from. `openWheel` is the buttons' `onOpen`: it puts a phone's
 * keyboard away first (the wheel wants the middle of the screen), and closing hands the focus back to the button.
 */
export function useWheelState<K extends string>() {
  const [wheel, setWheel] = useState<K | null>(null);
  const [anchor, setAnchor] = useState<WheelAnchor | null>(null);
  const [popover, setPopover] = useState(false);
  const opener = useRef<HTMLElement | null>(null);
  return {
    wheel,
    anchor,
    popover,
    openWheel(which: K, at: WheelAnchor, from: HTMLElement) {
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
      opener.current = from;
      setPopover(window.matchMedia(`(min-width: ${POPOVER_MIN_WIDTH_PX}px)`).matches);
      setAnchor(at);
      setWheel(which);
    },
    closeWheel() {
      setWheel(null);
      opener.current?.focus({ preventScroll: true });
    },
  };
}

/** The round rim the pip toggles wear (`PILL_OFF`'s border), around a picked pip in a wheel's button. */
export function PipRim({ children }: { children: ReactNode }) {
  return <span className="flex shrink-0 rounded-full border border-primary/45 p-0.5">{children}</span>;
}

/** A Scryfall pip at `px`, for the wheels and their buttons; `plus` marks the top mana value ("7+"). */
export function WheelPip({ symbol, px, plus = false }: { symbol: string; px: number; plus?: boolean }) {
  return (
    <span className="relative flex shrink-0">
      <Image src={MANA_SYMBOL_URL(symbol)} alt="" width={px} height={px} unoptimized style={{ width: px, height: px }} />
      {plus && (
        <span aria-hidden className="absolute -top-1.5 -right-2 font-mono text-sm leading-none text-foreground">
          +
        </span>
      )}
    </span>
  );
}

/** The faded look a wheel's hub toggle shares with the wedges: full strength on, faded off. */
export const hubOpacity = (on: boolean) => (on ? 1 : OFF_ICON_OPACITY);

/** The pop a hub toggle shares with the wedges' icons when it turns on. */
export function usePop(on: boolean) {
  const reduce = useReducedMotion();
  return {
    animate: on && !reduce ? { scale: POP_SCALE } : { scale: 1 },
    transition: { duration: POP_S, ease: "easeOut" },
  } as const;
}

/** The button that opens a wheel, showing what it filters on now (its picks as pips), or its name when nothing is picked. */
export function WheelButton({
  label,
  empty,
  children,
  onOpen,
  className,
}: {
  label: string;
  /** Nothing picked: the button shows its name instead of pips. */
  empty: boolean;
  children: ReactNode;
  onOpen: (anchor: WheelAnchor, button: HTMLElement) => void;
  className?: string;
}) {
  return (
    <button
      type="button"
      aria-haspopup="dialog"
      aria-label={label}
      onClick={(e) => {
        const box = e.currentTarget.getBoundingClientRect();
        onOpen({ x: box.left + box.width / 2, y: box.top + box.height / 2, top: box.top, bottom: box.bottom }, e.currentTarget);
      }}
      className={cn(
        // The one outline button look, 44 px tall (owner, 2026-12-10).
        buttonVariants({ variant: "outline" }),
        "h-11 min-w-0 gap-1 overflow-hidden px-2",
        className,
      )}
    >
      {empty ? <span className="text-sm">{label}</span> : children}
    </button>
  );
}
