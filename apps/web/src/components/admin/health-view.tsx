"use client";

import { useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { Title, useDataProvider } from "react-admin";
import { Link as RouterLink } from "react-router-dom";
import { CircleAlert, CircleCheck, CircleMinus, TriangleAlert } from "lucide-react";
import { cn } from "cn";
import { ADMIN_HEALTH_HOURS, type AdminServiceHealth } from "@/lib/admin/types";
import { ErrorText } from "@/components/ui/error-text";
import { Skeleton } from "@/components/ui/skeleton";
import { TEXT_LINK, TOGGLE_OFF, TOGGLE_ON } from "@/lib/constants";
import { ago } from "./crawls-view";
import { RevalidateForm } from "./revalidate";
import type { AdminDataProvider } from "./data-provider";

const SECTION = "flex min-w-0 flex-col gap-2 border-t border-seam pt-4 first:border-t-0 first:pt-0";
const SECTION_HEADING = "font-heading text-lg leading-none font-semibold";
/** Placeholder blocks while the first read lands: one per section. */
const SKELETON_SECTIONS = 4;
const HOURS_PER_DAY = 24;
const MS_PER_SECOND = 1000;

/** Collections whose documents are built one per catalog row, so the two counts should agree. */
const SOURCE_OF: Record<string, keyof AdminServiceHealth["catalog"]> = { cards: "cards", tags: "tags", commanders: "commanders" };

const windowLabel = (hours: number) => (hours <= HOURS_PER_DAY ? `${hours} hours` : `${hours / HOURS_PER_DAY} days`);
const formatMs = (ms: number) => (ms >= MS_PER_SECOND ? `${(ms / MS_PER_SECOND).toLocaleString()} s` : `${ms} ms`);

/**
 * Whether search and recommendations are healthy: the search API's readiness, the index beside the catalog it is built
 * from, what is still queued, how often a read fell back to Postgres, and how long each recommendation route takes.
 * The index is an optimisation (the app answers from Postgres without it), so a problem here costs speed, not answers.
 */
export function HealthView() {
  const dataProvider = useDataProvider<AdminDataProvider>();
  const [hours, setHours] = useState<(typeof ADMIN_HEALTH_HOURS)[number]>(ADMIN_HEALTH_HOURS[0]);
  const health = useQuery({
    queryKey: ["admin", "health", hours],
    queryFn: () => dataProvider.getServiceHealth(hours),
    placeholderData: (previous) => previous,
  });
  const data = health.data;

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <Title title="Health" />
      <p className="max-w-prose text-sm text-muted-foreground">
        The search index is an optimisation: without it the site answers from the database, more slowly. Read live on each visit.
      </p>
      {health.isError && <ErrorText>{health.error.message}</ErrorText>}
      {!data && !health.isError && (
        <div className="flex flex-col gap-4" role="status" aria-label="Loading health">
          {Array.from({ length: SKELETON_SECTIONS }, (_, i) => (
            <Skeleton key={i} className="h-24 w-full" />
          ))}
        </div>
      )}
      {data && (
        <div className={cn("flex min-w-0 flex-col gap-4", health.isFetching && "opacity-60")}>
          <SearchSection data={data} />
          <FallbackSection data={data} />
          <LatencySection data={data} hours={hours} onHours={setHours} />
          <section aria-labelledby="health-cache" className={SECTION}>
            <h2 id="health-cache" className={SECTION_HEADING}>
              Page cache
            </h2>
            <p className="max-w-prose text-sm text-muted-foreground">
              Refresh one page that shows something old: its next visit renders it afresh. Data the worker writes renews itself.
            </p>
            <RevalidateForm />
          </section>
        </div>
      )}
    </div>
  );
}

function Status({ tone, children }: { tone: "ok" | "warn" | "bad" | "off"; children: ReactNode }) {
  const Icon = { ok: CircleCheck, warn: TriangleAlert, bad: CircleAlert, off: CircleMinus }[tone];
  const color = { ok: "text-success", warn: "text-warning", bad: "text-destructive", off: "text-muted-foreground" }[tone];
  return (
    <span className={cn("flex items-center gap-1 text-sm font-semibold", color)}>
      <Icon aria-hidden className="size-4 shrink-0" />
      {children}
    </span>
  );
}

function SearchSection({ data }: { data: AdminServiceHealth }) {
  const { searchApi, index, catalog, queue } = data;
  return (
    <section aria-labelledby="health-search" className={SECTION}>
      <h2 id="health-search" className={SECTION_HEADING}>
        Search index
      </h2>
      {!searchApi.configured ? (
        <Status tone="off">Not configured here: every read goes to the database</Status>
      ) : searchApi.ok ? (
        <Status tone="ok">Search API ready, answered in {searchApi.ms} ms</Status>
      ) : (
        <Status tone="bad">
          Search API not ready{searchApi.ms !== null && ` after ${searchApi.ms} ms`}: reads fall back to the database
        </Status>
      )}

      {index === null ? (
        <p className="text-sm text-muted-foreground">The worker hasn&apos;t recorded the index yet: it does after its next drain.</p>
      ) : (
        <>
          <table className="w-full max-w-xl text-left text-sm tabular-nums">
            <caption className="sr-only">Documents in each collection beside the rows it is built from</caption>
            <thead className="text-xs text-muted-foreground">
              <tr>
                <th className="py-1 font-normal">Collection</th>
                <th className="py-1 pl-3 text-right font-normal">In the index</th>
                <th className="py-1 pl-3 text-right font-normal">In the database</th>
                <th className="py-1 pl-3 font-normal">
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
                  <tr key={name}>
                    <td className="py-1.5">
                      {name}
                      <span className="block font-mono text-xs text-muted-foreground">{c.target}</span>
                    </td>
                    <td className="py-1.5 pl-3 text-right font-mono">{c.documents === null ? "—" : c.documents.toLocaleString()}</td>
                    <td className="py-1.5 pl-3 text-right font-mono">{expected === null ? "—" : expected.toLocaleString()}</td>
                    <td className="py-1.5 pl-3">
                      {c.documents === null ? (
                        <Status tone="bad">Missing</Status>
                      ) : gap === null ? null : gap === 0 ? (
                        <Status tone="ok">In step</Status>
                      ) : (
                        <Status tone="warn">{`${Math.abs(gap).toLocaleString()} ${gap < 0 ? "missing" : "extra"}`}</Status>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          <p className="text-xs text-muted-foreground">
            Counted {ago(index.checkedAt)}.{" "}
            {index.lastDrainAt
              ? `Last drain ${ago(index.lastDrainAt)} by ${index.lastDrainJob ?? "the worker"}: ${(index.lastDrainWritten ?? 0).toLocaleString()} written, ${(index.lastDrainRemoved ?? 0).toLocaleString()} removed.`
              : "No drain recorded yet."}{" "}
            {index.lastRebuildAt && `Last rebuild ${ago(index.lastRebuildAt)}.`}
          </p>
        </>
      )}

      {queue.pending === 0 ? (
        <Status tone="ok">Nothing waiting to be indexed</Status>
      ) : (
        <Status tone="warn">
          {queue.pending.toLocaleString()} {queue.pending === 1 ? "document" : "documents"} waiting
          {queue.oldest && `, the oldest queued ${ago(queue.oldest)}`}
        </Status>
      )}
    </section>
  );
}

function FallbackSection({ data }: { data: AdminServiceHealth }) {
  return (
    <section aria-labelledby="health-fallbacks" className={SECTION}>
      <h2 id="health-fallbacks" className={SECTION_HEADING}>
        Fallbacks to the database
      </h2>
      {data.fallbacks.length === 0 ? (
        <Status tone="ok">No open fallback tickets</Status>
      ) : (
        <ul className="flex flex-col gap-1 text-sm">
          {data.fallbacks.map((f) => (
            <li key={f.ticketId} className="flex flex-wrap items-baseline gap-x-2">
              <Status tone="warn">{f.area}</Status>
              <span className="text-muted-foreground">
                <span className="font-mono text-foreground">{f.occurrences.toLocaleString()}</span> times, last {ago(f.lastSeenAt)}
              </span>
            </li>
          ))}
        </ul>
      )}
      <p className="text-xs text-muted-foreground">
        Each read that couldn&apos;t use the index adds to an open warning in{" "}
        <RouterLink to="/errors" className={TEXT_LINK}>
          Error tickets
        </RouterLink>
        ; resolving one starts its count again.
      </p>
    </section>
  );
}

function LatencySection({
  data,
  hours,
  onHours,
}: {
  data: AdminServiceHealth;
  hours: number;
  onHours: (hours: (typeof ADMIN_HEALTH_HOURS)[number]) => void;
}) {
  const slowest = data.latencyBucketsMs.at(-2) ?? 0;
  const top = data.latencyBucketsMs.at(-1);
  /** A bucket's bound as words: "at most" for a bound, "over" for the last bucket, which has none. */
  const bound = (ms: number) => (ms === top ? `over ${formatMs(slowest)}` : `≤ ${formatMs(ms)}`);

  return (
    <section aria-labelledby="health-latency" className={SECTION}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="health-latency" className={SECTION_HEADING}>
          Recommendation speed
        </h2>
        <div role="group" aria-label="Window" className="flex gap-1">
          {ADMIN_HEALTH_HOURS.map((h) => (
            <button
              key={h}
              type="button"
              aria-pressed={hours === h}
              onClick={() => onHours(h)}
              className={cn(
                "min-h-11 rounded-md px-3 text-sm transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary sm:min-h-9",
                hours === h ? TOGGLE_ON : TOGGLE_OFF,
              )}
            >
              {windowLabel(h)}
            </button>
          ))}
        </div>
      </div>
      {data.latency.length === 0 ? (
        <p className="text-sm text-muted-foreground">No recommendation requests recorded in the last {windowLabel(hours)}.</p>
      ) : (
        <table className="w-full max-w-xl text-left text-sm tabular-nums">
          <caption className="sr-only">Requests, failures and response times per route over the last {windowLabel(hours)}</caption>
          <thead className="text-xs text-muted-foreground">
            <tr>
              <th className="py-1 font-normal">Route</th>
              <th className="py-1 pl-3 text-right font-normal">Requests</th>
              <th className="py-1 pl-3 text-right font-normal">Failed</th>
              <th className="py-1 pl-3 text-right font-normal">Median</th>
              <th className="py-1 pl-3 text-right font-normal">95th %</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-seam">
            {data.latency.map((r) => (
              <tr key={r.route}>
                <td className="py-1.5 font-mono">{r.route}</td>
                <td className="py-1.5 pl-3 text-right font-mono">{r.requests.toLocaleString()}</td>
                <td className="py-1.5 pl-3 text-right font-mono">{r.failures.toLocaleString()}</td>
                <td className="py-1.5 pl-3 text-right font-mono">{bound(r.p50Ms)}</td>
                <td className="py-1.5 pl-3 text-right font-mono">{bound(r.p95Ms)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <p className="text-xs text-muted-foreground">
        Measured on the server, from the request to the answer, in steps ({data.latencyBucketsMs.slice(0, -1).map(formatMs).join(", ")}): a
        time is the step it falls under.
      </p>
    </section>
  );
}
