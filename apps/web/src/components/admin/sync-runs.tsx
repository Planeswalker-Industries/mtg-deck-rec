"use client";

import { Box, Card, CardContent, Typography } from "@mui/material";
import {
  Datagrid,
  DateField,
  FunctionField,
  Labeled,
  List,
  Link,
  NumberField,
  SelectInput,
  Show,
  SimpleShowLayout,
  TextField,
  TopToolbar,
  useDataProvider,
  useRecordContext,
} from "react-admin";
import { useQuery } from "@tanstack/react-query";
import { Ban, CircleCheck, CircleX, TriangleAlert, type LucideIcon } from "lucide-react";
import { ErrorText } from "@/components/ui/error-text";
import { Skeleton } from "@/components/ui/skeleton";
import type { AdminDataProvider } from "./data-provider";
import {
  ADMIN_RETIRED_SYNC_JOBS,
  ADMIN_SYNC_JOBS,
  ADMIN_SYNC_STATUSES,
  type AdminSyncJob,
  type AdminSyncRun,
  type AdminSyncStatus,
} from "@/lib/admin/types";
import { Pill, type PillTone } from "./pill";
import { ADMIN_TOKENS } from "./theme";
import { COMPACT_DATE_TIME, tabular } from "./format";

/**
 * What the worker did and when: every Scryfall, Tagger and corpus run, newest first, with its row counts, the metrics
 * the next run's sanity gate compares against, and the error when it failed. Read-only — runs are the worker's
 * own record.
 */

export const JOB_LABEL: Record<AdminSyncJob, string> = {
  scryfall_catalog: "Scryfall catalog",
  scryfall_printings: "Scryfall printings",
  oracle_tags: "Tagger tags",
  corpus_aggregate: "Deck corpus",
  archidekt_crawl: "Archidekt crawl",
  precon_import: "Precon import",
  vote_aggregate: "Vote aggregate",
  edhrec_stats: "EDHREC import (retired)",
  spellbook_combos: "Spellbook combos",
  corpus_collate: "Corpus collation",
  edhrec_pages: "EDHREC pages",
  precompute_commanders: "Commander stats",
  precompute_baseline: "Nightly baseline",
  precompute_scores: "Commander scores",
  precompute_substitutes: "Card substitutes",
  precompute_roles: "Card roles",
  precompute_combos: "Combo pieces",
  precompute_pairs: "Card pairs",
  precompute_global_pairs: "Card pairs (all decks)",
  topdeck_entries: "TopDeck tournaments",
  precompute_ease: "EASE models",
  precompute_grade: "Card grade inputs",
  manapool_prices: "Mana Pool prices",
  cardkingdom_prices: "Card Kingdom prices",
};

const STATUS_LABEL: Record<AdminSyncStatus, string> = {
  running: "Running",
  succeeded: "Succeeded",
  skipped_unchanged: "Unchanged",
  failed: "Failed",
  failed_sanity: "Failed sanity check",
  abandoned: "Abandoned",
};

/** Trouble is rose, health is jade, a run cut short is violet ("look closer"), and "nothing to do" stays quiet. */
const STATUS_TONE: Record<AdminSyncStatus, PillTone> = {
  running: "ink",
  succeeded: "add",
  skipped_unchanged: "muted",
  failed: "cut",
  failed_sanity: "cut",
  abandoned: "replace",
};

/** Every status colour comes with an icon; ink ("running") and muted ("unchanged") are not status colours. */
const STATUS_ICON: Partial<Record<AdminSyncStatus, LucideIcon>> = {
  succeeded: CircleCheck,
  failed: CircleX,
  failed_sanity: CircleX,
  abandoned: Ban,
};

/** The worker heartbeats every few minutes while a job runs; half an hour without one means its process is gone. */
const STUCK_AFTER_MS = 30 * 60 * 1000;

const MS_PER_SECOND = 1000;
const SECONDS_PER_MINUTE = 60;
const MINUTES_PER_HOUR = 60;

/** "42 s", "3 min 5 s", "1 h 12 min": a run's length at the precision a person reads it. */
export function formatDuration(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / MS_PER_SECOND));
  if (seconds < SECONDS_PER_MINUTE) return `${seconds} s`;
  const minutes = Math.floor(seconds / SECONDS_PER_MINUTE);
  if (minutes < MINUTES_PER_HOUR) return `${minutes} min ${seconds % SECONDS_PER_MINUTE} s`;
  return `${Math.floor(minutes / MINUTES_PER_HOUR)} h ${minutes % MINUTES_PER_HOUR} min`;
}

const runDuration = (run: AdminSyncRun) =>
  run.finishedAt ? formatDuration(Date.parse(run.finishedAt) - Date.parse(run.startedAt)) : "still running";

const syncRunFilters = [
  <SelectInput
    key="job"
    source="job"
    label="Job"
    choices={ADMIN_SYNC_JOBS.map((id) => ({ id, name: JOB_LABEL[id] }))}
    emptyText="Every job"
    alwaysOn
  />,
  <SelectInput
    key="status"
    source="status"
    label="Status"
    choices={ADMIN_SYNC_STATUSES.map((id) => ({ id, name: STATUS_LABEL[id] }))}
    emptyText="Every status"
    alwaysOn
  />,
];

/** A run that still says running but has stopped heartbeating: its worker died without closing it. */
export const isStuck = (run: AdminSyncRun) => run.status === "running" && Date.now() - Date.parse(run.heartbeatAt) > STUCK_AFTER_MS;

/**
 * A run that was really in flight when it was read (`readAt`, the query's dataUpdatedAt): running, and still
 * heartbeating then. What the screens poll for.
 */
export const isLive = (run: AdminSyncRun, readAt: number) =>
  run.status === "running" && readAt - Date.parse(run.heartbeatAt) <= STUCK_AFTER_MS;

export function RunStatusPill({ run }: { run: AdminSyncRun }) {
  if (isStuck(run)) {
    return (
      <Pill tone="cut">
        <TriangleAlert aria-hidden size={12} />
        Stuck
      </Pill>
    );
  }
  const Icon = STATUS_ICON[run.status];
  return (
    <Pill tone={STATUS_TONE[run.status]}>
      {Icon && <Icon aria-hidden size={12} />}
      {STATUS_LABEL[run.status]}
    </Pill>
  );
}

const StatusPill = () => {
  const run = useRecordContext<AdminSyncRun>();
  if (!run) return null;
  // A history of runs is mostly successes: those read quietly, in muted ink with their icon, so a failure stands out.
  if (run.status === "succeeded" && !isStuck(run)) {
    return (
      <Box component="span" sx={{ display: "inline-flex", alignItems: "center", gap: 0.75, color: ADMIN_TOKENS.mutedForeground }}>
        <CircleCheck aria-hidden size={14} />
        {STATUS_LABEL.succeeded}
      </Box>
    );
  }
  return <RunStatusPill run={run} />;
};

/** How far an error is shown in the list before it's cut off; the whole message is on the run's page. */
const ERROR_PREVIEW_CHARS = 80;

const ErrorPreview = () => {
  const run = useRecordContext<AdminSyncRun>();
  if (!run?.error) return <>—</>;
  return <>{run.error.length > ERROR_PREVIEW_CHARS ? `${run.error.slice(0, ERROR_PREVIEW_CHARS)}…` : run.error}</>;
};

/** How often the latest runs are read again while one of them is running. */
const RUNNING_POLL_MS = 10_000;

/** The query key of the latest-runs read, so a Run now or a poll can refresh it. */
export const LATEST_RUNS_QUERY = ["admin", "latest-sync-runs"] as const;

/** One job's newest run: three cells of the grid in LatestRuns, so every job's pill and date line up with the others'. */
function LatestRun({ run }: { run: AdminSyncRun }) {
  return (
    <Box sx={{ display: "contents" }}>
      <Link to={`/sync-runs/${run.id}/show`} sx={{ fontWeight: 600, alignSelf: "center", minWidth: 0 }}>
        {JOB_LABEL[run.job]}
      </Link>
      <Box sx={{ alignSelf: "center", justifySelf: "start", display: "flex" }}>
        {/* As on the admin home: a run that went fine says so quietly, so the one that didn't stands out. */}
        {run.status === "succeeded" && !isStuck(run) ? (
          <CircleCheck role="img" aria-label="Succeeded" size={16} color={ADMIN_TOKENS.mutedForeground} />
        ) : (
          <RunStatusPill run={run} />
        )}
      </Box>
      <Typography variant="body2" component="span" sx={{ color: ADMIN_TOKENS.mutedForeground, alignSelf: "center", whiteSpace: "nowrap" }}>
        {new Date(run.startedAt).toLocaleString(undefined, { dateStyle: "short", timeStyle: "short" })}
      </Typography>
    </Box>
  );
}

/**
 * Each job's newest run, a line per job: on the Sync runs screen and on the admin home's Worker section. One request
 * for every job; retired jobs are left out. `refetchInterval` lets the home poll while something is running.
 */
export function LatestRuns({ refetchInterval }: { refetchInterval?: number | false }) {
  const dataProvider = useDataProvider<AdminDataProvider>();
  const latest = useQuery({
    queryKey: LATEST_RUNS_QUERY,
    queryFn: () => dataProvider.getLatestSyncRuns(),
    // Told by the home, which watches more than runs; on its own, it polls while one of them is running (a stuck run
    // will never finish, so it doesn't count).
    refetchInterval:
      refetchInterval ?? ((query) => (query.state.data?.some((run) => isLive(run, query.state.dataUpdatedAt)) ? RUNNING_POLL_MS : false)),
  });
  if (latest.isError) return <ErrorText>{latest.error.message}</ErrorText>;
  if (!latest.data) return <Skeleton className="h-24 w-full" />;
  const byJob = new Map(latest.data.map((run) => [run.job, run]));
  const runs = ADMIN_SYNC_JOBS.filter((job) => !ADMIN_RETIRED_SYNC_JOBS.has(job)).flatMap((job) => byJob.get(job) ?? []);
  if (runs.length === 0) return <Typography variant="body2">No job has run yet.</Typography>;
  return (
    // Job, status and date as columns, twice across on a wide screen; the date column takes what is left.
    <Box
      sx={{
        display: "grid",
        columnGap: 1.5,
        rowGap: 1,
        gridTemplateColumns: { xs: "auto auto 1fr", md: "auto auto 1fr auto auto 1fr" },
      }}
    >
      {runs.map((run) => (
        <LatestRun key={run.job} run={run} />
      ))}
    </Box>
  );
}

/** At a glance: how each job's last run went, above the full history. */
function LatestRunsCard() {
  return (
    <Card sx={{ mt: 2 }}>
      <CardContent>
        <Typography variant="h6" component="h2" sx={{ mb: 1.5 }}>
          Latest run of each job
        </Typography>
        <LatestRuns />
      </CardContent>
    </Card>
  );
}

export const SyncRunList = () => (
  <>
    <LatestRunsCard />
    <List
      filters={syncRunFilters}
      sort={{ field: "startedAt", order: "DESC" }}
      perPage={25}
      actions={<TopToolbar />}
      empty={false}
      title="Sync runs"
    >
      <Datagrid rowClick="show" bulkActionButtons={false}>
        <FunctionField label="Job" render={(run: AdminSyncRun) => JOB_LABEL[run.job]} sortable={false} />
        <FunctionField label="Status" render={() => <StatusPill />} sortable={false} />
        <DateField source="startedAt" label="Started" showTime {...COMPACT_DATE_TIME} />
        <FunctionField label="Took" render={runDuration} sortable={false} />
        <NumberField source="rowsRead" label="Read" sortable={false} {...tabular} />
        <NumberField source="rowsChanged" label="Changed" sortable={false} {...tabular} />
        <FunctionField label="Error" render={() => <ErrorPreview />} sortable={false} />
      </Datagrid>
    </List>
  </>
);

const SyncRunTitle = () => {
  const run = useRecordContext<AdminSyncRun>();
  return <span>{run ? `${JOB_LABEL[run.job]} run ${run.id}` : "Sync run"}</span>;
};

/** Metrics as indented JSON: their shape differs per job, and they are read to compare against the next run. */
const Metrics = () => {
  const run = useRecordContext<AdminSyncRun>();
  if (!run?.metrics) return <>—</>;
  return (
    <Box
      component="pre"
      sx={{ m: 0, p: 1.5, borderRadius: 1, border: `1px solid ${ADMIN_TOKENS.seam}`, overflowX: "auto", fontSize: "0.8125rem" }}
    >
      {JSON.stringify(run.metrics, null, 2)}
    </Box>
  );
};

const FullError = () => {
  const run = useRecordContext<AdminSyncRun>();
  if (!run?.error) return <>—</>;
  return (
    <Box component="pre" sx={{ m: 0, whiteSpace: "pre-wrap", wordBreak: "break-word", color: ADMIN_TOKENS.cut, fontSize: "0.8125rem" }}>
      {run.error}
    </Box>
  );
};

export const SyncRunShow = () => (
  <Show title={<SyncRunTitle />}>
    <SimpleShowLayout>
      <FunctionField label="Job" render={(run: AdminSyncRun) => JOB_LABEL[run.job]} />
      <FunctionField label="Status" render={() => <StatusPill />} />
      <DateField source="startedAt" label="Started" showTime />
      <DateField source="finishedAt" label="Finished" showTime emptyText="not yet" />
      <FunctionField label="Took" render={runDuration} />
      <DateField source="heartbeatAt" label="Last heartbeat" showTime />
      <NumberField source="rowsRead" label="Rows read" {...tabular} />
      <NumberField source="rowsChanged" label="Rows changed" {...tabular} />
      <Labeled label="Error">
        <FullError />
      </Labeled>
      <Labeled label="Metrics">
        <Metrics />
      </Labeled>
      <TextField source="sourceUri" label="Source" emptyText="—" />
      <DateField source="sourceUpdatedAt" label="Source updated" showTime emptyText="—" />
      <TextField source="workerId" label="Worker" />
      <TextField source="id" label="Run id" />
    </SimpleShowLayout>
  </Show>
);
