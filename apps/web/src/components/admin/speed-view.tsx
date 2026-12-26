"use client";

import { useState } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { cn } from "cn";
import { ADMIN_HEALTH_HOURS, type AdminServiceHealth } from "@/lib/admin/types";
import { ErrorText } from "@/components/ui/error-text";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { Skeleton } from "@/components/ui/skeleton";
import { TEXT_LINK } from "@/lib/constants";
import { adminApi } from "./api";
import { Board, Nothing } from "./console/board";
import { ConsolePage } from "./console/page";
import { Status } from "./console/status";
import { ago } from "./format";
import { RevalidateForm } from "./revalidate";
import { inMs, timeInWords } from "./speed";

type Hours = (typeof ADMIN_HEALTH_HOURS)[number];
const HOURS_PER_DAY = 24;
const windowLabel = (hours: number) => (hours <= HOURS_PER_DAY ? `${hours} hours` : `${hours / HOURS_PER_DAY} days`);
const PERCENT = 100;

/** Collections whose documents are built one per catalog row, so the two counts should agree. */
const SOURCE_OF: Record<string, keyof AdminServiceHealth["catalog"]> = { cards: "cards", tags: "tags", commanders: "commanders" };
const COLLECTION_LABEL: Record<string, string> = {
  cards: "Cards",
  tags: "Tags",
  commanders: "Commanders",
  commander_cards: "Commanders' cards",
};

/**
 * Whether search and recommendations are quick: how long each route takes, the search index beside the catalog it is
 * built from, and how often a read fell back to the database. The index is an optimisation (the site answers without
 * it), so a problem here costs speed, not answers.
 */
export function SpeedView() {
  const [hours, setHours] = useState<Hours>(ADMIN_HEALTH_HOURS[0]);
  const health = useQuery({
    queryKey: ["admin", "health", hours],
    queryFn: () => adminApi.getServiceHealth(hours),
    placeholderData: keepPreviousData,
  });
  const data = health.data;
  return (
    <ConsolePage title="Search and speed">
      {health.isError && (
        <Board>
          <ErrorText>{health.error.message}</ErrorText>
        </Board>
      )}
      {!data && !health.isError && <Skeleton className="h-96 w-full" role="status" aria-label="Loading" />}
      {data && (
        <>
          <Speed data={data} hours={hours} onHours={setHours} />
          <div className="grid min-w-0 gap-3 sm:gap-4 lg:grid-cols-[minmax(0,7fr)_minmax(0,5fr)]">
            <Index data={data} />
            <Fallbacks data={data} />
          </div>
          <Board title="Refresh a page">
            <p className="max-w-prose text-muted-foreground">
              For one page showing something old: its next visit renders it afresh. What the worker writes renews itself.
            </p>
            <RevalidateForm />
          </Board>
        </>
      )}
    </ConsolePage>
  );
}

/**
 * Each route from the time half its requests beat to the time 95% did, on the histogram's own steps. The steps are what
 * was measured, so the bar covers whole ones rather than pretending to a finer time.
 */
function Speed({ data, hours, onHours }: { data: AdminServiceHealth; hours: Hours; onHours: (hours: Hours) => void }) {
  const steps = data.latencyBucketsMs;
  const rows = data.latency.toSorted((a, b) => b.p95Ms - a.p95Ms || b.p50Ms - a.p50Ms);
  const step = (ms: number) => Math.max(0, steps.indexOf(ms));
  return (
    <Board
      title="Recommendation speed"
      tools={
        <SegmentedControl
          label="Window"
          options={ADMIN_HEALTH_HOURS.map((h) => ({ value: h, label: windowLabel(h) }))}
          value={hours}
          onChange={onHours}
        />
      }
    >
      {rows.length === 0 ? (
        <p className="py-4 text-muted-foreground">No recommendation requests in the last {windowLabel(hours)}.</p>
      ) : (
        <div className="min-w-0 overflow-x-auto">
          <table className="w-full text-sm">
            <caption className="sr-only">Response times by route over the last {windowLabel(hours)}</caption>
            <thead className="text-muted-foreground">
              <tr className="border-b border-foreground/20 *:py-2 *:font-normal">
                <th className="text-left">Route</th>
                <th className="w-1/2 px-4 max-md:hidden">
                  <span className="sr-only">Half to 95% of requests</span>
                  <span aria-hidden className="flex text-xs">
                    {steps.map((ms, i) => (
                      <span key={ms} className="flex-1 text-right">
                        {i === steps.length - 1 ? "more" : inMs(ms)}
                      </span>
                    ))}
                  </span>
                </th>
                <th className="px-1.5 text-right md:px-3">Half</th>
                <th className="px-1.5 text-right md:px-3">95%</th>
                <th className="px-1.5 text-right md:px-3">Requests</th>
                <th className="px-1.5 text-right md:px-3">Retried</th>
                <th className="pl-1.5 text-right md:pl-3">Failed</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-seam">
              {rows.map((r) => {
                const from = step(r.p50Ms);
                const to = step(r.p95Ms);
                return (
                  <tr key={r.route} className="*:py-2.5">
                    <th scope="row" className="text-left font-semibold">
                      {r.route}
                    </th>
                    <td aria-hidden className="px-4 max-md:hidden">
                      <span className="relative flex h-4">
                        {steps.map((ms) => (
                          <span key={ms} className="flex-1 border-r border-seam" />
                        ))}
                        <span
                          className="absolute inset-y-0.5 rounded-xs bg-primary/45"
                          style={{ left: `${(from / steps.length) * PERCENT}%`, width: `${((to - from + 1) / steps.length) * PERCENT}%` }}
                        />
                        <span
                          className="absolute inset-y-0.5 rounded-xs bg-primary"
                          style={{ left: `${(from / steps.length) * PERCENT}%`, width: `${PERCENT / steps.length}%` }}
                        />
                      </span>
                    </td>
                    <td className="px-1.5 text-right md:px-3 md:whitespace-nowrap">{timeInWords(r.p50Ms, steps)}</td>
                    <td className="px-1.5 text-right md:px-3 md:whitespace-nowrap">{timeInWords(r.p95Ms, steps)}</td>
                    <td className="px-1.5 text-right font-mono md:px-3">{r.requests.toLocaleString()}</td>
                    <td className="px-1.5 text-right font-mono md:px-3">{(r.failures - r.gaveUp).toLocaleString()}</td>
                    <td className={cn("pl-1.5 text-right font-mono md:pl-3", r.gaveUp > 0 && "font-semibold text-destructive")}>
                      {r.gaveUp.toLocaleString()}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </Board>
  );
}

function Index({ data }: { data: AdminServiceHealth }) {
  const { searchApi, index, catalog, queue } = data;
  return (
    <Board
      title="Search index"
      tools={
        !searchApi.configured ? (
          <Status tone="off">Not set up here</Status>
        ) : searchApi.ok ? (
          <Status tone="ok">Answers in {searchApi.ms} ms</Status>
        ) : (
          <Status tone="bad">Not answering: reads use the database</Status>
        )
      }
    >
      {index === null ? (
        <p className="py-4 text-muted-foreground">The worker counts the index after its next drain.</p>
      ) : (
        <>
          <div className="min-w-0 overflow-x-auto">
            <table className="w-full text-sm">
              <caption className="sr-only">Documents in each collection beside the rows it is built from</caption>
              <thead className="text-muted-foreground">
                <tr className="border-b border-foreground/20 *:py-2 *:font-normal">
                  <th className="text-left">Collection</th>
                  <th className="px-3 text-right">In the index</th>
                  <th className="px-3 text-right">In the database</th>
                  <th className="text-right">
                    <span className="sr-only">State</span>
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-seam">
                {Object.entries(index.collections).map(([name, c]) => {
                  const source = SOURCE_OF[name];
                  const expected = source ? catalog[source] : null;
                  const gap = expected !== null && c.documents !== null ? c.documents - expected : null;
                  return (
                    <tr key={name} className="*:py-2" title={c.target}>
                      <th scope="row" className="text-left font-semibold">
                        {COLLECTION_LABEL[name] ?? name}
                      </th>
                      <td className="px-3 text-right font-mono">{c.documents?.toLocaleString() ?? "None"}</td>
                      <td className="px-3 text-right font-mono text-muted-foreground">{expected?.toLocaleString() ?? ""}</td>
                      <td className="*:justify-end">
                        {c.documents === null ? (
                          <Status tone="bad">Missing</Status>
                        ) : gap === null ? null : gap === 0 ? (
                          <Status tone="ok" quiet>
                            In step
                          </Status>
                        ) : (
                          <Status tone="warn">{`${Math.abs(gap).toLocaleString()} ${gap < 0 ? "missing" : "extra"}`}</Status>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <p className="text-sm text-muted-foreground">
            Counted {ago(index.checkedAt)}.
            {index.lastDrainAt &&
              ` Last filled ${ago(index.lastDrainAt)}: ${(index.lastDrainWritten ?? 0).toLocaleString()} written, ${(index.lastDrainRemoved ?? 0).toLocaleString()} removed.`}
            {index.lastRebuildAt && ` Rebuilt ${ago(index.lastRebuildAt)}.`}
          </p>
        </>
      )}
      {queue.pending === 0 ? (
        <Status tone="ok" quiet>
          Nothing waiting to be indexed
        </Status>
      ) : (
        <Status tone="warn">
          {queue.pending.toLocaleString()} waiting to be indexed{queue.oldest && `, since ${ago(queue.oldest)}`}
        </Status>
      )}
    </Board>
  );
}

/** Reads that couldn't use the index, each an open warning that counts them. */
function Fallbacks({ data }: { data: AdminServiceHealth }) {
  return (
    <Board flush title="Reads that fell back to the database">
      {data.fallbacks.length === 0 ? (
        <Nothing>None on record.</Nothing>
      ) : (
        <ul className="divide-y divide-seam border-t border-foreground/20">
          {data.fallbacks.map((f) => (
            <li key={f.ticketId} className="flex min-h-11 items-center gap-3 px-4 py-1.5 text-sm sm:px-5">
              <Link to={`/errors/${f.ticketId}?origin=all`} className={cn(TEXT_LINK, "min-w-0 flex-1 break-all")}>
                {f.area.replace("searchIndex.", "").replaceAll("-", " ")}
              </Link>
              <span className="font-mono">{f.occurrences.toLocaleString()}×</span>
              <span className="w-20 text-right text-muted-foreground">{ago(f.lastSeenAt)}</span>
            </li>
          ))}
        </ul>
      )}
    </Board>
  );
}
