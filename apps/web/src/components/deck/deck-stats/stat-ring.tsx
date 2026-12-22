"use client";

import { useEffect, useEffectEvent, useRef, useState, type ReactNode } from "react";
import Image from "next/image";
import { AnimatePresence, motion, useAnimationControls, useInView, useReducedMotion } from "motion/react";
import { Check, ChevronDown, ChevronUp, TriangleAlert } from "lucide-react";
import { ringRange, ringWorsens, statRing, towardTarget, type RingZone, type StatLine } from "@mtg/core/journey";
import { cn } from "cn";
import { MANA_SYMBOL_URL } from "@/components/deck/color-identity";
import { EASE_SINE, ICON_STROKE_BOLD, ICON_STROKE_HEAVY, MS_PER_S, RING_CHECK_GROW } from "@/lib/constants";
import { Tip } from "@/components/ui/tip";
import { buzz } from "@/lib/haptics";
import { Mark } from "./level";
import { ringTip } from "./stat-chip-copy";

/**
 * Deck stats as rings (owner, 2026-11-23), drawn the way an activity ring reads: the first lap closes at the bottom of a
 * line's range and its count gives way to a check, then OK; a darker green second lap fills across the range; past the
 * top the ring turns amber, shakes and shows a warning in its centre, which fades to the count on hover, focus or tap
 * (owner, 2026-11-24; amber rather than red since 2026-12-21: over the average is a difference, not a fault). Short
 * lines are amber too, far short ones red. Every colour comes with
 * a word or an icon: the count, a check, OK or the warning. What to do about a line is in its tip, opened by a hover or
 * a tap, so the rings sit close and read at a glance (owner, 2026-11-23).
 *
 * A group fills the way the owner's Godot tween does (2026-11-23): one ring at a time, each on a sine curve, popping
 * from a little larger back to its size as it fills, the next starting as it ends. On phones that can, a shake buzzes and a
 * close ticks (`buzz`, never under reduced motion).
 */

/** Ring diameters in px: the main stats, the card types, the colour sources. */
const RING_PX = { lg: 72, sm: 56, mana: 60 } as const;
/** Ring stroke widths in px, at the same sizes. */
const STROKE_PX = { lg: 7, sm: 6, mana: 6 } as const;
/** How long a ring takes to fill when its turn comes, or to move to a new count; the next ring starts as it ends. */
const FILL_S = 0.4;
/** A ring pops to this scale as its turn comes, and settles back to its size as it fills. */
const POP_FROM_SCALE = 1.1;
/** A card on screen moves the rings after this pause, so the eye can catch which ones move. */
const PREVIEW_DELAY_MS = 300;
/** A ring that closes shows its check this long before it settles on OK. */
const CHECK_HOLD_MS = 700;
/** The shake when a ring steps toward a bad end: offsets in px, over this long. */
const SHAKE_X_PX = [0, -4, 4, -3, 3, -1, 0];
const SHAKE_S = 0.45;
/** What the centre shrinks to as one content gives way to the next (count, check, OK). */
const CENTRE_SWAP_SCALE = 0.85;
const CENTRE_SWAP_S = 0.35;
/** A ring that opens over its range shakes once it is this far through filling. */
const OVER_SHAKE_AT = 0.5;
/** The mana symbol under a colour ring, in px. */
const SYMBOL_PX = 16;

/** How far round a ring is drawn, in laps: the first lap and the second, darker one (0 to 2). */
const reach = ({ lap, extra }: { lap: number; extra: number }) => lap + extra;

/**
 * The pieces of the circle between two reaches, each as where it starts and how long it is, in laps (0 to 1) from
 * twelve o'clock. A span across the end of the first lap is two pieces: the end of the first, the start of the second.
 */
function spanPieces(from: number, to: number): { start: number; length: number }[] {
  const [a, b] = from < to ? [from, to] : [to, from];
  if (b <= 1 || a >= 1) {
    const lap = a >= 1 ? 1 : 0;
    return [{ start: a - lap, length: b - a }];
  }
  return [
    { start: a, length: 1 - a },
    { start: 0, length: b - 1 },
  ];
}

export type RingSize = keyof typeof RING_PX;

const LAP_STROKE: Record<RingZone, string> = {
  severe: "stroke-destructive",
  low: "stroke-warning",
  ok: "stroke-success",
  over: "stroke-success",
};
const COUNT_TEXT: Record<RingZone, string> = {
  severe: "text-destructive",
  low: "text-warning",
  ok: "text-success",
  over: "text-warning",
};
/** A previewed move: inside its range, toward it, past its top, or away from it. */
type PreviewTone = "inside" | "better" | "over" | "worse";
/** The blink animations set their own colour, so the other two pulse. */
const PREVIEW_STROKE: Record<PreviewTone, string> = {
  inside: "animate-pulse stroke-foreground",
  better: "animate-blink-good stroke-success",
  over: "animate-pulse stroke-warning",
  worse: "animate-blink-bad stroke-destructive",
};
const PREVIEW_TEXT: Record<PreviewTone, string> = {
  inside: "text-foreground",
  better: "text-success",
  over: "text-warning",
  worse: "text-destructive",
};
/** The second lap: a darker green inside the range, amber once over it. */
const EXTRA_STROKE: Record<RingZone, string> = {
  severe: "stroke-transparent",
  low: "stroke-transparent",
  ok: "stroke-success-deep",
  over: "stroke-warning",
};

/**
 * "4 short", "3 over": whole cards against the target as shown. An off line is never "0 short": a colour line shows its
 * sources rounded down but is judged on the exact count, so it can be just under a target it seems to meet.
 */
export const offWords = (value: number, target: number, over: boolean) => {
  const delta = value - Math.round(target);
  return over ? `${Math.max(1, delta)} over` : `${Math.max(1, -delta)} short`;
};

/** The sentence a screen reader hears for a ring. */
function spokenRing(line: StatLine, zone: RingZone, minimum: boolean, preview: { value: number; effect: string } | null): string {
  const target = Math.round(line.target);
  const where =
    line.state === "ignored"
      ? "ignored"
      : zone === "ok"
        ? "on target"
        : `${offWords(line.value, line.target, zone === "over")} ${minimum ? `of ${target} needed` : `against a target of ${target}`}`;
  const withCard = preview ? `; ${preview.value} with this card, ${preview.effect}` : "";
  return `${line.label}: ${line.value}, ${where}${withCard}`;
}

type Shown = Pick<StatLine, "value" | "target" | "ok">;
const sameShown = (a: Shown, b: Shown) => a.value === b.value && a.target === b.target && a.ok === b.ok;

/** Holds a ring's count back for `delayMs` after it changes, so a preview lands a beat after the card does. */
function useDelayedShown(next: Shown, delayMs: number): Shown {
  const [shown, setShown] = useState<Shown>(next);
  const { value, target, ok } = next;
  useEffect(() => {
    if (sameShown(shown, { value, target, ok })) return;
    const timer = setTimeout(() => setShown({ value, target, ok }), delayMs);
    return () => clearTimeout(timer);
  }, [value, target, ok, shown, delayMs]);
  return shown;
}

/**
 * One line as a ring, with its label (or mana symbol) under it and, when it's off, how far off and what to do about it.
 * `after` is the line as it would stand with the card on screen answered: the ring moves to it after a short pause,
 * shakes when that is a step toward a bad end, and a chevron says which way the count would go. A ring in range can be
 * tapped to show its count in place of OK.
 */
export function StatRing({
  line,
  after,
  size,
  index = 0,
  action,
  tipExtra,
  dimmed = false,
  flash = false,
}: {
  line: StatLine;
  after?: StatLine | undefined;
  size: RingSize;
  /** Its place in its group: the rings fill in turn. */
  index?: number;
  /** Beside the label: Fix, Count it. */
  action?: ReactNode;
  /** A second paragraph in the tip: the Lands ring's land-drop odds. */
  tipExtra?: string | undefined;
  /** A card is on screen and leaves this stat alone: the ring fades back so the ones it moves stand out. */
  dimmed?: boolean;
  /** Picked from the summary's chips: the ring glows once to say where it is. */
  flash?: boolean;
}) {
  const reduceMotion = useReducedMotion() ?? false;
  const box = useRef<HTMLLIElement>(null);
  const inView = useInView(box, { once: true });
  const minimum = line.group === "colours";
  const ignored = line.state === "ignored";
  // Its turn in the group's first fill; once filled, a ring moves at once.
  const turnS = index * FILL_S;
  const [opened, setOpened] = useState(false);
  useEffect(() => {
    if (!inView || opened) return;
    const timer = setTimeout(() => setOpened(true), (turnS + FILL_S) * MS_PER_S);
    return () => clearTimeout(timer);
  }, [inView, opened, turnS]);
  const delayS = reduceMotion || opened ? 0 : turnS;

  // The pop as its turn comes: from a little larger back to its size, while it fills.
  const pop = useAnimationControls();
  useEffect(() => {
    if (!inView || reduceMotion) return;
    void pop.start({ scale: [POP_FROM_SCALE, 1], transition: { duration: FILL_S, delay: turnS, ease: EASE_SINE } });
  }, [inView, reduceMotion, pop, turnS]);

  const previewing = after !== undefined && !sameShown(after, line);
  const shown = useDelayedShown(previewing ? after : line, reduceMotion ? 0 : PREVIEW_DELAY_MS);
  const ring = statRing(shown.value, shown.target, shown.ok, minimum);
  const zone = ignored ? "low" : ring.zone;
  /** The line's own zone, without the card on screen. */
  const ownZone = statRing(line.value, line.target, line.ok, minimum).zone;

  // A shake for each step toward a bad end: a preview that would make things worse than the line is, or the line itself
  // getting worse (a card answered). A preview ending, the ring going back to the line's own zone, never shakes. A ring
  // that opens over its range shakes once it has filled.
  const shake = useAnimationControls();
  const lastShown = useRef<RingZone | null>(null);
  const lastOwn = useRef<RingZone | null>(null);
  const shakeBuzz = useRef<number | null>(null);
  useEffect(() => {
    if (!inView) return;
    const opening = lastShown.current === null;
    // The shown ring lags the line by PREVIEW_DELAY_MS, so the own zone it moved from is kept until it moves: it is
    // reset only where both agree (a preview answered), never while the shown ring is still catching up.
    if (!opening && lastShown.current === ring.zone) {
      if (ring.zone === ownZone) lastOwn.current = ownZone;
      return;
    }
    const fromShown = lastShown.current ?? (ring.zone === "over" ? "ok" : ring.zone);
    const fromOwn = lastOwn.current ?? ownZone;
    lastShown.current = ring.zone;
    lastOwn.current = ownZone;
    if (reduceMotion || ignored || !ringWorsens(fromShown, ring.zone)) return;
    const previewWorse = ring.zone !== ownZone && ringWorsens(ownZone, ring.zone);
    const lineWorse = ring.zone === ownZone && (opening || ringWorsens(fromOwn, ownZone));
    if (!previewWorse && !lineWorse) return;
    const delayS = opening ? turnS + FILL_S * OVER_SHAKE_AT : 0;
    void shake.start({ x: SHAKE_X_PX, transition: { duration: SHAKE_S, delay: delayS } });
    // The buzz goes with the shake, when it starts. Not cleared on a re-run: the shake it goes with isn't either.
    if (delayS === 0) buzz("shake");
    else shakeBuzz.current = window.setTimeout(() => buzz("shake"), delayS * MS_PER_S);
  }, [inView, ring.zone, ownZone, reduceMotion, ignored, shake, turnS]);
  useEffect(
    () => () => {
      if (shakeBuzz.current !== null) window.clearTimeout(shakeBuzz.current);
    },
    [],
  );

  // In range: a check grows in, then OK takes its place. Tapped: the count.
  /** Where a closing ring's centre is: still the count while the lap closes, the check, then OK. */
  const [closing, setClosing] = useState<"count" | "check" | "ok">("count");
  const okNow = zone === "ok" && !ignored && inView;
  // Out of range again: the next closing starts from the count. Adjusted while rendering, not in an effect.
  if (!okNow && closing !== "count") setClosing("count");
  // Read when the ring comes in range, not a dependency: the fill delay drops to 0 as the ring opens, often at the very
  // moment the check is due, and rescheduling then would show it late or tick twice.
  const closedMs = useEffectEvent(() => (delayS + FILL_S) * MS_PER_S);
  useEffect(() => {
    if (!okNow || reduceMotion) return;
    const atMs = closedMs();
    const toCheck = setTimeout(() => {
      setClosing("check");
      buzz("close");
    }, atMs);
    const toOk = setTimeout(() => setClosing("ok"), atMs + CHECK_HOLD_MS);
    return () => {
      clearTimeout(toCheck);
      clearTimeout(toOk);
    };
  }, [okNow, reduceMotion]);
  const centreState = reduceMotion ? "ok" : closing;

  const px = RING_PX[size];
  const stroke = STROKE_PX[size];
  const r = (px - stroke) / 2;
  const fill = (to: number) => ({
    // A round cap draws a dot at zero length: an empty lap is hidden instead.
    animate: { pathLength: inView ? to : 0, opacity: inView && to > 0 ? 1 : 0 },
    initial: { pathLength: 0, opacity: 0 },
    transition: { duration: reduceMotion ? 0 : FILL_S, ease: EASE_SINE, delay: delayS },
  });
  const arc = (className: string) => ({
    cx: px / 2,
    cy: px / 2,
    r,
    fill: "none",
    strokeWidth: stroke,
    strokeLinecap: "round" as const,
    className: cn("transition-[stroke] duration-500 motion-reduce:transition-none", className),
  });

  const moved = previewing ? after.value - line.value : 0;
  /**
   * With the card on screen, the piece of the ring between the stat now and the stat with the card answered, blinking
   * green toward the target and red away from it (owner, 2026-12-16), amber where it ends over the range and plain ink
   * where it stays inside it, as the chips read. Drawn once the ring has moved to the card's count.
   * A ring past its range is full either way, so it has no piece: its chevron says which way the count goes.
   */
  const changed =
    previewing && !ignored && sameShown(shown, after)
      ? spanPieces(reach(statRing(line.value, line.target, line.ok, minimum)), reach(ring)).filter((p) => p.length > 0)
      : [];
  const Chevron = moved > 0 ? ChevronUp : ChevronDown;
  // A colour whose requirement moves while its count holds is judged by that alone.
  const better = previewing && towardTarget(line.value, line.target, moved, minimum, after.target);
  const inside = previewing && line.ok && after.ok;
  const previewTone = inside ? "inside" : better ? "better" : zone === "over" ? "over" : "worse";
  const countClass = cn("font-mono leading-none", size === "lg" ? "text-xl" : "text-base");
  const centreKey = ignored ? "ignored" : okNow && centreState !== "count" ? centreState : `count-${shown.value}`;
  const warned = zone === "over" && !ignored;
  /** The warning gives way to the count while the pointer is on the ring, it has focus, or its tip is open. */
  const reveal = "transition-opacity duration-200 motion-reduce:transition-none";
  // A move inside the range is neither toward nor away: nothing about it needs judging.
  const effect = inside ? "still in the target range" : better ? "toward the target" : "away from the target";
  const spoken = spokenRing(line, zone, minimum, previewing ? { value: after.value, effect } : null);

  const ringBody = (
    <motion.span animate={pop} className="block">
      <motion.span animate={shake} className="relative block" style={{ width: px, height: px }}>
        <svg aria-hidden width={px} height={px} className="-rotate-90">
          <circle cx={px / 2} cy={px / 2} r={r} fill="none" strokeWidth={stroke} className="stroke-seam" />
          <motion.circle {...arc(ignored ? "stroke-muted-foreground/50" : LAP_STROKE[zone])} {...fill(ring.lap)} />
          {!ignored && ring.extra > 0 && <motion.circle {...arc(EXTRA_STROKE[zone])} {...fill(ring.extra)} />}
          {changed.map((piece) => (
            <circle
              key={piece.start}
              cx={px / 2}
              cy={px / 2}
              r={r}
              fill="none"
              strokeWidth={stroke}
              pathLength={1}
              strokeDasharray={`${piece.length} ${1 - piece.length}`}
              strokeDashoffset={-piece.start}
              className={PREVIEW_STROKE[previewTone]}
            />
          ))}
        </svg>
        <span aria-hidden className="absolute inset-0 flex items-center justify-center">
          <AnimatePresence mode="popLayout" initial={false}>
            <motion.span
              key={centreKey}
              initial={reduceMotion ? false : { opacity: 0, scale: centreKey === "check" ? RING_CHECK_GROW[0] : CENTRE_SWAP_SCALE }}
              animate={{ opacity: 1, scale: centreKey === "check" ? RING_CHECK_GROW : 1 }}
              exit={{ opacity: 0, scale: CENTRE_SWAP_SCALE }}
              transition={{ duration: reduceMotion ? 0 : CENTRE_SWAP_S, ease: "easeOut" }}
              className={cn("flex items-center justify-center", ignored ? "text-muted-foreground" : COUNT_TEXT[zone])}
            >
              {centreKey === "check" ? (
                <Check className={size === "lg" ? "size-7" : "size-5"} strokeWidth={ICON_STROKE_HEAVY} />
              ) : centreKey === "ok" ? (
                <span className={cn("font-semibold", size === "lg" ? "text-base" : "text-sm")}>OK</span>
              ) : warned ? (
                // Over its range: the warning in the centre, the count under it until the ring is hovered or opened.
                <span className="relative flex items-center justify-center">
                  <span
                    className={cn(
                      countClass,
                      reveal,
                      "opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100 group-data-[state=open]:opacity-100",
                    )}
                  >
                    {shown.value}
                  </span>
                  <TriangleAlert
                    className={cn(
                      "absolute",
                      size === "lg" ? "size-7" : "size-5",
                      reveal,
                      "group-hover:opacity-0 group-focus-visible:opacity-0 group-data-[state=open]:opacity-0",
                    )}
                    strokeWidth={ICON_STROKE_BOLD}
                  />
                </span>
              ) : (
                <span className={countClass}>{shown.value}</span>
              )}
            </motion.span>
          </AnimatePresence>
        </span>
        {moved !== 0 && (
          <span
            aria-hidden
            className={cn(
              "absolute -bottom-1 -right-1 flex size-5 items-center justify-center rounded-full bg-background shadow-sm",
              PREVIEW_TEXT[previewTone],
            )}
          >
            <Chevron className="size-4" strokeWidth={ICON_STROKE_HEAVY} />
          </span>
        )}
      </motion.span>
    </motion.span>
  );

  const label =
    size === "mana" ? (
      <Image
        src={MANA_SYMBOL_URL(line.key.replace("sources:", ""))}
        alt=""
        width={SYMBOL_PX}
        height={SYMBOL_PX}
        unoptimized
        className="size-4"
      />
    ) : (
      <span className="line-clamp-2 text-xs leading-tight">{line.label}</span>
    );
  const range = ringRange(line.target, minimum);
  const tip = ringTip({
    group: line.group,
    label: line.label,
    value: line.value,
    low: range.low,
    high: range.high,
    zone: ignored ? "low" : ownZone,
    ignored,
    preview: previewing ? { value: after.value, zone: statRing(after.value, after.target, after.ok, minimum).zone, better } : undefined,
  });

  return (
    <li
      ref={box}
      data-stat={line.key}
      className={cn(
        "flex min-w-0 flex-col items-center gap-0.5 rounded-lg py-1 text-center transition-opacity duration-200 motion-reduce:transition-none",
        RING_SLOT[size],
        // Faded back, it comes up again while the player looks at it: hovered, focused or its tip open.
        dimmed && "opacity-35 focus-within:opacity-100 hover:opacity-100 has-data-[state=open]:opacity-100",
        flash && "animate-stat-flash",
      )}
    >
      <RingTip tip={tip} extra={tipExtra} action={action} spoken={spoken}>
        {ringBody}
      </RingTip>
      <span aria-hidden className={cn("flex items-start justify-center", ignored && "text-muted-foreground")}>
        {label}
      </span>
      {/* An ignored stat is grey: the mark says why, as everywhere else in Deck stats. */}
      {ignored && <Mark state="ignored" />}
    </li>
  );
}

/** The ring as the trigger of its tip (`Tip`): opened from the keyboard, a tip with a Fix takes focus, so Tab reaches it. */
function RingTip({
  tip,
  extra,
  action,
  spoken,
  children,
}: {
  tip: string;
  extra: string | undefined;
  action: ReactNode;
  spoken: string;
  children: ReactNode;
}) {
  return (
    <Tip
      aria-label={spoken}
      contentLabel={spoken}
      interactive={Boolean(action)}
      className="group rounded-full"
      contentClassName="flex flex-col items-start gap-1"
      content={
        <>
          <p>{tip}</p>
          {extra && <p className="text-xs text-muted-foreground">{extra}</p>}
          {action && <span className="flex flex-wrap items-center gap-x-2 text-xs">{action}</span>}
        </>
      }
    >
      {children}
    </Tip>
  );
}

/**
 * Each ring's slot, just wider than its ring and its label. The rows wrap and centre, so a short last row sits in the
 * middle under the full one instead of stranded at the left.
 */
const RING_SLOT: Record<RingSize, string> = {
  lg: "w-20",
  sm: "w-16",
  mana: "w-16",
};

/**
 * Every line as rings, by group, largest first: the main lines (mana and roles) big, the card types smaller, the colour
 * sources by their mana symbol. No headings, since every ring is labelled; a seam rule parts the sizes (owner,
 * 2026-11-24). Each list keeps its group's name for screen readers. Finish shows the deck this way; the Deck stats sheet
 * places the groups among its other parts itself.
 */
export function StatRingGroups({ lines, actionFor }: { lines: readonly StatLine[]; actionFor?: (line: StatLine) => ReactNode }) {
  const groups: { title: string; size: RingSize; lines: StatLine[] }[] = [
    { title: "Mana and roles", size: "lg", lines: lines.filter((l) => l.group === "mana" || l.group === "roles") },
    { title: "Types", size: "sm", lines: lines.filter((l) => l.group === "types") },
    { title: "Colour sources", size: "mana", lines: lines.filter((l) => l.group === "colours") },
  ];
  return (
    <div className="flex flex-col gap-3 [&>*+*]:border-t [&>*+*]:border-seam [&>*+*]:pt-3">
      {groups
        .filter((g) => g.lines.length > 0)
        .map((g) => (
          <StatRings key={g.title} label={g.title} lines={g.lines} size={g.size} {...(actionFor ? { actionFor } : {})} />
        ))}
    </div>
  );
}

/** A group of rings in a grid: big for the main lines, smaller for the card types, mana symbols for the colours. */
export function StatRings({
  lines,
  size,
  afterFor,
  actionFor,
  tipExtraFor,
  label,
  spotlight = null,
  flashKey = null,
}: {
  lines: readonly StatLine[];
  size: RingSize;
  afterFor?: (line: StatLine) => StatLine | undefined;
  actionFor?: (line: StatLine) => ReactNode;
  /** A second paragraph for a ring's tip. */
  tipExtraFor?: (line: StatLine) => string | undefined;
  label: string;
  /** With a card on screen, the stats it moves: every other ring fades back. Null with no card on screen. */
  spotlight?: ReadonlySet<string> | null;
  /** The stat just picked from the summary, to glow once. */
  flashKey?: string | null;
}) {
  if (lines.length === 0) return null;
  return (
    <ul aria-label={label} className="flex flex-wrap justify-center gap-x-2 gap-y-2">
      {lines.map((line, i) => (
        <StatRing
          key={line.key}
          line={line}
          after={afterFor?.(line)}
          size={size}
          index={i}
          action={actionFor?.(line)}
          tipExtra={tipExtraFor?.(line)}
          dimmed={spotlight !== null && !spotlight.has(line.key)}
          flash={flashKey === line.key}
        />
      ))}
    </ul>
  );
}
