"use client";

import { useState, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import { cn } from "cn";
import { FOCUS_RING } from "@/lib/constants";
import { percent } from "../format";

/**
 * The console's charts. Each shows one series in brass on a dark board, so none needs a legend: the title says what is
 * drawn. The value under the pointer (or the arrow keys) is read out over the plot, and each chart has its figures as a
 * table for anyone who can't see it.
 */

const PERCENT = 100;
/** Labels along the foot of a time chart: more run into each other on a phone. */
const FOOT_LABELS = 4;

/** The next round number an axis can stop at: 1, 2 or 5 times a power of ten. */
function roundUp(value: number): number {
  if (value <= 1) return 1;
  const power = 10 ** Math.floor(Math.log10(value));
  return ([1, 2, 5, 10].find((step) => step * power >= value) ?? 10) * power;
}

/** The index under a pointer, and the arrow keys' way along the same points. */
function usePoint(count: number) {
  const [at, setAt] = useState<number | null>(null);
  return {
    at: at !== null && at < count ? at : null,
    handlers: {
      onPointerMove: (e: PointerEvent<HTMLElement>) => {
        const box = e.currentTarget.getBoundingClientRect();
        setAt(Math.max(0, Math.min(count - 1, Math.floor(((e.clientX - box.left) / box.width) * count))));
      },
      onPointerLeave: () => setAt(null),
      onBlur: () => setAt(null),
      onKeyDown: (e: KeyboardEvent<HTMLElement>) => {
        const from = at ?? count - 1;
        const to = { ArrowLeft: from - 1, ArrowRight: from + 1, Home: 0, End: count - 1 }[e.key];
        if (to === undefined) return;
        e.preventDefault();
        setAt(Math.max(0, Math.min(count - 1, to)));
      },
    },
  };
}

function Readout({ at, count, children }: { at: number; count: number; children: ReactNode }) {
  const share = (at + 0.5) / count;
  return (
    <div
      role="status"
      className="paper pointer-events-none absolute top-0 z-10 rounded-md border border-seam bg-popover px-2.5 py-1 text-sm whitespace-nowrap shadow-lift"
      style={{ left: `${share * PERCENT}%`, transform: `translateX(-${share * PERCENT}%)` }}
    >
      {children}
    </div>
  );
}

/** A chart's figures as a table, for screen readers. */
function Figures({ caption, rows }: { caption: string; rows: readonly (readonly [string, string])[] }) {
  return (
    <table className="sr-only">
      <caption>{caption}</caption>
      <tbody>
        {rows.map(([label, value]) => (
          <tr key={label}>
            <th scope="row">{label}</th>
            <td>{value}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** Counts per day or week as columns. The last one is still filling, so it is drawn faint. */
export function Columns({
  label,
  points,
  unfinishedLast = true,
}: {
  label: string;
  points: readonly { label: string; value: number }[];
  unfinishedLast?: boolean;
}) {
  const { at, handlers } = usePoint(points.length);
  const top = roundUp(Math.max(...points.map((p) => p.value), 1));
  const every = Math.ceil(points.length / FOOT_LABELS);
  const shown = at === null ? null : points[at]!;

  return (
    <figure className="min-w-0">
      <div className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-3">
        <div
          tabIndex={0}
          role="group"
          aria-label={`${label}: read a column with the arrow keys`}
          {...handlers}
          className={cn(FOCUS_RING, "relative h-44 touch-pan-y lg:h-72")}
        >
          <div aria-hidden className="absolute inset-0 flex flex-col justify-between">
            {[0, 1, 2].map((line) => (
              <span key={line} className={cn("border-t", line === 2 ? "border-foreground/35" : "border-seam")} />
            ))}
          </div>
          <div aria-hidden className="absolute inset-0 flex items-end">
            {points.map((p, i) => (
              <span key={p.label} className="flex h-full min-w-0 flex-1 items-end justify-center px-px">
                <span
                  className={cn(
                    "w-full max-w-6 rounded-t-sm bg-primary transition-[height,opacity] duration-500 ease-table",
                    unfinishedLast && i === points.length - 1 && "opacity-45",
                    at !== null && at !== i && "opacity-45",
                  )}
                  style={{ height: `${(p.value / top) * PERCENT}%` }}
                />
              </span>
            ))}
          </div>
          {shown && at !== null && (
            <Readout at={at} count={points.length}>
              <span className="font-mono">{shown.value.toLocaleString()}</span> <span className="text-muted-foreground">{shown.label}</span>
            </Readout>
          )}
        </div>
        <div aria-hidden className="-my-2.5 flex flex-col justify-between text-right text-sm text-muted-foreground">
          <span>{top.toLocaleString()}</span>
          <span>{(top / 2).toLocaleString()}</span>
          <span>0</span>
        </div>
        <div aria-hidden className="relative mt-1 h-5 text-sm text-muted-foreground">
          {points.map(
            (p, i) =>
              i % every === 0 && (
                <span key={p.label} className="absolute whitespace-nowrap" style={{ left: `${(i / points.length) * PERCENT}%` }}>
                  {p.label}
                </span>
              ),
          )}
        </div>
      </div>
      <Figures caption={label} rows={points.map((p) => [p.label, p.value.toLocaleString()])} />
    </figure>
  );
}

/** One quantity across named things, longest bar the largest, each with its count at the end and a note under its name. */
export function Bars({ label, rows }: { label: string; rows: readonly { label: string; value: number; note?: string }[] }) {
  const top = Math.max(...rows.map((r) => r.value), 1);
  return (
    <ul aria-label={label} className="flex flex-col gap-2.5">
      {rows.map((row) => (
        <li key={row.label} className="grid grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-3 text-sm">
          <span className="min-w-0">
            {row.label}
            {row.note && <span className="text-muted-foreground"> {row.note}</span>}
          </span>
          <span className="font-mono">{row.value.toLocaleString()}</span>
          <span aria-hidden className="col-span-2 mt-1 h-2 rounded-r-sm bg-foreground/8">
            <span
              className="block h-full rounded-r-sm bg-primary transition-[width] duration-500 ease-table"
              style={{ width: `${(row.value / top) * PERCENT}%` }}
            />
          </span>
        </li>
      ))}
    </ul>
  );
}

/** One day of a rate: how many were taken of how many decided. */
export interface RatePoint {
  label: string;
  taken: number;
  decided: number;
}

/** The plot's box in viewBox units; it stretches to its column, so only the ratio of the lines' slopes rests on it. */
const RATE_W = 600;
const RATE_H = 160;
/** A line at the spec's 2 px, and a day alone as a dot wide enough to find. */
const LINE_PX = 2;
const DOT_PX = 7;

/** A share per day on a fixed 0 to 100% axis. A day with nothing decided leaves a gap rather than a false zero. */
export function RateLine({ label, points }: { label: string; points: readonly RatePoint[] }) {
  const { at, handlers } = usePoint(points.length);
  const rates = points.map((p) => (p.decided > 0 ? p.taken / p.decided : null));
  const x = (i: number) => ((i + 0.5) / points.length) * RATE_W;
  const y = (rate: number) => RATE_H * (1 - rate);

  // Runs of days that have a rate, each its own line, so an empty day breaks it. A day alone is a dot.
  const runs: number[][] = [];
  rates.forEach((rate, i) => {
    if (rate === null) return;
    const last = runs.at(-1);
    if (last && last.at(-1) === i - 1) last.push(i);
    else runs.push([i]);
  });
  const shown = at === null ? null : points[at]!;
  const every = Math.ceil(points.length / FOOT_LABELS);

  return (
    <figure className="min-w-0">
      <div className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-3">
        <div
          tabIndex={0}
          role="group"
          aria-label={`${label}: read a day with the arrow keys`}
          {...handlers}
          className={cn(FOCUS_RING, "relative h-44 touch-pan-y")}
        >
          <svg
            aria-hidden
            viewBox={`0 0 ${RATE_W} ${RATE_H}`}
            preserveAspectRatio="none"
            className="absolute inset-0 size-full overflow-visible"
          >
            {[0, 0.5, 1].map((g) => (
              <line
                key={g}
                x1={0}
                x2={RATE_W}
                y1={y(g)}
                y2={y(g)}
                stroke="var(--foreground)"
                strokeOpacity={g === 0 ? 0.35 : 0.1}
                vectorEffect="non-scaling-stroke"
              />
            ))}
            {runs.map((run) => (
              <polyline
                key={run[0]}
                points={(run.length === 1 ? [run[0]!, run[0]!] : run).map((i) => `${x(i)},${y(rates[i]!)}`).join(" ")}
                fill="none"
                stroke="var(--primary)"
                strokeWidth={run.length === 1 ? DOT_PX : LINE_PX}
                strokeLinejoin="round"
                strokeLinecap="round"
                vectorEffect="non-scaling-stroke"
              />
            ))}
            {at !== null && (
              <line
                x1={x(at)}
                x2={x(at)}
                y1={0}
                y2={RATE_H}
                stroke="var(--foreground)"
                strokeOpacity={0.5}
                vectorEffect="non-scaling-stroke"
              />
            )}
          </svg>
          {shown && at !== null && (
            <Readout at={at} count={points.length}>
              <span className="font-mono">{shown.decided > 0 ? percent(shown.taken / shown.decided) : "None"}</span>{" "}
              <span className="text-muted-foreground">
                {shown.label}, {shown.taken.toLocaleString()} of {shown.decided.toLocaleString()}
              </span>
            </Readout>
          )}
        </div>
        <div aria-hidden className="-my-2.5 flex flex-col justify-between text-right text-sm text-muted-foreground">
          <span>100%</span>
          <span>50%</span>
          <span>0%</span>
        </div>
        <div aria-hidden className="relative mt-1 h-5 text-sm text-muted-foreground">
          {points.map(
            (p, i) =>
              i % every === 0 && (
                <span key={p.label} className="absolute whitespace-nowrap" style={{ left: `${(i / points.length) * PERCENT}%` }}>
                  {p.label}
                </span>
              ),
          )}
        </div>
      </div>
      <Figures caption={label} rows={points.map((p) => [p.label, `${p.taken} of ${p.decided}`])} />
    </figure>
  );
}
