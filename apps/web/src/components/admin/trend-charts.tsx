"use client";

import { useId, useState, type KeyboardEvent, type PointerEvent } from "react";
import { cn } from "cn";

/**
 * The admin area's small charts, in plain SVG. Each is a single series in ink on the paper (progress-style marks are
 * ink, never a status colour), named by the text beside it rather than a legend, and each has a text equivalent: an
 * accessible name with the figures that matter and, where the chart is the only place a number shows, a table view.
 */

/** Plot box of a sparkline, in viewBox units: wide and flat, scaled to its column. */
const SPARK_W = 120;
const SPARK_H = 28;
/** Room above and below the line so the 2px stroke and the end dot aren't clipped. */
const SPARK_PAD = 3;

/** Plot box of the accept-rate line, in viewBox units. */
const RATE_W = 600;
const RATE_H = 160;
/** The rate's axis runs 0–100%: gridlines at these shares. */
const RATE_GRID = [0, 0.5, 1] as const;
const PERCENT = 100;

const DAY = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", timeZone: "UTC" });
/** A YYYY-MM-DD UTC day as "Dec 4". */
export const dayLabel = (day: string) => DAY.format(new Date(`${day}T00:00:00Z`));

/**
 * A day-by-day count as a sparkline: the line in the secondary ink, today's point in full ink. Each day is a hover
 * target with its date and count. The accessible name says the total, the peak and today.
 */
export function Sparkline({ label, days, values }: { label: string; days: string[]; values: number[] }) {
  if (values.length < 2) return null;
  const max = Math.max(...values, 1);
  const step = SPARK_W / (values.length - 1);
  const y = (v: number) => SPARK_PAD + (SPARK_H - 2 * SPARK_PAD) * (1 - v / max);
  const points = values.map((v, i) => `${(i * step).toFixed(2)},${y(v).toFixed(2)}`).join(" ");
  const total = values.reduce((sum, v) => sum + v, 0);
  const peak = values.indexOf(Math.max(...values));
  const last = values.length - 1;
  const name = `${label}, last ${values.length} days: ${total.toLocaleString()} in all, most on ${dayLabel(days[peak]!)} (${values[peak]!.toLocaleString()}), ${values[last]!.toLocaleString()} today`;

  return (
    <svg
      role="img"
      aria-label={name}
      viewBox={`0 0 ${SPARK_W} ${SPARK_H}`}
      preserveAspectRatio="none"
      className="h-7 w-full max-w-40 overflow-visible"
    >
      <polyline
        points={points}
        fill="none"
        stroke="var(--ink-soft)"
        strokeWidth={2}
        strokeLinejoin="round"
        strokeLinecap="round"
        vectorEffect="non-scaling-stroke"
      />
      <line
        x1={last * step}
        x2={last * step}
        y1={y(values[last]!)}
        y2={y(values[last]!)}
        stroke="var(--ink)"
        strokeWidth={6}
        strokeLinecap="round"
        vectorEffect="non-scaling-stroke"
      />
      {/* One hit band per day, wider than the line, carrying the day's figure on hover. */}
      {values.map((v, i) => (
        <rect key={days[i]} x={i * step - step / 2} y={0} width={step} height={SPARK_H} fill="transparent">
          <title>{`${dayLabel(days[i]!)}: ${v.toLocaleString()}`}</title>
        </rect>
      ))}
    </svg>
  );
}

/**
 * A funnel as a meter list: each step's name, a bar as long as its share of the first step, and its count with that
 * share. The steps are counted separately (the note under it says so), so a later step can outnumber the one before
 * it (a deck can be saved without taking a suggestion): a share of the step before would read past 100%, and every
 * share is of the first step instead.
 */
export function Funnel({ steps }: { steps: { label: string; value: number }[] }) {
  const first = steps[0];
  const firstValue = first?.value ?? 0;
  return (
    <ol className="flex flex-col gap-2">
      {steps.map((step, i) => {
        const share = firstValue > 0 ? Math.min(step.value / firstValue, 1) : 0;
        const ofFirst = i > 0 && firstValue > 0 ? Math.round((step.value / firstValue) * PERCENT) : null;
        return (
          <li key={step.label} className="grid grid-cols-1 gap-x-3 gap-y-1 sm:grid-cols-[12rem_1fr_auto] sm:items-center">
            <span className="text-sm">{step.label}</span>
            <span className="h-2 rounded-full bg-muted" aria-hidden>
              <span className="block h-2 rounded-full bg-foreground" style={{ width: `${share * PERCENT}%` }} />
            </span>
            <span className="text-sm text-muted-foreground tabular-nums sm:text-right">
              <span className="font-mono text-foreground">{step.value.toLocaleString()}</span>
              {ofFirst !== null && first && ` · ${ofFirst}% of ${first.label.toLowerCase()}`}
            </span>
          </li>
        );
      })}
    </ol>
  );
}

/** One day of the accept rate: taken over decided, null on a day with no decisions. */
export interface RateDay {
  day: string;
  accepted: number;
  declined: number;
}

const rateOf = (d: RateDay) => (d.accepted + d.declined > 0 ? d.accepted / (d.accepted + d.declined) : null);
const percent = (rate: number) => `${(rate * PERCENT).toFixed(1)}%`;

/**
 * The accept rate day by day on a fixed 0–100% axis, with a crosshair that snaps to the nearest day and reads out its
 * rate and how many decisions it rests on. Days without a decision leave a gap rather than a fake zero. The arrow keys
 * move the crosshair; the table under it lists every day.
 */
export function RateLine({ days }: { days: RateDay[] }) {
  const tableId = useId();
  const [active, setActive] = useState<number | null>(null);
  if (days.length < 2) return null;

  const step = RATE_W / (days.length - 1);
  const x = (i: number) => i * step;
  const y = (rate: number) => RATE_H * (1 - rate);
  const rates = days.map(rateOf);

  // Runs of consecutive days with a rate, each drawn as its own line so an empty day breaks it.
  const runs: string[] = [];
  let run: string[] = [];
  rates.forEach((rate, i) => {
    if (rate === null) {
      if (run.length > 0) runs.push(run.join(" "));
      run = [];
    } else run.push(`${x(i).toFixed(2)},${y(rate).toFixed(2)}`);
  });
  if (run.length > 0) runs.push(run.join(" "));

  const decided = days.reduce((sum, d) => sum + d.accepted + d.declined, 0);
  const taken = days.reduce((sum, d) => sum + d.accepted, 0);
  const overall = decided > 0 ? taken / decided : null;
  const name = `Accept rate per day over ${days.length} days${overall === null ? ": no decisions yet" : `, ${percent(overall)} overall from ${decided.toLocaleString()} decisions`}`;

  function pick(e: PointerEvent<HTMLDivElement>) {
    const box = e.currentTarget.getBoundingClientRect();
    const share = (e.clientX - box.left) / box.width;
    setActive(Math.max(0, Math.min(days.length - 1, Math.round(share * (days.length - 1)))));
  }

  function keys(e: KeyboardEvent<HTMLDivElement>) {
    const at = active ?? days.length - 1;
    if (e.key === "ArrowLeft") setActive(Math.max(0, at - 1));
    else if (e.key === "ArrowRight") setActive(Math.min(days.length - 1, at + 1));
    else if (e.key === "Home") setActive(0);
    else if (e.key === "End") setActive(days.length - 1);
    else return;
    e.preventDefault();
  }

  const shown = active !== null ? days[active]! : null;
  const shownRate = shown ? rateOf(shown) : null;

  return (
    <figure className="flex min-w-0 flex-col gap-2">
      <figcaption className="text-sm text-muted-foreground">
        {overall === null ? "No decisions in this window." : `${percent(overall)} overall, from ${decided.toLocaleString()} decisions`}
      </figcaption>
      <div className="grid grid-cols-[auto_1fr] gap-x-2">
        {/* The axis: three labels, the gridlines they name drawn across the plot. */}
        <div className="flex h-40 flex-col justify-between text-xs text-muted-foreground tabular-nums" aria-hidden>
          {[...RATE_GRID].reverse().map((g) => (
            <span key={g} className="-my-2 leading-4">
              {g * PERCENT}%
            </span>
          ))}
        </div>
        <div
          role="img"
          aria-label={name}
          aria-describedby={tableId}
          tabIndex={0}
          onPointerMove={pick}
          onPointerLeave={() => setActive(null)}
          onKeyDown={keys}
          onBlur={() => setActive(null)}
          className="relative h-40 touch-none rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
        >
          <svg viewBox={`0 0 ${RATE_W} ${RATE_H}`} preserveAspectRatio="none" className="absolute inset-0 size-full overflow-visible">
            {RATE_GRID.map((g) => (
              <line key={g} x1={0} x2={RATE_W} y1={y(g)} y2={y(g)} stroke="var(--seam)" strokeWidth={1} vectorEffect="non-scaling-stroke" />
            ))}
            {runs.map((points) => (
              <polyline
                key={points}
                points={points}
                fill="none"
                stroke="var(--ink)"
                strokeWidth={2}
                strokeLinejoin="round"
                strokeLinecap="round"
                vectorEffect="non-scaling-stroke"
              />
            ))}
            {active !== null && (
              <line
                x1={x(active)}
                x2={x(active)}
                y1={0}
                y2={RATE_H}
                stroke="var(--ink-soft)"
                strokeWidth={1}
                vectorEffect="non-scaling-stroke"
              />
            )}
          </svg>
          {active !== null && shownRate !== null && (
            <span
              aria-hidden
              className="pointer-events-none absolute size-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-foreground ring-2 ring-background"
              style={{ left: `${(active / (days.length - 1)) * PERCENT}%`, top: `${(1 - shownRate) * PERCENT}%` }}
            />
          )}
          {shown && (
            <span
              role="status"
              className={cn(
                "pointer-events-none absolute top-0 z-10 flex flex-col rounded-md bg-sleeve px-2 py-1 text-xs shadow-sm ring-1 ring-border",
                active !== null && active > days.length / 2 ? "right-0" : "left-0",
              )}
            >
              <span className="font-mono text-sm text-foreground">{shownRate === null ? "—" : percent(shownRate)}</span>
              <span className="text-muted-foreground">
                {dayLabel(shown.day)} · {shown.accepted.toLocaleString()} taken of {(shown.accepted + shown.declined).toLocaleString()}
              </span>
            </span>
          )}
        </div>
      </div>
      <details className="text-sm">
        <summary className="min-h-11 cursor-pointer py-2 text-primary sm:min-h-0">Show every day</summary>
        <table id={tableId} className="mt-1 w-full max-w-md text-left text-xs tabular-nums">
          <thead className="text-muted-foreground">
            <tr>
              <th className="py-1 font-normal">Day (UTC)</th>
              <th className="py-1 text-right font-normal">Taken</th>
              <th className="py-1 text-right font-normal">Passed on</th>
              <th className="py-1 text-right font-normal">Rate</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-seam">
            {[...days].reverse().map((d) => {
              const rate = rateOf(d);
              return (
                <tr key={d.day}>
                  <td className="py-1">{dayLabel(d.day)}</td>
                  <td className="py-1 text-right font-mono">{d.accepted.toLocaleString()}</td>
                  <td className="py-1 text-right font-mono">{d.declined.toLocaleString()}</td>
                  <td className="py-1 text-right font-mono">{rate === null ? "—" : percent(rate)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </details>
    </figure>
  );
}
