"use client";

import { useEffect, useRef } from "react";
import { keepPreviousData, useQueries, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { WORKER_DUTIES, nextWorkerRuns, type NextRun } from "@mtg/core/worker";
import type { AdminCrawlSource, AdminSyncRun, AdminWorkerSchedule } from "@/lib/admin/types";
import { adminApi } from "./api";
import { MS_PER_DAY } from "./format";
import { DUTY_JOB, crawlDuty, dutyLabel, isLive, isStuck, lateSince } from "./jobs";

/** The worker and the crawls as the console reads them: one set of cached queries behind every screen that shows them. */

export const SCHEDULE_QUERY = ["admin", "worker-schedule"] as const;
export const LATEST_RUNS_QUERY = ["admin", "latest-sync-runs"] as const;
export const SOURCES_QUERY = ["admin", "crawl-sources"] as const;
export const TOPDECK_QUERY = ["admin", "topdeck"] as const;
const LANES_QUERY = ["admin", "lanes"] as const;
export const SYNC_RUNS_QUERY = ["admin", "sync-runs"] as const;

/** How often the pipeline is read again while something is in flight: a Run now waiting, a job or crawl running. */
const LIVE_POLL_MS = 10_000;
/**
 * A crawl claim older than this belongs to a crawler that died: the crawler's own stale-claim rule (fallbackStaleClaim
 * in services/search-api's crawl policy), two hours past a full six-hour run.
 */
const CRAWL_STALE_CLAIM_MS = 8 * 60 * 60_000;
/** The most runs one lane can draw (`admin_list_sync_runs` returns no more). */
const LANE_RUNS = 200;

/** A crawl whose claim is held by a crawler that died. */
export const crawlStuck = (source: AdminCrawlSource, now: number) =>
  source.runningRunId !== null && source.claimedAt !== null && now - Date.parse(source.claimedAt) > CRAWL_STALE_CLAIM_MS;

/** When the duty's Run now ask was made, while the worker hasn't taken it yet; null when nothing waits. */
export const askedAt = (schedule: AdminWorkerSchedule | undefined, duty: string): string | null =>
  schedule?.waiting.find((ask) => ask.duty === duty)?.requestedAt ?? null;

/** Whether anything is in flight, from what the cache holds: a Run now waiting, a job or a crawl running. */
function inFlight(queries: QueryClient): boolean {
  const schedule = queries.getQueryData<AdminWorkerSchedule>(SCHEDULE_QUERY);
  const sources = queries.getQueryState<AdminCrawlSource[]>(SOURCES_QUERY);
  const latest = queries.getQueryState<AdminSyncRun[]>(LATEST_RUNS_QUERY);
  return (
    (schedule?.waiting.length ?? 0) > 0 ||
    (sources?.data ?? []).some((s) => s.runningRunId !== null && !crawlStuck(s, sources!.dataUpdatedAt)) ||
    (latest?.data ?? []).some((run) => isLive(run, latest!.dataUpdatedAt))
  );
}

/**
 * The schedule, each job's newest run, the crawl sources and TopDeck. While anything is in flight they are read again
 * every few seconds; a run left "running" by a worker that died isn't in flight and doesn't keep that going. When the
 * last thing settles they are all read once more, so the finished run shows at once.
 */
export function usePipeline() {
  const queries = useQueryClient();
  const poll = () => (inFlight(queries) ? LIVE_POLL_MS : false);
  const schedule = useQuery({ queryKey: SCHEDULE_QUERY, queryFn: () => adminApi.getWorkerSchedule(), refetchInterval: poll });
  const latest = useQuery({ queryKey: LATEST_RUNS_QUERY, queryFn: () => adminApi.getLatestSyncRuns(), refetchInterval: poll });
  const sources = useQuery({ queryKey: SOURCES_QUERY, queryFn: () => adminApi.getCrawlSources(), refetchInterval: poll });
  const topdeck = useQuery({ queryKey: TOPDECK_QUERY, queryFn: () => adminApi.getTopdeckOverview(), refetchInterval: poll });

  const live = inFlight(queries);
  const wasLive = useRef(live);
  useEffect(() => {
    if (wasLive.current && !live) {
      for (const queryKey of [SCHEDULE_QUERY, LATEST_RUNS_QUERY, SOURCES_QUERY, TOPDECK_QUERY, LANES_QUERY, SYNC_RUNS_QUERY]) {
        void queries.invalidateQueries({ queryKey });
      }
    }
    wasLive.current = live;
  }, [live, queries]);

  // As of the read, not the render: a refresh reads the schedule again and moves "now" with it.
  const now = schedule.dataUpdatedAt;
  return {
    schedule,
    latest,
    sources,
    topdeck,
    now,
    next: schedule.data ? nextWorkerRuns(schedule.data, now) : null,
    loading: schedule.isPending || latest.isPending || sources.isPending || topdeck.isPending,
    error: schedule.error ?? latest.error ?? sources.error ?? topdeck.error,
  };
}

export type Pipeline = ReturnType<typeof usePipeline>;

/** One stretch of work on a lane. */
export interface LaneRun {
  key: string;
  start: number;
  /** Null while it runs. */
  end: number | null;
  state: "ran" | "nothing" | "failed" | "live";
  /** The run's page; a crawl's runs have none. */
  to: string | null;
}

export interface Lane {
  duty: string;
  label: string;
  runs: LaneRun[];
  next: NextRun | null;
  late: string | null;
  asked: string | null;
  running: boolean;
  /** Older runs than this were not read (a lane reads its newest 200): what comes before it is unknown, not empty. */
  knownFrom: number | null;
  /** Switched off by a refusal: nothing to run until a person clears it. */
  off: boolean;
}

const syncState = (run: AdminSyncRun): LaneRun["state"] => {
  if (run.status === "succeeded") return "ran";
  if (run.status === "skipped_unchanged") return "nothing";
  return run.status === "running" && !isStuck(run) ? "live" : "failed";
};

/** Each duty's and each crawl's runs over the last days with what comes next: the worker's timeline. */
export function useLanes(days: number, pipeline: Pipeline): { lanes: Lane[] | null; error: Error | null } {
  const { schedule, sources, latest, now, next } = pipeline;
  // The newest run of each job is read again as it moves; its lane follows it.
  const newest = new Map((latest.data ?? []).map((run) => [run.job, run]));
  const jobs = useQueries({
    queries: WORKER_DUTIES.map((duty) => {
      const last = newest.get(DUTY_JOB[duty]);
      return {
        queryKey: [...LANES_QUERY, duty, last?.id ?? 0, last?.status ?? ""],
        queryFn: () => adminApi.getSyncRuns({ job: DUTY_JOB[duty], status: null, offset: 0, limit: LANE_RUNS }),
        enabled: latest.isSuccess,
        placeholderData: keepPreviousData,
      };
    }),
  });
  // A crawl that starts or ends is a new claim: its lane is read again.
  const claims = (sources.data ?? []).map((s) => s.runningRunId ?? 0).join();
  const crawls = useQuery({
    queryKey: [...LANES_QUERY, "crawls", days, claims],
    queryFn: () => adminApi.getCrawlRuns(days),
    placeholderData: keepPreviousData,
  });
  const error = jobs.find((q) => q.isError)?.error ?? crawls.error;
  if (!schedule.data || !next || !sources.data || jobs.some((q) => !q.data) || !crawls.data) return { lanes: null, error };

  const from = now - days * MS_PER_DAY;
  const seen = (run: LaneRun) => (run.end ?? now) >= from;
  const lanes: Lane[] = WORKER_DUTIES.map((duty, i) => {
    const runs = jobs[i]!.data!.runs.map((run) => ({
      key: String(run.id),
      start: Date.parse(run.startedAt),
      end: run.finishedAt ? Date.parse(run.finishedAt) : syncState(run) === "live" ? null : Date.parse(run.heartbeatAt),
      state: syncState(run),
      to: `/sync-runs/${run.id}/show`,
    }));
    const oldest = runs.at(-1);
    const cut = jobs[i]!.data!.total > runs.length && oldest !== undefined && oldest.start > from;
    const off = duty === "topdeck" && Boolean(schedule.data.topdeck?.disabled);
    return {
      duty,
      label: dutyLabel(duty),
      runs: runs.filter(seen),
      next: next.duties[duty],
      late: off ? null : lateSince(next.duties[duty], now),
      asked: askedAt(schedule.data, duty),
      running: runs.some((run) => run.state === "live"),
      knownFrom: cut ? oldest.start : null,
      off,
    };
  });
  for (const source of sources.data) {
    const duty = crawlDuty(source.source);
    const stuck = crawlStuck(source, now);
    const runs = crawls.data
      .filter((run) => run.source === source.source)
      .map((run): LaneRun => {
        const open = run.id === source.runningRunId && !stuck;
        return {
          key: `crawl-${run.id}`,
          start: Date.parse(run.startedAt),
          end: open ? null : Date.parse(run.finishedAt ?? run.startedAt),
          // The crawler leaves a run "queued" until it ends, so only "failed" (or a claim gone stale) is a failure.
          state: open
            ? "live"
            : run.state === "succeeded"
              ? "ran"
              : run.state === "failed" || run.id === source.runningRunId
                ? "failed"
                : "nothing",
          to: null,
        };
      });
    lanes.push({
      duty,
      label: dutyLabel(duty),
      runs: runs.filter(seen),
      next: next.crawls[source.source] ?? null,
      late: source.disabled ? null : lateSince(next.crawls[source.source], now),
      asked: askedAt(schedule.data, duty),
      running: source.runningRunId !== null && !stuck,
      knownFrom: null,
      off: source.disabled,
    });
  }
  return { lanes, error };
}
