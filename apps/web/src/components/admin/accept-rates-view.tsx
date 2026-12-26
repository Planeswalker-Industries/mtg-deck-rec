"use client";

import { useState } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import {
  ADMIN_ACCEPT_RATE_DAYS,
  ADMIN_REC_MODES,
  ADMIN_SHOWN_ONLY_MODES,
  type AdminAcceptRate,
  type AdminRecMode,
} from "@/lib/admin/types";
import { ErrorText } from "@/components/ui/error-text";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { Skeleton } from "@/components/ui/skeleton";
import { adminApi } from "./api";
import { Board, Nothing } from "./console/board";
import { RateLine } from "./console/charts";
import { ConsolePage } from "./console/page";
import { percent, sinceWithin, utcDay } from "./format";

const MODE_LABEL: Record<AdminRecMode, string> = { add: "Cards to add", cut: "Cuts", swap: "Swaps", build: "Builds" };
/** Lists a player answers card by card, so a rate can be drawn. */
const ANSWERED = ADMIN_REC_MODES.filter((mode) => !ADMIN_SHOWN_ONLY_MODES.includes(mode));
const PERCENT = 100;

/**
 * How often suggestions are taken: day by day for one list or all of them, then by the place in the list a card was
 * shown at. A build's cards are the app's own picks,
 * logged as shown only: they are listed with no rate.
 */
export function AcceptRatesView() {
  const [mode, setMode] = useState<AdminRecMode | "all">("all");
  const [days, setDays] = useState<(typeof ADMIN_ACCEPT_RATE_DAYS)[number]>(ADMIN_ACCEPT_RATE_DAYS[1]);
  const one = mode === "all" ? null : mode;
  const trends = useQuery({
    queryKey: ["admin", "trends", days, one],
    queryFn: () => adminApi.getTrends(days, one),
    placeholderData: keepPreviousData,
  });
  const places = useQuery({
    queryKey: ["admin", "accept-rates", days],
    queryFn: () => adminApi.getAcceptRates(days, null),
    placeholderData: keepPreviousData,
  });

  const series = trends.data?.series ?? [];
  const taken = series.reduce((n, d) => n + d.accepted, 0);
  const decided = series.reduce((n, d) => n + d.accepted + d.declined, 0);
  const since = sinceWithin(trends.data?.recsSince, series[0]?.day);

  return (
    <ConsolePage
      title="Accept rate"
      beside={
        <SegmentedControl<AdminRecMode | "all">
          label="List"
          options={[{ value: "all", label: "Every list" }, ...ANSWERED.map((m) => ({ value: m, label: MODE_LABEL[m] }))]}
          value={mode}
          onChange={setMode}
        />
      }
      tools={
        <SegmentedControl
          label="Window"
          options={ADMIN_ACCEPT_RATE_DAYS.map((d) => ({ value: d, label: `${d} days` }))}
          value={days}
          onChange={setDays}
        />
      }
    >
      <Board>
        {trends.isError && <ErrorText>{trends.error.message}</ErrorText>}
        {trends.isPending && <Skeleton className="h-52 w-full" role="status" aria-label="Loading the rate" />}
        {trends.data && (
          <>
            <p className="flex flex-wrap items-baseline gap-x-3">
              <span className="font-mono text-2xl leading-tight">{decided > 0 ? percent(taken / decided) : "None"}</span>
              <span className="text-muted-foreground">
                {decided > 0
                  ? `${taken.toLocaleString()} taken of ${decided.toLocaleString()} answered${since ? `, ${since}` : ""}`
                  : `Nobody answered a suggestion ${since ?? "in this window"}.`}
              </span>
            </p>
            {decided > 0 && (
              <RateLine
                label="Share taken a day"
                points={series.map((d) => ({ label: utcDay(d.day), taken: d.accepted, decided: d.accepted + d.declined }))}
              />
            )}
          </>
        )}
      </Board>
      {places.isError && (
        <Board>
          <ErrorText>{places.error.message}</ErrorText>
        </Board>
      )}
      <div className="grid min-w-0 gap-3 sm:gap-4 lg:grid-cols-[repeat(auto-fit,minmax(22rem,1fr))]">
        {(one === null ? ADMIN_REC_MODES : [one]).map((m) => (
          <Places key={m} mode={m} rows={places.data?.filter((r) => r.mode === m) ?? null} />
        ))}
      </div>
    </ConsolePage>
  );
}

/** One list's rate by place: a bar for the share of the times shown that were taken, on one scale down the table. */
function Places({ mode, rows }: { mode: AdminRecMode; rows: AdminAcceptRate[] | null }) {
  const answered = !ADMIN_SHOWN_ONLY_MODES.includes(mode);
  const top = Math.max(...(rows ?? []).map((r) => r.acceptRate ?? 0), 0);
  return (
    <Board flush title={MODE_LABEL[mode]}>
      {rows === null && <Skeleton className="m-5 h-40" />}
      {rows?.length === 0 && <Nothing>None shown in this window.</Nothing>}
      {rows && rows.length > 0 && (
        <table className="w-full text-sm">
          <caption className="sr-only">{MODE_LABEL[mode]}, by place in the list</caption>
          <thead className="text-muted-foreground">
            <tr className="border-b border-foreground/20 text-right *:py-2 *:font-normal">
              <th className="pl-4 text-left sm:pl-5">Place</th>
              <th className="px-3">Shown</th>
              {answered && (
                <>
                  <th className="px-3">Taken</th>
                  <th className="px-3">Passed on</th>
                  <th className="w-2/5 pr-4 pl-3 text-left sm:pr-5">Taken of shown</th>
                </>
              )}
            </tr>
          </thead>
          <tbody className="divide-y divide-seam">
            {rows.map((r) => (
              <tr key={r.id} className="text-right font-mono *:py-1.5">
                <td className="pl-4 text-left sm:pl-5">{r.position + 1}</td>
                <td className="px-3">{r.shown.toLocaleString()}</td>
                {answered && (
                  <>
                    <td className="px-3">{r.accepted.toLocaleString()}</td>
                    <td className="px-3">{r.declined.toLocaleString()}</td>
                    <td className="pr-4 pl-3 sm:pr-5">
                      <span className="flex items-center gap-3">
                        <span aria-hidden className="h-2 min-w-0 flex-1 rounded-r-sm bg-foreground/8">
                          <span
                            className="block h-full rounded-r-sm bg-primary"
                            style={{ width: `${top > 0 ? ((r.acceptRate ?? 0) / top) * PERCENT : 0}%` }}
                          />
                        </span>
                        <span className="w-14 text-right">
                          {r.acceptRate === null ? "None" : `${(r.acceptRate * PERCENT).toFixed(1)}%`}
                        </span>
                      </span>
                    </td>
                  </>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </Board>
  );
}
