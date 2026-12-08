"use client";

import { useEffect, useRef, type ReactNode } from "react";
import { AnimatePresence, motion, useReducedMotion, type PanInfo } from "motion/react";
import { cn } from "cn";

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

/** Where a wheel's button sits on the screen: its middle, and its bottom edge for a popover to hang from. */
export interface WheelAnchor {
  x: number;
  y: number;
  bottom: number;
}

/**
 * A radial filter menu: each wedge toggles one filter (full colour on, faded off, a pop as it turns on), and `hub`
 * sits in the middle (a toggle or a label). On phones the page dims and the wheel grows out of its button to the middle
 * of the screen; a tap on the dim, Escape or a swipe up or down shrinks it back. As a `popover` (from sm up) it hangs
 * under its button instead, with no dim; a click outside, Escape or scrolling the page closes it. The first wedge takes
 * the focus as it opens.
 */
export function FilterWheel({
  label,
  open,
  onClose,
  anchor,
  popover,
  segments,
  hub,
}: {
  label: string;
  open: boolean;
  onClose: () => void;
  /** The button it opens from, for where it grows out of and shrinks back into. */
  anchor: WheelAnchor | null;
  popover: boolean;
  segments: readonly WheelSegment[];
  hub?: ReactNode;
}) {
  const reduce = useReducedMotion();
  const dragged = useRef(false);
  const wheel = useRef<HTMLDivElement>(null);

  // The page passes a new onClose each render; the listeners read the latest one, so they're set up once per opening
  // (and the focus moves to the first wedge once, not on every toggle).
  const close = useRef(onClose);
  useEffect(() => {
    close.current = onClose;
  }, [onClose]);
  useEffect(() => {
    if (!open) return;
    wheel.current?.querySelector("button")?.focus({ preventScroll: true });
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close.current();
    };
    const onScroll = () => close.current();
    window.addEventListener("keydown", onKey);
    // A popover hangs from a button in the pinned bar; once the page moves, it would hang from nothing.
    if (popover) window.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("scroll", onScroll);
    };
  }, [open, popover]);

  const px = popover ? POPOVER_WHEEL_PX : WHEEL_PX;
  const size = popover ? `${px}px` : `min(${px}px, calc(100vw - ${2 * WHEEL_SIDE_GAP_PX}px))`;
  const r = WHEEL_PX / 2;
  const rWedge = r - RIM_PX;
  const rHub = r * HUB_SHARE;
  const step = 360 / segments.length;
  const viewport = typeof window !== "undefined" ? { width: window.innerWidth, height: window.innerHeight } : null;
  // A popover's place: centred under its button, kept on the screen.
  const popoverAt =
    popover && anchor && viewport
      ? {
          left: Math.min(Math.max(anchor.x - px / 2, WHEEL_SIDE_GAP_PX), viewport.width - px - WHEEL_SIDE_GAP_PX),
          top: anchor.bottom + POPOVER_GAP_PX,
        }
      : null;
  // Grows out of the button and shrinks back into it: from the button's middle to where the wheel sits.
  const from =
    anchor && viewport
      ? popoverAt
        ? { x: anchor.x - (popoverAt.left + px / 2), y: anchor.y - (popoverAt.top + px / 2), scale: CLOSED_SCALE, opacity: 0 }
        : { x: anchor.x - viewport.width / 2, y: anchor.y - viewport.height / 2, scale: CLOSED_SCALE, opacity: 0 }
      : { scale: CLOSED_SCALE, opacity: 0 };

  function onDragEnd(_: unknown, info: PanInfo) {
    if (Math.abs(info.offset.y) > DISMISS_OFFSET_PX || Math.abs(info.velocity.y) > DISMISS_VELOCITY_PX_S) onClose();
  }

  // A tap toggles; the end of a swipe that started on a wedge doesn't.
  const toggle = (segment: WheelSegment) => () => {
    if (!dragged.current) segment.onToggle();
  };

  return (
    <AnimatePresence>
      {open && (
        <div className={cn("fixed inset-0 z-50", !popoverAt && "flex items-center justify-center")}>
          <motion.div
            aria-hidden
            className={cn("absolute inset-0", !popoverAt && "bg-(--wood-bar)/55")}
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onClick={onClose}
          />
          <motion.div
            ref={wheel}
            role="dialog"
            aria-label={label}
            className={cn("rounded-full shadow-lift", popoverAt ? "absolute" : "relative")}
            style={{ width: size, height: size, touchAction: popoverAt ? undefined : "none", ...popoverAt }}
            initial={reduce ? { opacity: 0 } : from}
            animate={{ x: 0, y: 0, scale: 1, opacity: 1 }}
            exit={reduce ? { opacity: 0 } : from}
            transition={WHEEL_SPRING}
            drag={popoverAt ? false : "y"}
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
                  className="absolute flex items-center justify-center rounded-full transition-opacity duration-200 focus-visible:outline-2 focus-visible:outline-primary"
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
    </AnimatePresence>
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

/** The half-width button in the phone overlay that opens a wheel, showing what it filters on now. */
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
        onOpen({ x: box.left + box.width / 2, y: box.top + box.height / 2, bottom: box.bottom }, e.currentTarget);
      }}
      className={cn(
        "flex h-11 min-w-0 items-center justify-center gap-1 overflow-hidden rounded-md border border-primary px-2 text-primary transition-colors hover:bg-primary/10 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary",
        className,
      )}
    >
      {empty ? <span className="text-sm font-semibold">{label}</span> : children}
    </button>
  );
}
