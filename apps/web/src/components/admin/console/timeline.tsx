"use client";

import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import { Circle, Diamond, Square } from "lucide-react";
import { cn } from "cn";
import { Skeleton } from "@/components/ui/skeleton";
import { FOCUS_RING } from "@/lib/constants";
import { MS_PER_DAY, formatDuration, inUnits, plural, when } from "../format";
import { nextInWords } from "../jobs";
import type { Lane, LaneRun } from "../pipeline";

/** How much of the track lies ahead of now, for what is due. */
const AHEAD_SHARE = 0.16;
const PERCENT = 100;
const MS_PER_HOUR = 3_600_000;
/** Hours between the marks of a one-day track, and days between those of a month's. */
const HOURS_APART = 4;
const DAYS_APART: Record<number, number> = { 7: 1, 30: 5 };
/** Lanes drawn while the runs load. */
const LOADING_LANES = 7;

const HOUR = new Intl.DateTimeFormat(undefined, { hour: "numeric" });
const WEEKDAY = new Intl.DateTimeFormat(undefined, { weekday: "short" });
const DATE = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" });

/** Midnights (or round hours) within the window, each with its label. */
function ticks(from: number, now: number, days: number): { at: number; label: string }[] {
  const out: { at: number; label: string }[] = [];
  const at = new Date(now);
  if (days === 1) {
    at.setMinutes(0, 0, 0);
    at.setHours(at.getHours() - (at.getHours() % HOURS_APART));
    for (; at.getTime() > from; at.setHours(at.getHours() - HOURS_APART)) out.push({ at: at.getTime(), label: HOUR.format(at) });
    return out;
  }
  at.setHours(0, 0, 0, 0);
  const apart = DAYS_APART[days] ?? 1;
  for (; at.getTime() > from; at.setDate(at.getDate() - apart)) {
    out.push({ at: at.getTime(), label: apart === 1 ? WEEKDAY.format(at) : DATE.format(at) });
  }
  return out;
}

const RUN_LOOK: Record<LaneRun["state"], string> = {
  ran: "h-4 rounded-xs bg-primary",
  live: "h-4 animate-pulse rounded-xs bg-foreground",
  nothing: "h-1.5 rounded-xs bg-foreground/35",
  failed: "z-10 size-2.5 rotate-45 bg-destructive ring-2 ring-(--wood-bar)",
};
const RUN_WORD: Record<LaneRun["state"], string> = { ran: "Ran", live: "Running since", nothing: "Nothing new", failed: "Failed" };

/**
 * What the worker did and what it does next, a lane per duty: each run stands where it happened and as wide as it took,
 * the pale line is now, and the rings ahead of it are what is due. A duty that missed its slot trails a dotted line from
 * the moment it was due. The history table is where a run is read; a run here links to it for the pointer only, so the
 * keyboard isn't walked through hundreds of marks.
 */
export function Timeline({
  lanes,
  days,
  now,
  action,
}: {
  lanes: Lane[] | null;
  days: number;
  now: number;
  action?: (lane: Lane) => ReactNode;
}) {
  if (!lanes) {
    return (
      <div role="status" aria-label="Loading the worker's runs" className="flex flex-col gap-3 py-2">
        {Array.from({ length: LOADING_LANES }, (_, i) => (
          <Skeleton key={i} className="h-6 w-full" />
        ))}
      </div>
    );
  }
  const span = days * MS_PER_DAY;
  const from = now - span;
  const whole = span / (1 - AHEAD_SHARE);
  const x = (at: number) => `${Math.max(0, Math.min(PERCENT, ((at - from) / whole) * PERCENT))}%`;
  const marks = ticks(from, now, days);

  return (
    <div
      className={cn(
        "min-w-0 items-center sm:grid",
        action ? "sm:grid-cols-[auto_minmax(0,1fr)_auto_auto]" : "sm:grid-cols-[auto_minmax(0,1fr)_auto]",
      )}
    >
      {/* The scale: over the track only, so the lanes' names and words have none. */}
      <div aria-hidden className="col-start-2 hidden h-6 text-xs text-muted-foreground sm:relative sm:block">
        {marks.map((mark) => (
          <span key={mark.at} className="absolute top-0 pl-1.5 whitespace-nowrap" style={{ left: x(mark.at) }}>
            {mark.label}
          </span>
        ))}
        <span className="absolute top-0 bg-(--wood-bar) pr-1 pl-1.5 font-semibold text-foreground" style={{ left: x(now) }}>
          Now
        </span>
      </div>
      <div aria-hidden className={cn("max-sm:hidden", action && "col-span-2")} />
      {lanes.map((lane) => (
        // On a phone a lane is its name, its words and its action on one line, over its track. Past it, a row of the grid.
        <div
          key={lane.duty}
          className="border-seam max-sm:flex max-sm:flex-wrap max-sm:items-center max-sm:border-t max-sm:pt-1 max-sm:pb-2 sm:contents"
        >
          <div className="flex min-h-11 items-center border-seam pr-4 text-sm font-semibold max-sm:grow sm:h-10 sm:min-h-0 sm:border-t">
            {lane.label}
          </div>
          <div className="relative h-10 border-seam max-sm:order-1 max-sm:h-8 max-sm:basis-full sm:border-t">
            <span className="sr-only">{laneInWords(lane, days)}</span>
            <div aria-hidden className="absolute inset-0">
              <span className="absolute inset-y-0 right-0 bg-primary/7" style={{ left: x(now) }} />
              {marks.map((mark) => (
                <span key={mark.at} className="absolute inset-y-0 border-l border-seam" style={{ left: x(mark.at) }} />
              ))}
              {lane.knownFrom !== null && (
                <span
                  className="absolute inset-y-1 left-0 flex items-center overflow-hidden bg-foreground/8 pl-2 text-xs text-muted-foreground"
                  style={{ width: x(lane.knownFrom) }}
                >
                  Older runs not drawn
                </span>
              )}
              {lane.late && (
                <>
                  <span
                    className="absolute top-1/2 border-t-2 border-dotted border-warning"
                    style={{ left: x(Date.parse(lane.late)), right: `calc(100% - ${x(now)})` }}
                  />
                  <span
                    className="absolute top-1/2 size-2.5 -translate-1/2 rounded-full border-2 border-warning bg-(--wood-bar)"
                    style={{ left: x(Date.parse(lane.late)) }}
                  />
                </>
              )}
              {lane.runs.map((run) => (
                <RunMark
                  key={run.key}
                  run={run}
                  left={x(Math.max(from, run.start))}
                  width={(((run.end ?? now) - Math.max(from, run.start)) / whole) * PERCENT}
                  now={now}
                />
              ))}
              {lane.next?.kind === "at" && Date.parse(lane.next.at) < from + whole && (
                <span
                  className="absolute top-1/2 size-2.5 -translate-1/2 rounded-full border-2 border-primary bg-(--wood-bar)"
                  style={{ left: x(Date.parse(lane.next.at)) }}
                />
              )}
              <span className="absolute inset-y-0 border-l-2 border-foreground/80" style={{ left: x(now) }} />
            </div>
          </div>
          <div
            className={cn(
              "flex h-10 items-center justify-end border-seam pl-4 text-right text-sm sm:border-t",
              lane.late ? "font-semibold text-warning" : "text-muted-foreground",
            )}
          >
            {laneNext(lane, now)}
          </div>
          {action && (
            <div className="flex h-10 items-center justify-end border-seam pl-2 empty:hidden sm:min-w-24 sm:border-t sm:empty:flex">
              {action(lane)}
            </div>
          )}
        </div>
      ))}
    </div>
  );
}

function RunMark({ run, left, width, now }: { run: LaneRun; left: string; width: number; now: number }) {
  const took = run.end === null ? inUnits(now - run.start) : formatDuration(run.end - run.start);
  const title = `${RUN_WORD[run.state]} ${when(new Date(run.start).toISOString())}, ${took}`;
  const diamond = run.state === "failed";
  const className = cn(
    "absolute top-1/2 -translate-y-1/2 transition-opacity",
    diamond && "-translate-x-1/2",
    RUN_LOOK[run.state],
    run.to && "hover:opacity-70 after:absolute after:-inset-2",
  );
  const style = { left, ...(diamond ? {} : { width: `max(0.25rem, ${width}%)` }) };
  if (!run.to) return <span title={title} className={className} style={style} />;
  return <Link to={run.to} tabIndex={-1} title={title} className={cn(FOCUS_RING, className)} style={style} />;
}

function laneNext(lane: Lane, now: number): string {
  if (lane.off) return "Switched off";
  if (lane.running) return "Running";
  if (lane.asked) return "Asked for";
  return lane.next ? nextInWords(lane.next, now) : "Not scheduled";
}

function laneInWords(lane: Lane, days: number): string {
  const failed = lane.runs.filter((run) => run.state === "failed").length;
  return `${plural(lane.runs.length, "run")} in the last ${days === 1 ? `${MS_PER_DAY / MS_PER_HOUR} hours` : `${days} days`}${failed > 0 ? `, ${failed} failed` : ""}${lane.knownFrom === null ? "" : ", older ones not counted"}.`;
}

/** What the timeline's marks mean. */
export function TimelineKey() {
  return (
    <ul aria-label="What the marks mean" className="flex flex-wrap gap-x-4 gap-y-1 text-sm text-muted-foreground">
      <li className="flex items-center gap-1.5">
        <Square aria-hidden className="size-3 fill-primary text-primary" />
        Ran
      </li>
      <li className="flex items-center gap-1.5">
        <span aria-hidden className="h-1.5 w-3 rounded-xs bg-foreground/35" />
        Nothing new
      </li>
      <li className="flex items-center gap-1.5">
        <Diamond aria-hidden className="size-3 fill-destructive text-destructive" />
        Failed
      </li>
      <li className="flex items-center gap-1.5">
        <Circle aria-hidden className="size-3 text-primary" />
        Due
      </li>
    </ul>
  );
}
