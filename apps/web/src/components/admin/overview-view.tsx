"use client";

import { useState, type ReactNode } from "react";
import { useIsFetching, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { ChevronRight, ExternalLink, MessageSquare, RefreshCw } from "lucide-react";
import { cn } from "cn";
import { crawlDuty } from "@mtg/core/worker";
import { PLAYER_STEPS, type PlayerStep } from "@mtg/core/contract";
import {
  ADMIN_RETIRED_SYNC_JOBS,
  ADMIN_TREND_DAYS,
  type AdminReturnCohort,
  type AdminServiceHealth,
  type AdminSiteStats,
  type AdminStepCounts,
  type AdminTrendDay,
} from "@/lib/admin/types";
import { Button, buttonVariants } from "@/components/ui/button";
import { ErrorText } from "@/components/ui/error-text";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { Sheet } from "@/components/ui/sheet";
import { Skeleton } from "@/components/ui/skeleton";
import { Tip } from "@/components/ui/tip";
import { FOCAL_TITLE, FOCUS_RING, LABEL_TITLE, TIP_TEXT } from "@/lib/constants";
import { adminApi } from "./api";
import { BuyPresses } from "./buy-presses";
import { Board } from "./console/board";
import { Bars, Columns } from "./console/charts";
import { ConsolePage } from "./console/page";
import { StatusIcon, type Tone } from "./console/status";
import { Timeline, TimelineKey } from "./console/timeline";
import { ago, capital, dailyWait, elapsed, inUnits, lastHourCount, percent, plural, sinceWithin, utcDay, when } from "./format";
import { DUTY_JOB, dutyLabel, dutyOfJob, JOB_LABEL, runTrouble, SOURCE_NAME } from "./jobs";
import { askedAt, crawlStuck, refusedJobs, useLanes, usePipeline, type Pipeline } from "./pipeline";
import { notALook } from "./one-look";
import { RunNow } from "./run-now";
import { SiteAlertControl } from "./site-alert-control";
import { p95InWords } from "./speed";
import { SwitchOn } from "./switch-on";

/** The day-by-day figures move slowly: kept for a few minutes rather than read on every visit. */
const TRENDS_STALE_MS = 5 * 60_000;
/** The window the overview's timeline draws, and the one its speed reading covers. */
const TIMELINE_DAYS = 7;
const SPEED_HOURS = 24;
/** The daily card sync's runs on GitHub, where one is started by hand. */
const SYNC_WORKFLOW_URL = "https://github.com/Planeswalker-Industries/mtg-deck-rec/actions/workflows/sync.yml";
const SITE_STATS_QUERY = ["admin", "site-stats"] as const;
/** Lines drawn on the sheet while what needs attention loads. */
const LOADING_NEEDS = 3;

/**
 * The console's front page. Paper holds the only thing on it that wants a hand: what is broken, late or waiting for an
 * answer, each with the way to deal with it. The boards around it say how the systems are, what the worker has done and
 * is about to do, and what players did.
 */
export function OverviewView() {
  const queries = useQueryClient();
  const fetching = useIsFetching() > 0;
  const pipeline = usePipeline();
  const lanes = useLanes(TIMELINE_DAYS, pipeline);
  const stats = useQuery({ queryKey: SITE_STATS_QUERY, queryFn: () => adminApi.getSiteStats() });
  const health = useQuery({ queryKey: ["admin", "health", SPEED_HOURS], queryFn: () => adminApi.getServiceHealth(SPEED_HOURS) });

  return (
    <ConsolePage
      title="Overview"
      tools={
        <>
          <SiteAlertControl />
          <Button
            type="button"
            variant="ghost"
            size="icon-lg"
            aria-label="Read everything again"
            title="Read everything again"
            onClick={() => void queries.invalidateQueries({ predicate: notALook })}
          >
            <RefreshCw aria-hidden className={cn(fetching && "animate-spin")} />
          </Button>
        </>
      }
    >
      <div className="grid min-w-0 gap-3 sm:gap-4 lg:grid-cols-[minmax(0,8fr)_minmax(0,5fr)]">
        <NeedsYou pipeline={pipeline} stats={stats.data} loading={stats.isPending} error={stats.error ?? pipeline.error} />
        <Systems pipeline={pipeline} health={health.data} error={health.error} />
      </div>
      <Board title="The worker's week" tools={<TimelineKey />}>
        {lanes.error && <ErrorText>{lanes.error.message}</ErrorText>}
        <Timeline lanes={lanes.lanes} days={TIMELINE_DAYS} now={pipeline.now} />
      </Board>
      <Players stats={stats.data} />
    </ConsolePage>
  );
}

/** One thing for a person to handle: how bad it is, what it is, and what to do about it. */
interface Need {
  key: string;
  tone: Tone | "inbox";
  text: string;
  detail?: ReactNode;
  action: ReactNode;
}

/** The way to the screen that deals with something, dressed as the row's button. */
const Go = ({ to, quiet = false, children }: { to: string; quiet?: boolean; children: ReactNode }) => (
  <Link to={to} className={buttonVariants({ variant: quiet ? "ghost" : "outline", size: "lg" })}>
    {children}
  </Link>
);

const COUNT_WORDS = [
  "Nothing",
  "One thing",
  "Two things",
  "Three things",
  "Four things",
  "Five things",
  "Six things",
  "Seven things",
  "Eight things",
  "Nine things",
];
const needsHeading = (count: number) =>
  `${COUNT_WORDS[count] ?? `${count} things`} ${count === 1 ? "needs" : count === 0 ? "needs" : "need"} you`;

/** A duty of the worker's, or a crawl, that is past its time. */
const lateNeed = (duty: string, since: string, asked: boolean): Need => ({
  key: `late-${duty}`,
  tone: "warn",
  text: `${dutyLabel(duty)} is ${elapsed(since)} late`,
  detail: asked ? "Asked for, waiting for the worker" : `Due ${when(since)}`,
  action: <RunNow duty={duty} asked={asked} strong />,
});

function useNeeds(pipeline: Pipeline, stats: AdminSiteStats | undefined): Need[] {
  // The one players run into most this hour; with none this hour, the newest.
  const leading = useQuery({
    queryKey: ["admin", "leading-error"],
    queryFn: () =>
      adminApi.getErrorTickets(
        { openOnly: true, level: null, source: null, area: null, muted: "hide", origin: "visitor", sort: "last_hour" },
        0,
      ),
    enabled: (stats?.openErrors ?? 0) > 0,
  });
  const { schedule, latest, sources, alarms, off, now } = pipeline;
  const refused = refusedJobs(off);
  const needs: Need[] = [];

  // A worker that is down is the cause: what it holds up is named in its row, not listed under it.
  const quietSince = alarms?.quietSince ?? null;
  if (alarms && quietSince !== null) {
    const held = [...alarms.duties.map((late) => late.duty), ...Object.keys(alarms.crawls).map(crawlDuty)].map(dutyLabel);
    needs.push({
      key: "worker",
      tone: "bad",
      text: `Worker has been quiet for ${inUnits(now - Date.parse(quietSince))}`,
      detail: held.length > 0 ? `Holding up: ${held.join(" · ")}` : `Last seen ${when(quietSince)}`,
      action: <Go to="/sync-runs">See jobs</Go>,
    });
  }

  if (stats?.openErrors) {
    const last = leading.data?.tickets[0];
    const open = plural(stats.openErrors, "open error");
    const failing = last?.lastHour
      ? `${last.area}: ${lastHourCount(last.lastHour)} ${last.lastHour === 1 ? "time" : "times"} in the last hour`
      : null;
    needs.push({
      key: "errors",
      tone: "bad",
      text: failing ?? open,
      ...(failing ? { detail: open } : {}),
      ...(last && !failing
        ? {
            detail: (
              <>
                Newest {ago(last.lastSeenAt)} in <span className="font-mono break-all">{last.area}</span>
              </>
            ),
          }
        : {}),
      action: <Go to="/errors">Open errors</Go>,
    });
  }
  for (const run of latest.data ?? []) {
    // A source that is off has its own row: its last run is the one that was refused, and another can't be asked for.
    if (ADMIN_RETIRED_SYNC_JOBS.has(run.job) || refused.has(run.job)) continue;
    const trouble = runTrouble(run);
    if (!trouble) continue;
    const duty = dutyOfJob(run.job);
    needs.push({
      key: `run-${run.job}`,
      tone: "bad",
      text: `${JOB_LABEL[run.job]} ${trouble}`,
      detail: `${capital(ago(run.startedAt))}${run.error ? `: ${run.error}` : ""}`,
      action: (
        <>
          <Go to={`/sync-runs/${run.id}/show`} quiet={duty !== null}>
            See the run
          </Go>
          {duty && <RunNow duty={duty} asked={askedAt(schedule.data, duty) !== null} strong />}
        </>
      ),
    });
  }
  for (const source of off) {
    needs.push({
      key: `off-${source.source}`,
      tone: "bad",
      text: `${SOURCE_NAME[source.source]} is switched off`,
      detail: source.reason,
      action: (
        <>
          <Go to="/crawls" quiet>
            See sources
          </Go>
          <SwitchOn off={source} now={now} />
        </>
      ),
    });
  }
  if (alarms?.sync) {
    const { since, jobs, all } = alarms.sync;
    needs.push({
      key: "sync",
      tone: "warn",
      text: `${all ? "Daily card sync" : "Part of the daily card sync"} hasn't run for ${dailyWait(now - Date.parse(since))}`,
      detail: all ? `Last ran ${when(since)}` : jobs.map((job) => JOB_LABEL[job]).join(", "),
      action: (
        <>
          <Go to="/sync-runs" quiet>
            See jobs
          </Go>
          <a href={SYNC_WORKFLOW_URL} target="_blank" rel="noreferrer" className={buttonVariants({ variant: "outline", size: "lg" })}>
            <ExternalLink aria-hidden />
            GitHub
            <span className="sr-only">(opens in a new tab)</span>
          </a>
        </>
      ),
    });
  }
  for (const source of sources.data ?? []) {
    if (source.disabled) continue;
    const name = `${capital(source.source)} crawl`;
    const duty = crawlDuty(source.source);
    const asked = askedAt(schedule.data, duty) !== null;
    const late = quietSince === null && source.runningRunId === null ? alarms?.crawls[source.source] : undefined;
    if (crawlStuck(source, sources.dataUpdatedAt)) {
      needs.push({
        key: `stuck-${source.source}`,
        tone: "warn",
        text: `${name} is stuck`,
        detail: `Started ${ago(source.claimedAt)}`,
        action: <Go to="/crawls">See sources</Go>,
      });
    } else if (late) {
      needs.push(lateNeed(duty, late, asked));
    } else if (source.runningRunId === null && source.lastRun?.state === "failed") {
      needs.push({
        key: `crawl-${source.source}`,
        tone: "warn",
        text: `${name} failed`,
        detail: `${capital(ago(source.lastRun.startedAt))}${source.lastRun.error ? `: ${source.lastRun.error}` : ""}`,
        action: <RunNow duty={duty} asked={asked} strong />,
      });
    }
  }
  for (const { duty, since } of quietSince === null ? (alarms?.duties ?? []) : []) {
    if (needs.some((n) => n.key === `run-${DUTY_JOB[duty]}`)) continue;
    needs.push(lateNeed(duty, since, askedAt(schedule.data, duty) !== null));
  }
  if (stats?.openReports) {
    needs.push({
      key: "reports",
      tone: "inbox",
      text: `${plural(stats.openReports, "feedback report")} to answer`,
      action: <Go to="/reports">Read reports</Go>,
    });
  }
  return needs;
}

function NeedsYou({
  pipeline,
  stats,
  loading,
  error,
}: {
  pipeline: Pipeline;
  stats: AdminSiteStats | undefined;
  loading: boolean;
  error: Error | null;
}) {
  const needs = useNeeds(pipeline, stats);
  const waiting = loading || pipeline.loading;
  return (
    <Sheet padding="page" inset aria-labelledby="needs-you" className="paper flex flex-col gap-2">
      {waiting && needs.length === 0 && !error ? (
        <div role="status" aria-label="Loading what needs attention" className="flex flex-col gap-3">
          <Skeleton className="h-9 w-64" />
          {Array.from({ length: LOADING_NEEDS }, (_, i) => (
            <Skeleton key={i} className="h-11 w-full" />
          ))}
        </div>
      ) : (
        <h2 id="needs-you" className={FOCAL_TITLE}>
          {error && needs.length === 0 ? "Not everything could be read" : needsHeading(needs.length)}
        </h2>
      )}
      {error && <ErrorText>{error.message}</ErrorText>}
      {!waiting && !error && needs.length === 0 && <p>No errors, no failed or late jobs, and no reports waiting.</p>}
      {needs.length > 0 && (
        <ul className="divide-y divide-seam border-t border-seam">
          {needs.map((need) => (
            <li key={need.key} className="flex min-h-15 flex-wrap items-center gap-x-3 gap-y-1 py-2">
              {need.tone === "inbox" ? <MessageSquare aria-hidden className="size-5 shrink-0" /> : <StatusIcon tone={need.tone} />}
              <div className="min-w-0 flex-1 basis-40">
                <p className="font-semibold break-words">{need.text}</p>
                {need.detail && <p className="line-clamp-2 text-sm break-words text-muted-foreground">{need.detail}</p>}
              </div>
              <div className="ml-auto flex items-center gap-1">{need.action}</div>
            </li>
          ))}
        </ul>
      )}
    </Sheet>
  );
}

function Systems({ pipeline, health, error }: { pipeline: Pipeline; health: AdminServiceHealth | undefined; error: Error | null }) {
  const { alarms, sources, latest, off } = pipeline;
  const rows: { label: string; to: string; tone: Tone; reading: string }[] = [];
  if (health) {
    const { searchApi, queue, index } = health;
    rows.push({
      label: "Search",
      to: "/health",
      tone: !searchApi.configured ? "off" : searchApi.ok ? "ok" : "bad",
      reading: !searchApi.configured ? "Not set up here" : searchApi.ok ? `Answers in ${searchApi.ms} ms` : "Not answering",
    });
    rows.push({
      label: "Search index",
      to: "/health",
      tone: index === null ? "off" : queue.pending > 0 ? "warn" : "ok",
      reading: index === null ? "Not counted yet" : queue.pending > 0 ? `${queue.pending.toLocaleString()} waiting` : "Up to date",
    });
  }
  if (alarms && alarms.quietSince !== null) {
    rows.push({ label: "Worker", to: "/sync-runs", tone: "bad", reading: "Down" });
  } else if (alarms && latest.data) {
    const late = alarms.duties.length;
    const refused = refusedJobs(off);
    const failed = latest.data.filter(
      (run) => !ADMIN_RETIRED_SYNC_JOBS.has(run.job) && !refused.has(run.job) && runTrouble(run) !== null,
    ).length;
    rows.push({
      label: "Worker",
      to: "/sync-runs",
      tone: failed > 0 ? "bad" : late > 0 ? "warn" : "ok",
      reading: failed > 0 ? `${failed} failed${late > 0 ? `, ${late} late` : ""}` : late > 0 ? `${late} late` : "On schedule",
    });
  }
  for (const source of sources.data ?? []) {
    const stuck = crawlStuck(source, sources.dataUpdatedAt);
    const running = source.runningRunId !== null && !stuck;
    const late = running ? undefined : alarms?.crawls[source.source];
    rows.push({
      label: `${capital(source.source)} crawl`,
      to: "/crawls",
      tone: source.disabled ? "bad" : stuck || late || source.lastRun?.state === "failed" ? "warn" : running ? "live" : "ok",
      reading: source.disabled
        ? "Switched off"
        : stuck
          ? `Stuck for ${elapsed(source.claimedAt!)}`
          : late
            ? `${elapsed(late)} late`
            : running
              ? `${plural(source.lastRun?.commandersVisited ?? 0, "commander")} in`
              : source.lastRun
                ? `Last ran ${ago(source.lastRun.startedAt)}`
                : "Never run",
    });
  }
  if (health) {
    const slowest = health.latency.toSorted((a, b) => b.p95Ms - a.p95Ms)[0];
    const gaveUp = health.latency.reduce((sum, r) => sum + r.gaveUp, 0);
    const retried = health.latency.reduce((sum, r) => sum + r.failures, 0) - gaveUp;
    rows.push({
      label: "Recommendations",
      to: "/health",
      tone: !slowest ? "off" : gaveUp > 0 ? "bad" : "ok",
      reading: !slowest
        ? "No requests today"
        : gaveUp > 0
          ? `${gaveUp.toLocaleString()} failed today`
          : retried > 0
            ? `${retried.toLocaleString()} retried today`
            : `Slowest: ${slowest.route}, ${p95InWords(slowest.p95Ms, health.latencyBucketsMs)}`,
    });
  }

  return (
    <Board title="Systems">
      {error && <ErrorText>{error.message}</ErrorText>}
      {!health && !error && <Skeleton className="h-48 w-full" role="status" aria-label="Loading the systems" />}
      <ul className="flex flex-1 flex-col divide-y divide-seam border-t border-seam">
        {rows.map((row) => (
          <li key={row.label} className="flex flex-1">
            <Link to={row.to} className={cn(FOCUS_RING, "group flex min-h-11 flex-1 items-center gap-3 focus-visible:-outline-offset-2")}>
              <StatusIcon tone={row.tone} />
              <span className="font-semibold">{row.label}</span>
              <span
                className={cn(
                  "ml-auto text-right text-sm",
                  row.tone === "bad"
                    ? "font-semibold text-destructive"
                    : row.tone === "warn"
                      ? "font-semibold text-warning"
                      : "text-muted-foreground",
                )}
              >
                {row.reading}
              </span>
              <ChevronRight aria-hidden className="size-4 shrink-0 text-primary transition-transform group-hover:translate-x-0.5" />
            </Link>
          </li>
        ))}
      </ul>
    </Board>
  );
}

type Figure = "signups" | "decksSaved" | "journeys" | "accepted" | "returning";
const sum = (series: readonly AdminTrendDay[], key: keyof Omit<AdminTrendDay, "day">) => series.reduce((total, d) => total + d[key], 0);

/** What players did: pick a figure to see it day by day, beside how far visits got from a collection to a deck. */
function Players({ stats }: { stats: AdminSiteStats | undefined }) {
  const [days, setDays] = useState<(typeof ADMIN_TREND_DAYS)[number]>(ADMIN_TREND_DAYS[0]);
  const [figure, setFigure] = useState<Figure>("signups");
  const keep = { staleTime: TRENDS_STALE_MS, placeholderData: <T,>(was: T | undefined) => was };
  const trends = useQuery({ queryKey: ["admin", "trends", days, null], queryFn: () => adminApi.getTrends(days, null), ...keep });
  const steps = useQuery({ queryKey: ["admin", "steps", days], queryFn: () => adminApi.getStepCounts(days), ...keep });
  const weeks = useQuery({
    queryKey: ["admin", "weekly-builders"],
    queryFn: () => adminApi.getWeeklyBuilders(),
    staleTime: TRENDS_STALE_MS,
  });
  const series = trends.data?.series ?? null;
  const lastWeek = weeks.data?.at(-2);
  const taken = series ? sum(series, "accepted") : null;
  const decided = series && taken !== null ? taken + sum(series, "declined") : null;
  const recsSince = sinceWithin(trends.data?.recsSince, series?.[0]?.day);
  const stepsSince = sinceWithin(steps.data?.since, steps.data?.dates[0]);

  const figures: { key: Figure; label: string; value: string | null; note: string; chart: string }[] = [
    {
      key: "signups",
      label: "New accounts",
      value: series && sum(series, "signups").toLocaleString(),
      note: stats ? `${stats.users.total.toLocaleString()} in all` : "",
      chart: "New accounts a day",
    },
    {
      key: "decksSaved",
      label: "Decks saved",
      value: series && sum(series, "decksSaved").toLocaleString(),
      note: stats ? `${stats.decks.total.toLocaleString()} in all` : "",
      chart: "Decks saved a day",
    },
    {
      key: "journeys",
      label: "Journeys",
      value: series && sum(series, "journeys").toLocaleString(),
      note: stats ? `${stats.journeys.total.toLocaleString()} in all` : "",
      chart: "Journeys started a day",
    },
    {
      key: "accepted",
      label: "Suggestions taken",
      value: taken === null ? null : taken.toLocaleString(),
      note:
        decided === null
          ? ""
          : [decided > 0 ? `${percent(taken! / decided)} of ${decided.toLocaleString()}` : "None answered", recsSince]
              .filter(Boolean)
              .join(", "),
      chart: "Suggestions taken a day",
    },
    {
      key: "returning",
      label: "Returning builders",
      value: lastWeek ? lastWeek.returning.toLocaleString() : null,
      note: lastWeek ? `of ${lastWeek.builders.toLocaleString()} last week` : weeks.isError ? "Not available" : "",
      chart: "Returning deck builders a week",
    },
  ];
  const chosen = figures.find((f) => f.key === figure)!;
  const points =
    figure === "returning"
      ? weeks.data?.map((w) => ({ label: `Week of ${utcDay(w.week)}`, value: w.returning }))
      : series?.map((d) => ({ label: utcDay(d.day), value: d[figure] }));
  const chartError = figure === "returning" ? weeks.error : trends.error;

  return (
    <Board flush label="Players">
      <div
        role="group"
        aria-label="Figure to chart"
        className="grid grid-cols-2 border-b border-(--wood-bar-rule) sm:grid-cols-3 xl:grid-cols-[repeat(5,minmax(0,1fr))_auto]"
      >
        {figures.map((f) => (
          <button
            key={f.key}
            type="button"
            aria-pressed={f.key === figure}
            aria-controls="players-chart"
            onClick={() => setFigure(f.key)}
            className={cn(
              FOCUS_RING,
              "relative flex min-w-0 flex-col items-start gap-0.5 border-r border-seam px-4 py-3 text-left transition-colors focus-visible:-outline-offset-4 sm:px-5",
              f.key === figure
                ? "bg-primary/10 after:absolute after:inset-x-0 after:bottom-0 after:h-0.75 after:bg-primary"
                : "hover:bg-primary/5",
            )}
          >
            <span className={cn("text-sm font-semibold", f.key !== figure && "text-primary")}>{f.label}</span>
            <span className="font-mono text-xl leading-tight">{f.value ?? <Skeleton className="my-1 h-6 w-16" />}</span>
            <span className="text-sm text-muted-foreground">{f.note || "\u00a0"}</span>
          </button>
        ))}
        <div className="flex items-center px-4 py-2 sm:px-5">
          <SegmentedControl
            label="Window"
            options={ADMIN_TREND_DAYS.map((d) => ({ value: d, label: `${d} days` }))}
            value={days}
            onChange={setDays}
          />
        </div>
      </div>
      <div className="grid min-w-0 gap-x-10 gap-y-8 p-4 sm:p-5 lg:grid-cols-[minmax(0,7fr)_minmax(0,5fr)]">
        <div id="players-chart" role="region" aria-live="polite" aria-label={chosen.chart} className="flex min-w-0 flex-col gap-3">
          <h2 className={LABEL_TITLE}>{chosen.chart}</h2>
          {chartError && <ErrorText>{chartError.message}</ErrorText>}
          {points ? <Columns key={figure} label={chosen.chart} points={points} /> : !chartError && <Skeleton className="h-44 w-full" />}
          {stats && (
            <p className="text-sm text-muted-foreground">
              {plural(stats.collections, "account")} with a collection, {plural(stats.importsLast7d, "import")} this week.
            </p>
          )}
        </div>
        <div className="flex min-w-0 flex-col gap-3">
          <h2 className={LABEL_TITLE}>
            <Tip
              className={TIP_TEXT}
              content="Visits that reached each step in this window, each step counted on its own: not one group followed from step to step."
            >
              From collection to deck
            </Tip>
            {stepsSince && <span className="ml-2 text-sm font-normal text-muted-foreground">{stepsSince}</span>}
          </h2>
          {steps.isError && <ErrorText>{steps.error.message}</ErrorText>}
          {steps.isPending && <Skeleton className="h-64 w-full" />}
          {steps.data && <Steps data={steps.data} />}
          <BuyPresses days={days} />
        </div>
        {steps.data && <CameBack returns={steps.data.returns} />}
      </div>
    </Board>
  );
}

/** Each step's name, and whether a pick from Discover can lead to it, so its share from there means something. */
const STEPS: Record<PlayerStep, { label: string; fromDiscover: boolean }> = {
  discover_opened: { label: "Opened Discover", fromDiscover: false },
  import_started: { label: "Started an import", fromDiscover: true },
  import_succeeded: { label: "Imported a collection", fromDiscover: true },
  matches_viewed: { label: "Saw commander matches", fromDiscover: false },
  commander_selected: { label: "Picked a commander", fromDiscover: true },
  build_finished: { label: "Finished a build", fromDiscover: true },
  deck_saved: { label: "Saved a deck", fromDiscover: true },
  collection_returned: { label: "Came back to a browser collection", fromDiscover: false },
};

function Steps({ data }: { data: AdminStepCounts }) {
  const rows = PLAYER_STEPS.map((step) => {
    const of = data.rows.filter((row) => row.step === step);
    const count = (some: (row: (typeof of)[number]) => boolean) => of.filter(some).reduce((n, row) => n + row.sessions, 0);
    const value = count(() => true);
    const notes = [`${count((r) => r.signedIn).toLocaleString()} signed in`];
    if (STEPS[step].fromDiscover) notes.push(`${count((r) => r.fromDiscovery).toLocaleString()} from Discover`);
    return { label: STEPS[step].label, value, ...(value > 0 ? { note: notes.join(", ") } : {}) };
  });
  return <Bars label="Visits that reached each step" rows={rows} />;
}

const GROUPS: { group: AdminReturnCohort["group"]; label: string }[] = [
  { group: "imported", label: "Imported a collection" },
  { group: "saved", label: "Saved a deck" },
  { group: "both", label: "Did both" },
];
/** The waits the signed-in figures are kept for, in days (`admin_step_counts`). */
const RETURN_WAIT_DAYS = [7, 30] as const;

function CameBack({ returns }: { returns: AdminStepCounts["returns"] }) {
  const cell = (group: AdminReturnCohort["group"], afterDays: number) => {
    const found = returns.signedIn.find((c) => c.group === group && c.afterDays === afterDays);
    if (!found || found.cohort === 0) return <span className="text-muted-foreground">None yet</span>;
    return (
      <>
        <span className="font-mono">{percent(found.returned / found.cohort)}</span>{" "}
        <span className="text-muted-foreground">
          {found.returned.toLocaleString()} of {found.cohort.toLocaleString()}
        </span>
      </>
    );
  };
  return (
    <div className="flex min-w-0 flex-col gap-2 border-t border-seam pt-4 lg:col-span-2">
      <h2 className={LABEL_TITLE}>
        <Tip
          className={TIP_TEXT}
          content="Accounts seen again at least that long after their first import or saved deck (both: the later of the two). Cards added by hand and deleted decks aren't counted."
        >
          Players who came back, last {returns.windowDays} days
        </Tip>
      </h2>
      <div className="grid gap-x-10 gap-y-4 lg:grid-cols-[minmax(0,7fr)_minmax(0,5fr)]">
        <table className="w-full text-left text-sm">
          <thead className="text-muted-foreground">
            <tr className="border-b border-seam">
              <th className="py-1.5 font-normal">Accounts that</th>
              {RETURN_WAIT_DAYS.map((wait) => (
                <th key={wait} className="py-1.5 text-right font-normal">
                  After {wait} days
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-seam">
            {GROUPS.map(({ group, label }) => (
              <tr key={group}>
                <th scope="row" className="py-1.5 font-normal">
                  {label}
                </th>
                {RETURN_WAIT_DAYS.map((wait) => (
                  <td key={wait} className="py-1.5 text-right">
                    {cell(group, wait)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
        <p className="text-sm text-muted-foreground">
          Signed out, within 7 days:{" "}
          <Tip
            className={cn(TIP_TEXT, "text-foreground")}
            content="Browser collections used on a later day, beside signed-out imports: two counts, not one group, so no rate. A browser keeps a collection 7 days, and signing in first takes a visit out of the count."
          >
            {plural(returns.signedOut.returned, "return")}, {plural(returns.signedOut.imported, "import")}
          </Tip>
        </p>
      </div>
    </div>
  );
}
