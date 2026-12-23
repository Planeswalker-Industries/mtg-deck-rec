"use client";

import { Link as RouterLink } from "react-router-dom";
import { ChevronRight } from "lucide-react";
import { FOCUS_RING } from "@/lib/constants";
import { Sparkline } from "./trend-charts";

/** Every stat is a whole-item link where it leads somewhere, at least 44 px tall on a phone. */
const ITEM_LINK = `${FOCUS_RING} group flex min-h-11 min-w-0 flex-col gap-0.5 rounded-md py-2`;

/** Where a stat leads: a screen of the admin app (a react-router path under its /admin basename). */
type StatTarget = "/users" | "/accept-rates" | "/errors";

export function Stat({
  label,
  value,
  detail,
  to,
  trend,
  trendLabel,
}: {
  label: string;
  /** Null while the trends it is summed from load. */
  value: number | null;
  detail?: string;
  to?: StatTarget;
  trend?: { days: string[]; values: number[] } | null;
  trendLabel?: string;
}) {
  const body = (
    <>
      <span className={to ? "flex items-center gap-0.5 text-sm font-semibold text-primary" : "text-sm text-muted-foreground"}>
        {label}
        {to && <ChevronRight aria-hidden className="size-4 transition-transform group-hover:translate-x-0.5" />}
      </span>
      <span className="font-mono text-2xl leading-tight text-foreground">{value === null ? "–" : value.toLocaleString()}</span>
      {trend && trendLabel && <Sparkline label={trendLabel} days={trend.days} values={trend.values} />}
      {detail && <span className="text-xs text-muted-foreground">{detail}</span>}
    </>
  );
  if (!to) return <li className="flex min-w-0 flex-col gap-0.5 py-2">{body}</li>;
  return (
    <li className="min-w-0">
      <RouterLink to={to} className={ITEM_LINK}>
        {body}
      </RouterLink>
    </li>
  );
}
