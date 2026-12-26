"use client";

import { useState } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { cn } from "cn";
import {
  ADMIN_RETIRED_SYNC_JOBS,
  ADMIN_SYNC_JOBS,
  ADMIN_SYNC_STATUSES,
  ADMIN_TIMELINE_DAYS,
  type AdminSyncJob,
  type AdminSyncRun,
  type AdminSyncStatus,
} from "@/lib/admin/types";
import { ErrorText } from "@/components/ui/error-text";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { Skeleton } from "@/components/ui/skeleton";
import { FOCAL_TITLE, FOCUS_RING, LABEL_TITLE } from "@/lib/constants";
import { adminApi } from "./api";
import { Board, Nothing } from "./console/board";
import { Choice } from "./console/fields";
import { ConsolePage } from "./console/page";
import { Facts, ListAndSheet, RecordSheet } from "./console/record-sheet";
import { Status } from "./console/status";
import { ConsoleTable, Pager, type Column } from "./console/table";
import { Timeline, TimelineKey } from "./console/timeline";
import { ago, formatDuration, when } from "./format";
import { JOB_LABEL, OTHER_JOBS, STATUS_LABEL, dutyOfJob, isFine, isLive, isStuck, runState } from "./jobs";
import { SYNC_RUNS_QUERY, askedAt, useLanes, usePipeline, type Pipeline } from "./pipeline";
import { RunNow } from "./run-now";

/** Runs on a page of the history: about a screen. */
const RUNS_PER_PAGE = 25;
const RUNNING_POLL_MS = 10_000;
const WINDOW_LABEL: Record<(typeof ADMIN_TIMELINE_DAYS)[number], string> = { 1: "24 hours", 7: "7 days", 30: "30 days" };

const took = (run: AdminSyncRun) =>
  run.finishedAt ? formatDuration(Date.parse(run.finishedAt) - Date.parse(run.startedAt)) : "Still running";
const JobStatus = ({ run }: { run: AdminSyncRun }) => {
  const { tone, label } = runState(run);
  return (
    <Status tone={tone} quiet={isFine(run)}>
      {label}
    </Status>
  );
};

/**
 * Everything the worker does: its week with Run now on every duty, how the jobs without one last went, and the history
 * of every run, where a run opens with its error and the counts the next one is checked against.
 */
export function JobsView() {
  const pipeline = usePipeline();
  const [days, setDays] = useState<(typeof ADMIN_TIMELINE_DAYS)[number]>(ADMIN_TIMELINE_DAYS[1]);
  const { lanes, error } = useLanes(days, pipeline);
  const problem = pipeline.error ?? error;

  const { id } = useParams();
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const openId = id ? Number(id) : null;
  const filters = params.size > 0 ? `?${params}` : "";

  return (
    <ConsolePage
      title="Jobs"
      record={openId !== null}
      tools={
        <SegmentedControl
          label="Window"
          options={ADMIN_TIMELINE_DAYS.map((d) => ({ value: d, label: WINDOW_LABEL[d] }))}
          value={days}
          onChange={setDays}
        />
      }
    >
      {/* The open run stands beside the whole screen: it is as often opened from the timeline as from the history. */}
      <ListAndSheet
        split="narrow"
        list={
          <div className="flex min-w-0 flex-col gap-3 sm:gap-4">
            <Board label="Timeline">
              {problem && <ErrorText>{problem.message}</ErrorText>}
              <Timeline
                lanes={lanes}
                days={days}
                now={pipeline.now}
                action={(lane) =>
                  lane.off || lane.running ? null : <RunNow duty={lane.duty} asked={lane.asked !== null} strong={lane.late !== null} />
                }
              />
              <TimelineKey />
            </Board>
            <OtherJobs pipeline={pipeline} short={openId !== null} />
            <History openId={openId} onOpen={(run) => void navigate(`/sync-runs/${run}/show${filters}`)} />
          </div>
        }
        sheet={
          openId !== null && <RunSheet key={openId} id={openId} pipeline={pipeline} onClose={() => void navigate(`/sync-runs${filters}`)} />
        }
      />
    </ConsolePage>
  );
}

/** The syncs and the steps a collation runs, each by how its last run went. */
function OtherJobs({ pipeline, short }: { pipeline: Pipeline; short: boolean }) {
  const byJob = new Map((pipeline.latest.data ?? []).map((run) => [run.job, run]));
  const runs = OTHER_JOBS.flatMap((job) => byJob.get(job) ?? []);
  const late = new Set<AdminSyncJob>(pipeline.alarms?.sync?.jobs);
  if (pipeline.latest.isPending) return <Skeleton className="h-40 w-full" role="status" aria-label="Loading the other jobs" />;
  return (
    <Board title="Jobs that run by themselves">
      <ul className={cn("grid gap-x-10", short ? "2xl:grid-cols-2" : "sm:grid-cols-2 xl:grid-cols-3")}>
        {runs.map((run) => {
          // How a run went wrong says more than that the next is late.
          const isLate = isFine(run) && late.has(run.job);
          const { tone, label } = isLate ? { tone: "warn" as const, label: "Late" } : runState(run);
          return (
            <li key={run.job} className="border-t border-seam">
              <Link to={`/sync-runs/${run.id}/show`} className={`${FOCUS_RING} flex min-h-11 items-center gap-3 text-sm sm:min-h-10`}>
                <span className="min-w-0 truncate font-semibold text-primary">{JOB_LABEL[run.job]}</span>
                <span className="ml-auto whitespace-nowrap text-muted-foreground">{ago(run.startedAt)}</span>
                <span className="flex w-28 shrink-0">
                  <Status tone={tone} quiet={isFine(run) && !isLate}>
                    {label}
                  </Status>
                </span>
              </Link>
            </li>
          );
        })}
      </ul>
    </Board>
  );
}

const COLUMNS: readonly Column<AdminSyncRun, never>[] = [
  {
    key: "job",
    label: "Job",
    render: (run) => (
      <Link to={`/sync-runs/${run.id}/show`} className={`${FOCUS_RING} font-semibold text-primary`}>
        {JOB_LABEL[run.job]}
      </Link>
    ),
  },
  { key: "result", label: "Result", render: (run) => <JobStatus run={run} /> },
  {
    key: "started",
    label: "Started",
    render: (run) => (
      <time dateTime={run.startedAt} className="whitespace-nowrap text-muted-foreground">
        {when(run.startedAt)}
      </time>
    ),
  },
  { key: "took", label: "Took", figure: true, render: took },
  { key: "read", label: "Read", figure: true, render: (run) => <span className="font-mono">{run.rowsRead.toLocaleString()}</span> },
  {
    key: "changed",
    label: "Changed",
    figure: true,
    render: (run) => <span className="font-mono">{run.rowsChanged.toLocaleString()}</span>,
  },
  {
    key: "error",
    label: "Error",
    render: (run) => <span className="line-clamp-1 max-w-80 break-all text-muted-foreground">{run.error}</span>,
  },
];
/** With a run open beside it, the history keeps what tells runs apart. */
const SHORT_COLUMNS = COLUMNS.slice(0, 4);

function History({ openId, onOpen }: { openId: number | null; onOpen: (id: number) => void }) {
  const [params, setParams] = useSearchParams();
  const job = ADMIN_SYNC_JOBS.find((j) => j === params.get("job")) ?? null;
  const status = ADMIN_SYNC_STATUSES.find((s) => s === params.get("status")) ?? null;
  const offset = Number(params.get("from") ?? 0) || 0;
  const list = { job, status, offset, limit: RUNS_PER_PAGE };
  const runs = useQuery({
    queryKey: [...SYNC_RUNS_QUERY, list],
    queryFn: () => adminApi.getSyncRuns(list),
    placeholderData: keepPreviousData,
    refetchInterval: (query) => (query.state.data?.runs.some((run) => isLive(run, query.state.dataUpdatedAt)) ? RUNNING_POLL_MS : false),
  });

  /** A filter starts from the first page; the address keeps it, so a filtered history can be linked to. */
  function change(next: Record<string, string>) {
    const all = new URLSearchParams(params);
    if (!("from" in next)) all.delete("from");
    for (const [key, value] of Object.entries(next)) {
      if (value) all.set(key, value);
      else all.delete(key);
    }
    setParams(all, { replace: true });
  }

  return (
    <Board
      flush
      title="Every run"
      tools={
        <>
          <Choice
            label="Job"
            value={job ?? ""}
            options={[
              { value: "", label: "Every job" },
              ...ADMIN_SYNC_JOBS.toSorted((a, b) => Number(ADMIN_RETIRED_SYNC_JOBS.has(a)) - Number(ADMIN_RETIRED_SYNC_JOBS.has(b))).map(
                (j) => ({ value: j as AdminSyncJob | "", label: JOB_LABEL[j] }),
              ),
            ]}
            onChange={(value) => change({ job: value })}
          />
          <Choice
            label="Result"
            value={status ?? ""}
            options={[
              { value: "", label: "Every result" },
              ...ADMIN_SYNC_STATUSES.map((s) => ({ value: s as AdminSyncStatus | "", label: STATUS_LABEL[s] })),
            ]}
            onChange={(value) => change({ status: value })}
          />
        </>
      }
    >
      {runs.isError && <ErrorText className="px-5 pb-4">{runs.error.message}</ErrorText>}
      {!runs.isError && (
        <ConsoleTable
          label="Runs"
          columns={openId === null ? COLUMNS : SHORT_COLUMNS}
          rows={runs.data?.runs ?? null}
          rowKey={(run) => run.id}
          openKey={openId}
          onOpen={(run) => onOpen(run.id)}
          busy={runs.isPlaceholderData}
          empty={<Nothing>No run matches. Pick another job or result.</Nothing>}
        />
      )}
      {runs.data && (
        <Pager
          offset={offset}
          limit={RUNS_PER_PAGE}
          total={runs.data.total}
          onOffset={(from) => change({ from: from ? String(from) : "" })}
        />
      )}
    </Board>
  );
}

function RunSheet({ id, pipeline, onClose }: { id: number; pipeline: Pipeline; onClose: () => void }) {
  const query = useQuery({
    queryKey: [...SYNC_RUNS_QUERY, "one", id],
    queryFn: () => adminApi.getSyncRun(id),
    refetchInterval: (q) => (q.state.data && isLive(q.state.data, q.state.dataUpdatedAt) ? RUNNING_POLL_MS : false),
  });
  const run = query.data;
  const duty = run ? dutyOfJob(run.job) : null;
  return (
    <RecordSheet label="Run" listName="Jobs" onClose={onClose}>
      {query.isError && <ErrorText>{query.error.message}</ErrorText>}
      {query.isPending && <Skeleton className="h-64 w-full" role="status" aria-label="Loading the run" />}
      {run && (
        <div className="flex flex-col gap-4">
          <div className="flex flex-col gap-1">
            <JobStatus run={run} />
            <h2 className={FOCAL_TITLE}>{JOB_LABEL[run.job]}</h2>
            <p className="text-sm text-muted-foreground">
              Run {run.id}, {when(run.startedAt)}
            </p>
          </div>
          {run.error && (
            <pre className="border border-destructive/40 bg-destructive/10 p-3 font-mono text-sm break-words whitespace-pre-wrap text-destructive">
              {run.error}
            </pre>
          )}
          {duty && !isFine(run) && pipeline.next?.duties[duty].kind !== "off" && (
            <div>
              <RunNow duty={duty} asked={askedAt(pipeline.schedule.data, duty) !== null} strong />
            </div>
          )}
          <Facts
            facts={[
              ["Took", took(run)],
              ["Finished", run.finishedAt ? when(run.finishedAt) : "Not yet"],
              (run.status === "running" || isStuck(run)) && ["Last heartbeat", ago(run.heartbeatAt)],
              [
                "Rows read",
                <span key="r" className="font-mono">
                  {run.rowsRead.toLocaleString()}
                </span>,
              ],
              [
                "Rows changed",
                <span key="c" className="font-mono">
                  {run.rowsChanged.toLocaleString()}
                </span>,
              ],
              [
                "Worker",
                <span key="w" className="font-mono text-sm break-all">
                  {run.workerId}
                </span>,
              ],
              run.sourceUri !== null && [
                "Source",
                <span key="s" className="font-mono text-sm break-all">
                  {run.sourceUri}
                </span>,
              ],
              run.sourceUpdatedAt !== null && ["Source updated", when(run.sourceUpdatedAt)],
            ]}
          />
          {run.metrics && <Metrics metrics={run.metrics} />}
        </div>
      )}
    </RecordSheet>
  );
}

/** What the run counted, which the next run of the job is checked against. Its shape differs per job: nested parts print as they are. */
function Metrics({ metrics }: { metrics: Record<string, unknown> }) {
  const entries = Object.entries(metrics);
  if (entries.length === 0) return null;
  return (
    <section aria-labelledby="run-metrics" className="flex flex-col gap-1">
      <h3 id="run-metrics" className={LABEL_TITLE}>
        What it counted
      </h3>
      <dl className="divide-y divide-seam">
        {entries.map(([key, value]) => (
          <div key={key} className="flex items-baseline justify-between gap-4 py-1.5 text-sm">
            <dt className="text-muted-foreground">{key}</dt>
            <dd className="min-w-0 text-right font-mono break-all whitespace-pre-wrap">
              {typeof value === "number" ? value.toLocaleString() : typeof value === "string" ? value : JSON.stringify(value, null, 1)}
            </dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
