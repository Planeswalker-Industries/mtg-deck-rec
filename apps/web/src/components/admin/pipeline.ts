"use client";

import { useEffect, useRef } from "react";
import { keepPreviousData, useQueries, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import {
  SWITCHABLE_SOURCES,
  WORKER_DUTIES,
  crawlLateSince,
  dailySyncLate,
  lateSince,
  nextRunOnceOn,
  nextWorkerRuns,
  workerQuietSince,
  type DailySyncLate,
  type NextRun,
  type SwitchableSource,
  type WorkerDuty,
} from "@mtg/core/worker";
import type { AdminCrawlSource, AdminSyncJob, AdminSyncRun, AdminWorkerSchedule } from "@/lib/admin/types";
import { adminApi } from "./api";
import { MS_PER_DAY } from "./format";
import { DUTY_JOB, SOURCE_JOB, crawlDuty, dutyLabel, isLive, isStuck } from "./jobs";

/** The worker and the crawls as the console reads them: one set of cached queries behind every screen that shows them. */

export const SCHEDULE_QUERY = ["admin", "worker-schedule"] as const;
export const LATEST_RUNS_QUERY = ["admin", "latest-sync-runs"] as const;
export const SOURCES_QUERY = ["admin", "crawl-sources"] as const;
export const TOPDECK_QUERY = ["admin", "topdeck"] as const;
/** The four `usePipeline` reads. */
export const PIPELINE_QUERIES = [SCHEDULE_QUERY, LATEST_RUNS_QUERY, SOURCES_QUERY, TOPDECK_QUERY] as const;
const LANES_QUERY = ["admin", "lanes"] as const;
export const SYNC_RUNS_QUERY = ["admin", "sync-runs"] as const;

/** How often the pipeline is read again while something is in flight: a Run now waiting, a job or crawl running. */
const LIVE_POLL_MS = 10_000;
/** How long TopDeck's counts serve every screen before opening one reads them again: they move once a week. */
const TOPDECK_FRESH_MS = 5 * 60_000;
/** The most runs one lane can draw (`admin_list_sync_runs` returns no more). */
const LANE_RUNS = 200;

/** A crawl whose claim is held by a crawler that died. */
export const crawlStuck = (source: AdminCrawlSource) => source.claim === "stale";

/** Since when a stuck crawl has been quiet: its run's last mark, or its claim when it never made one. */
export const crawlQuietSince = (source: AdminCrawlSource): string | null =>
  (source.lastRun?.id === source.runningRunId ? source.lastRun?.progressAt : null) ?? source.claimedAt;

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
    (sources?.data ?? []).some((s) => s.claim === "held") ||
    (latest?.data ?? []).some((run) => isLive(run, latest!.dataUpdatedAt))
  );
}

/** What stopped, or is running late, as of the schedule's read (the rules are @mtg/core/worker's). */
export interface Alarms {
  /** The worker's last check-in, once it has been quiet for too long. */
  quietSince: string | null;
  /** Since when each duty of the worker's own is late; only the late ones. */
  duties: { duty: WorkerDuty; since: string }[];
  /** Since when each source's daily crawl is late; only the late ones. */
  crawls: Partial<Record<string, string>>;
  sync: DailySyncLate | null;
}

function alarmsOf(schedule: AdminWorkerSchedule, now: number): Alarms {
  const next = nextWorkerRuns(schedule, now);
  return {
    quietSince: workerQuietSince(schedule, now),
    duties: WORKER_DUTIES.flatMap((duty) => {
      const since = lateSince(next.duties[duty], now);
      return since === null ? [] : [{ duty, since }];
    }),
    crawls: Object.fromEntries(
      Object.keys(schedule.crawls).flatMap((source) => {
        const since = crawlLateSince(schedule, source, now);
        return since === null ? [] : [[source, since]];
      }),
    ),
    sync: dailySyncLate(schedule, now),
  };
}

/** A source that refused us and was switched off: only a person switches it back on. */
export interface OffSource {
  source: SwitchableSource;
  reason: string | null;
  /** When it stopped: a crawl keeps the time, the others' is the end of the run that was refused. Null when neither says. */
  stoppedAt: string | null;
  /** When it would run next were it switched on now; null until the schedule is read. */
  next: NextRun | null;
}

/** Switched off now, from what has been read so far: a query still loading names nothing. */
function offSourcesOf(
  schedule: AdminWorkerSchedule | undefined,
  latest: AdminSyncRun[] | undefined,
  crawls: AdminCrawlSource[] | undefined,
  topdeckReason: string | null | undefined,
  now: number,
): OffSource[] {
  return SWITCHABLE_SOURCES.flatMap((source): OffSource[] => {
    const next = schedule ? nextRunOnceOn(schedule, source, now) : null;
    if (source === "archidekt") {
      const crawl = crawls?.find((c) => c.source === source);
      return crawl?.disabled
        ? [{ source, reason: crawl.disabledReason, stoppedAt: schedule?.crawls[source]?.disabledAt ?? null, next }]
        : [];
    }
    const reason = source === "topdeck" ? topdeckReason : schedule?.switchedOff?.[source];
    if (!reason) return [];
    // The refused run's error opens with the reason it left; any other run says nothing about when the source stopped.
    const run = latest?.find((r) => r.job === SOURCE_JOB[source]);
    return [{ source, reason, stoppedAt: run?.error?.startsWith(reason) ? run.finishedAt : null, next }];
  });
}

/** The jobs of the sources that are off: each one's last run is the one that was refused. */
export const refusedJobs = (off: OffSource[]): Set<AdminSyncJob> =>
  new Set(off.flatMap(({ source }) => (source === "archidekt" ? [] : [SOURCE_JOB[source]])));

/** What moves TopDeck's counts, as the newest runs tell it. */
interface TopdeckRuns {
  /** Its own newest fetch and how that stands. */
  fetch: string;
  /** The newest collation, when it added or took out TopDeck decks. */
  collation: number | null;
}

/** What a read of the runs said: whether anything was in flight, and TopDeck's part (undefined until they are read). */
interface Seen {
  live: boolean;
  topdeck: TopdeckRuns | undefined;
}

export function topdeckRunsOf(latest: AdminSyncRun[] | undefined): TopdeckRuns | undefined {
  if (!latest) return undefined;
  const fetch = latest.find((r) => r.job === DUTY_JOB.topdeck);
  const collation = latest.find((r) => r.job === DUTY_JOB.collate);
  // A run writes its counts as it ends, a failed one those it had committed. `gone`: decks TopDeck itself took away.
  const moved = ["written", "removed", "gone"].some((count) => Number(collation?.metrics?.[`topdeck.${count}`]) > 0);
  return { fetch: fetch ? `${fetch.id} ${fetch.status}` : "none", collation: collation && moved ? collation.id : null };
}

/**
 * What to read once more, between two looks: everything when the last thing in flight settles, and TopDeck's counts when a
 * fetch of its own started, ended or failed, or a collation moved its decks, whatever else is running.
 */
export function rereadAfter(before: Seen, now: Seen): "everything" | "topdeck" | null {
  if (before.live && !now.live) return "everything";
  if (!before.topdeck || !now.topdeck) return null;
  const collated = now.topdeck.collation !== null && now.topdeck.collation !== before.topdeck.collation;
  return collated || now.topdeck.fetch !== before.topdeck.fetch ? "topdeck" : null;
}

/**
 * The schedule, each job's newest run, the crawl sources and TopDeck. While anything is in flight they are read again
 * every few seconds; a run left "running" by a worker that died isn't in flight and doesn't keep that going. When the
 * last thing settles they are all read once more, so the finished run shows at once. TopDeck's counts take the database a
 * second and barely move, so they follow the runs (`rereadAfter`) instead of the clock.
 */
export function usePipeline() {
  const queries = useQueryClient();
  const poll = () => (inFlight(queries) ? LIVE_POLL_MS : false);
  const schedule = useQuery({ queryKey: SCHEDULE_QUERY, queryFn: () => adminApi.getWorkerSchedule(), refetchInterval: poll });
  const latest = useQuery({ queryKey: LATEST_RUNS_QUERY, queryFn: () => adminApi.getLatestSyncRuns(), refetchInterval: poll });
  const sources = useQuery({ queryKey: SOURCES_QUERY, queryFn: () => adminApi.getCrawlSources(), refetchInterval: poll });
  const topdeck = useQuery({ queryKey: TOPDECK_QUERY, queryFn: () => adminApi.getTopdeckOverview(), staleTime: TOPDECK_FRESH_MS });

  const live = inFlight(queries);
  const seen = useRef<Seen>({ live, topdeck: undefined });
  useEffect(() => {
    const look: Seen = { live, topdeck: topdeckRunsOf(latest.data) };
    const again = rereadAfter(seen.current, look);
    if (again === "everything") {
      for (const queryKey of [...PIPELINE_QUERIES, LANES_QUERY, SYNC_RUNS_QUERY]) {
        void queries.invalidateQueries({ queryKey });
      }
    } else if (again === "topdeck") void queries.invalidateQueries({ queryKey: TOPDECK_QUERY });
    seen.current = look;
  }, [live, latest.data, queries]);

  // As of the read, not the render: a refresh reads the schedule again and moves "now" with it.
  const now = schedule.dataUpdatedAt;
  return {
    schedule,
    latest,
    sources,
    topdeck,
    now,
    next: schedule.data ? nextWorkerRuns(schedule.data, now) : null,
    alarms: schedule.data ? alarmsOf(schedule.data, now) : null,
    off: offSourcesOf(schedule.data, latest.data, sources.data, topdeck.data?.disabledReason, now),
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
  /** Switched off by a refusal: nothing to run until a person switches it back on. */
  off: boolean;
}

const syncState = (run: AdminSyncRun): LaneRun["state"] => {
  if (run.status === "succeeded") return "ran";
  if (run.status === "skipped_unchanged") return "nothing";
  return run.status === "running" && !isStuck(run) ? "live" : "failed";
};

/** Each duty's and each crawl's runs over the last days with what comes next: the worker's timeline. */
export function useLanes(days: number, pipeline: Pipeline): { lanes: Lane[] | null; error: Error | null } {
  const { schedule, sources, latest, now, next, alarms } = pipeline;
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
    return {
      duty,
      label: dutyLabel(duty),
      runs: runs.filter(seen),
      next: next.duties[duty],
      late: lateSince(next.duties[duty], now),
      asked: askedAt(schedule.data, duty),
      running: runs.some((run) => run.state === "live"),
      knownFrom: cut ? oldest.start : null,
      off: next.duties[duty].kind === "off",
    };
  });
  for (const source of sources.data) {
    const duty = crawlDuty(source.source);
    const stuck = crawlStuck(source);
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
      late: alarms?.crawls[source.source] ?? null,
      asked: askedAt(schedule.data, duty),
      running: source.runningRunId !== null && !stuck,
      knownFrom: null,
      off: source.disabled,
    });
  }
  return { lanes, error };
}
