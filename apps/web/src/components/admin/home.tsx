"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Title, useDataProvider } from "react-admin";
import { Link as RouterLink } from "react-router-dom";
import { Activity, Ban, CircleCheck, ChevronRight } from "lucide-react";
import { crawlDuty, crawlDutySource, nextWorkerRuns, type NextRun, type WorkerDuty } from "@mtg/core/worker";
import {
  ADMIN_TREND_DAYS,
  type AdminCrawlSource,
  type AdminSiteStats,
  type AdminTopdeckOverview,
  type AdminTrendDay,
  type AdminTrends,
  type AdminWindowedCount,
  type AdminWorkerSchedule,
} from "@/lib/admin/types";
import { TOGGLE_OFF, TOGGLE_ON } from "@/lib/constants";
import { cn } from "cn";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { ErrorText } from "@/components/ui/error-text";
import { Skeleton } from "@/components/ui/skeleton";
import { crawlProgressLine } from "./crawls-view";
import { ago } from "./format";
import type { AdminDataProvider } from "./data-provider";
import { Pill } from "./pill";
import { LATEST_RUNS_QUERY, LatestRuns, isLive } from "./sync-runs";
import { Funnel, Sparkline } from "./trend-charts";

/** Placeholder tiles while the site numbers load: one per stat. */
const SITE_STAT_COUNT = 6;
/** Placeholder rows while the worker's schedule loads: one per duty with a Run now. */
const WORKER_DUTY_COUNT = 6;

/** The worker's duties an admin can run now, named as the job list above them names their runs. */
const DUTY_LABEL: Record<WorkerDuty, string> = {
  collate: "Corpus collation",
  baseline: "Nightly baseline",
  scores: "Commander scores",
  global_pairs: "Card pairs (all decks)",
  edhrec: "EDHREC import",
  topdeck: "TopDeck sync",
};
const DUTY_ORDER: readonly WorkerDuty[] = ["collate", "baseline", "scores", "global_pairs", "edhrec", "topdeck"];

/**
 * How long Run now stays off after an ask. The worker takes an ask within seconds and its run then shows above; a
 * minute keeps a second tap (or a second admin's stale page) from queueing the same duty again behind it.
 */
const RUN_NOW_COOLDOWN_MS = 60_000;

/** What each run costs, said in the confirmation before the ask is sent. */
const DUTY_COST: Record<WorkerDuty, string> = {
  collate:
    "Collates new crawled decks into the corpus, then refreshes the commander stats, substitutes, roles, combos and card pairs that changed. Minutes.",
  baseline: "Rebuilds every card's baseline, then re-scores every commander. Several minutes.",
  scores: "Re-scores every commander with the current settings. Several minutes.",
  global_pairs: "Recounts the card pairs over every deck in the corpus. Runs beside the other duties, for a while.",
  edhrec: "Fetches every commander page from EDHREC again, at one request a second. Hours.",
  topdeck:
    "Fetches recent TopDeck.gg tournaments again, paced inside TopDeck's API limit. Runs beside the other duties, for minutes; new decks join the corpus at the next collation.",
};
const CRAWL_COST =
  "Starts a crawl run now, at one request a second, for up to six hours. A deploy to main stops it, and the day's scheduled run counts this one as the day's.";

/**
 * How often the home reads its worker and crawler panels again while something is in flight: a Run now waiting for the
 * worker, a job or crawl running. Quiet otherwise, and paused while the tab is hidden.
 */
const LIVE_POLL_MS = 10_000;
/**
 * A crawl claim older than this belongs to a crawler that died: the crawler's own stale-claim rule (fallbackStaleClaim
 * in services/search-api's crawl policy), two hours past a full six-hour run.
 */
const CRAWL_STALE_CLAIM_MS = 8 * 60 * 60_000;
const CRAWL_SOURCES_QUERY = ["admin", "crawl-sources"] as const;
const SITE_STATS_QUERY = ["admin", "site-stats"] as const;
const TRENDS_QUERY = ["admin", "trends"] as const;
/** The day-by-day series move once a day at most: kept for a few minutes rather than read on every visit. */
const TRENDS_STALE_MS = 5 * 60_000;

const NEXT_AT = new Intl.DateTimeFormat(undefined, { weekday: "short", hour: "numeric", minute: "2-digit" });
const SCHEDULE_QUERY = ["admin", "worker-schedule"] as const;
/** Placeholder rows while the crawl sources load: as many as there are crawl sources today. */
const CRAWL_SOURCE_COUNT = 2;

/** Every stat and crawl row is a whole-item link, at least 44 px tall on a phone. */
const ITEM_LINK =
  "group flex min-h-11 min-w-0 flex-col gap-0.5 rounded-md py-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary";
/** A crawl source's row: the parent grid's two columns (name, then state and details), the whole row one link. */
const CRAWL_ROW_LINK =
  "group col-span-2 grid min-h-11 grid-cols-subgrid gap-y-0.5 rounded-md py-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary";
const SECTION = "flex min-w-0 flex-col gap-3 border-t border-seam pt-4";
const TOPDECK_QUERY = ["admin", "topdeck"] as const;
/** Placeholder lines while the TopDeck panel loads: the state, the counts and the last fetch. */
const TOPDECK_LINE_COUNT = 3;
const SECTION_HEADING = "font-heading text-lg leading-none font-semibold";

/**
 * The admin area's front page: the site's numbers, the worker's jobs and the crawler, each linking on to the screen
 * with the detail. Everything is read live on every visit; the app bar's refresh button reads it all again.
 */
export function AdminHome() {
  const poll = useLivePoll();
  return (
    <div className="flex min-w-0 flex-col gap-4">
      <Title title="Home" />
      <SiteSection />
      {/* Each job's newest run, as the Sync runs screen shows it above the history. */}
      <section aria-labelledby="home-worker" className={SECTION}>
        <h2 id="home-worker" className={SECTION_HEADING}>
          Worker
        </h2>
        <LatestRuns refetchInterval={poll} />
        <WorkerSchedule poll={poll} />
      </section>
      <CrawlerSection poll={poll} />
      <TopdeckSection poll={poll} />
    </div>
  );
}

/**
 * Whether anything on the home is in flight, as a polling interval for its panels: LIVE_POLL_MS while a Run now waits
 * or a job, crawl or TopDeck fetch runs, false when all is quiet. A run left "running" by a worker that died (no
 * heartbeat for as long as the Sync runs screen calls stuck, a crawl claim the crawler itself would take for stale)
 * isn't in flight and doesn't keep the polling going. Reads the same cached queries the panels show, so it
 * adds no request of its own. When the last thing in flight settles, every panel is read once more so the finished
 * run shows at once rather than at the next manual refresh.
 */
function useLivePoll(): number | false {
  const dataProvider = useDataProvider<AdminDataProvider>();
  const queryClient = useQueryClient();
  const schedule = useQuery({ queryKey: SCHEDULE_QUERY, queryFn: () => dataProvider.getWorkerSchedule() });
  const sources = useQuery({ queryKey: CRAWL_SOURCES_QUERY, queryFn: () => dataProvider.getCrawlSources() });
  const latest = useQuery({ queryKey: LATEST_RUNS_QUERY, queryFn: () => dataProvider.getLatestSyncRuns() });
  const topdeck = useQuery({ queryKey: TOPDECK_QUERY, queryFn: () => dataProvider.getTopdeckOverview() });

  const live =
    (schedule.data?.waiting.length ?? 0) > 0 ||
    (sources.data ?? []).some(
      (source) =>
        source.runningRunId !== null &&
        (source.claimedAt === null || sources.dataUpdatedAt - Date.parse(source.claimedAt) < CRAWL_STALE_CLAIM_MS),
    ) ||
    (latest.data ?? []).some((run) => isLive(run, latest.dataUpdatedAt)) ||
    (topdeck.data?.lastRun?.status === "running" &&
      !(latest.data ?? []).some((run) => run.id === topdeck.data?.lastRun?.id && !isLive(run, latest.dataUpdatedAt)));

  const wasLive = useRef(live);
  useEffect(() => {
    if (wasLive.current && !live) {
      // Only the home's own reads: an account's decks or collection are audited looks and must not be read again.
      for (const queryKey of [SCHEDULE_QUERY, CRAWL_SOURCES_QUERY, LATEST_RUNS_QUERY, TOPDECK_QUERY, SITE_STATS_QUERY, TRENDS_QUERY]) {
        void queryClient.invalidateQueries({ queryKey });
      }
    }
    wasLive.current = live;
  }, [live, queryClient]);
  return live ? LIVE_POLL_MS : false;
}

const plusLine = (count: AdminWindowedCount) => `+${count.last24h.toLocaleString()} today · +${count.last7d.toLocaleString()} this week`;

function SiteSection() {
  const dataProvider = useDataProvider<AdminDataProvider>();
  const stats = useQuery({ queryKey: SITE_STATS_QUERY, queryFn: () => dataProvider.getSiteStats() });
  const [days, setDays] = useState<(typeof ADMIN_TREND_DAYS)[number]>(ADMIN_TREND_DAYS[0]);
  const trends = useQuery({
    queryKey: [...TRENDS_QUERY, days],
    queryFn: () => dataProvider.getTrends(days, null),
    staleTime: TRENDS_STALE_MS,
    placeholderData: (previous) => previous,
  });

  return (
    <section aria-labelledby="home-site" className="flex min-w-0 flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="home-site" className={SECTION_HEADING}>
          Site
        </h2>
        <div role="group" aria-label="Trend window" className="flex items-center gap-1 text-sm">
          <span className="mr-1 text-muted-foreground">Trends over</span>
          {ADMIN_TREND_DAYS.map((d) => (
            <button
              key={d}
              type="button"
              aria-pressed={days === d}
              onClick={() => setDays(d)}
              className={cn(
                "min-h-11 rounded-md px-3 text-sm transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary sm:min-h-9",
                days === d ? TOGGLE_ON : TOGGLE_OFF,
              )}
            >
              {d} days
            </button>
          ))}
        </div>
      </div>
      {stats.isError && <ErrorText>{stats.error.message}</ErrorText>}
      {trends.isError && <ErrorText>{trends.error.message}</ErrorText>}
      {stats.isPending && (
        <div className="grid grid-cols-2 gap-x-6 gap-y-3 sm:grid-cols-3" role="status" aria-label="Loading the site numbers">
          {Array.from({ length: SITE_STAT_COUNT }, (_, i) => (
            <Skeleton key={i} className="h-14 w-full" />
          ))}
        </div>
      )}
      {stats.data && <SiteStats stats={stats.data} series={trends.data?.series ?? null} />}
      {trends.data && <FunnelSection trends={trends.data} />}
    </section>
  );
}

/** One series of the trends, with the day labels it pairs with. */
function seriesOf(series: AdminTrendDay[] | null, key: keyof Omit<AdminTrendDay, "day">) {
  return series ? { days: series.map((d) => d.day), values: series.map((d) => d[key]) } : null;
}

function SiteStats({ stats, series }: { stats: AdminSiteStats; series: AdminTrendDay[] | null }) {
  return (
    <ul className="grid grid-cols-2 gap-x-6 gap-y-1 sm:grid-cols-3">
      <Stat
        label="Users"
        value={stats.users.total}
        detail={plusLine(stats.users)}
        to="/users"
        trend={seriesOf(series, "signups")}
        trendLabel="New accounts per day"
      />
      <Stat
        label="Decks saved"
        value={stats.decks.total}
        detail={`${stats.decks.public.toLocaleString()} public · ${plusLine(stats.decks)}`}
        trend={seriesOf(series, "decksSaved")}
        trendLabel="Decks saved per day"
      />
      <Stat
        label="Journeys started"
        value={stats.journeys.total}
        detail={`${stats.journeys.paste.toLocaleString()} pasted · ${stats.journeys.build.toLocaleString()} built · ${plusLine(stats.journeys)}`}
        trend={seriesOf(series, "journeys")}
        trendLabel="Journeys started per day"
      />
      <Stat label="Collections" value={stats.collections} detail={`${stats.importsLast7d.toLocaleString()} imports this week`} />
      <Stat label="Open reports" value={stats.openReports} to="/reports" />
      <Stat
        label="Open errors"
        value={stats.openErrors}
        to="/errors"
        detail="Line: new kinds of error per day"
        trend={seriesOf(series, "newErrors")}
        trendLabel="New kinds of error per day"
      />
    </ul>
  );
}

/**
 * Journey → suggestion taken → deck saved over the trend window. Each step is its own count (journeys are hourly
 * totals with nobody attached), so a share is a ratio of totals, and the note says so.
 */
function FunnelSection({ trends }: { trends: AdminTrends }) {
  return (
    <div className="flex min-w-0 flex-col gap-2 border-t border-seam pt-3">
      <h3 className="text-sm font-semibold">Last {trends.days} days, start to save</h3>
      <Funnel
        steps={[
          { label: "Journeys started", value: trends.funnel.journeys },
          { label: "Visitors who took a suggestion", value: trends.funnel.takers },
          { label: "Decks saved", value: trends.funnel.saves },
        ]}
      />
      <p className="text-xs text-muted-foreground">
        Each step is counted on its own, not followed per visitor: a share is one total over another. Days are UTC.
      </p>
    </div>
  );
}

/** Where a stat leads: a screen of the admin app (a react-router path under its /admin basename). */
type StatTarget = "/users" | "/reports" | "/errors";

function Stat({
  label,
  value,
  detail,
  to,
  trend,
  trendLabel,
}: {
  label: string;
  value: number;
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
      <span className="font-mono text-2xl leading-tight text-foreground">{value.toLocaleString()}</span>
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

function CrawlerSection({ poll }: { poll: number | false }) {
  const dataProvider = useDataProvider<AdminDataProvider>();
  const sources = useQuery({ queryKey: CRAWL_SOURCES_QUERY, queryFn: () => dataProvider.getCrawlSources(), refetchInterval: poll });
  const schedule = useQuery({ queryKey: SCHEDULE_QUERY, queryFn: () => dataProvider.getWorkerSchedule(), refetchInterval: poll });
  // As of the read, not the render: the app bar's refresh reads the schedule again and moves "now" with it.
  const next = schedule.data ? nextWorkerRuns(schedule.data, schedule.dataUpdatedAt).crawls : null;

  return (
    <section aria-labelledby="home-crawler" className={SECTION}>
      <h2 id="home-crawler" className={SECTION_HEADING}>
        Crawler
      </h2>
      {sources.isError && <ErrorText>{sources.error.message}</ErrorText>}
      {sources.isPending && (
        <div className="flex flex-col gap-2" role="status" aria-label="Loading the crawl sources">
          {Array.from({ length: CRAWL_SOURCE_COUNT }, (_, i) => (
            <Skeleton key={i} className="h-12 w-full" />
          ))}
        </div>
      )}
      {sources.data && (
        // One grid for every source, so the state pills and the lines under them start at the same edge.
        <ul className="grid grid-cols-[auto_1fr] gap-x-3">
          {sources.data.map((source) => (
            <CrawlSourceRow
              key={source.source}
              source={source}
              next={next?.[source.source] ?? null}
              waitingSince={waitingSince(schedule.data, crawlDuty(source.source))}
            />
          ))}
        </ul>
      )}
    </section>
  );
}

function CrawlState({ source, running }: { source: AdminCrawlSource; running: boolean }): ReactNode {
  if (source.disabled) {
    return (
      <Pill tone="cut">
        <Ban aria-hidden size={12} />
        Disabled
      </Pill>
    );
  }
  if (running) {
    return (
      <Pill tone="ink">
        <Activity aria-hidden size={12} />
        Running
      </Pill>
    );
  }
  return <Pill tone="muted">Idle</Pill>;
}

/** One source: its state, and either the live run's progress or how its last run ended. */
function CrawlSourceRow({ source, next, waitingSince }: { source: AdminCrawlSource; next: NextRun | null; waitingSince: string | null }) {
  const running = source.runningRunId !== null;
  const last = source.lastRun;
  // The overview's last run is the newest row; while a claim is held that is the run doing the work.
  const live = running && last?.id === source.runningRunId ? last : null;

  return (
    <li className="col-span-2 grid grid-cols-subgrid border-t border-seam first:border-t-0">
      <RouterLink to="/crawls" className={CRAWL_ROW_LINK}>
        <span className="flex items-center gap-0.5 self-center text-sm font-semibold text-primary capitalize">
          {source.source}
          <ChevronRight aria-hidden className="size-4 transition-transform group-hover:translate-x-0.5" />
        </span>
        <span className="self-center justify-self-start">
          <CrawlState source={source} running={running} />
        </span>
        {live && <span className="col-start-2 text-sm text-foreground">{crawlProgressLine(live)}</span>}
        {!live && last && (
          <span className="col-start-2 text-sm text-foreground">
            Last run {last.state}
            {last.finishedAt ? ` · finished ${ago(last.finishedAt)}` : ` · started ${ago(last.startedAt)}`}
            {` · ${last.decksWritten.toLocaleString()} decks written`}
          </span>
        )}
        {!live && !last && <span className="col-start-2 text-sm text-muted-foreground">Never run</span>}
        {source.disabled && source.disabledReason && (
          <span className="col-start-2 text-xs break-words text-muted-foreground">{source.disabledReason}</span>
        )}
        {!live && last?.error && <span className="col-start-2 text-xs break-words text-muted-foreground">{last.error}</span>}
      </RouterLink>
      {/* Outside the row's link: a button can't sit inside one. A running or switched-off source has nothing to start. */}
      {!source.disabled && !running && next && (
        <div className="col-start-2 pb-2">
          <RunNow duty={crawlDuty(source.source)} label={`${source.source} crawl`} next={next} waitingSince={waitingSince} />
        </div>
      )}
    </li>
  );
}

/** When the duty's run-now ask was made, while the worker hasn't taken it yet; null when nothing waits. */
function waitingSince(schedule: AdminWorkerSchedule | undefined, duty: string): string | null {
  return schedule?.waiting.find((ask) => ask.duty === duty)?.requestedAt ?? null;
}

function nextRunText(next: NextRun): string {
  switch (next.kind) {
    case "at":
      return `Next ${NEXT_AT.format(new Date(next.at))}`;
    case "due":
      return "Due now";
    case "every":
      return `Every ${next.minutes} min`;
    case "onChange":
      return "When the scoring settings change";
    case "off":
      return "Not scheduled";
  }
}

/**
 * The worker's own duties: when each runs next on its own, and a button to run it now. The worker takes an ask on its
 * next pass, a few seconds away; the run then shows in the job list above.
 */
function WorkerSchedule({ poll }: { poll: number | false }) {
  const dataProvider = useDataProvider<AdminDataProvider>();
  const schedule = useQuery({ queryKey: SCHEDULE_QUERY, queryFn: () => dataProvider.getWorkerSchedule(), refetchInterval: poll });
  // As of the read, not the render: the app bar's refresh reads the schedule again and moves "now" with it.
  const next = schedule.data ? nextWorkerRuns(schedule.data, schedule.dataUpdatedAt).duties : null;

  return (
    <div className="flex min-w-0 flex-col gap-2 border-t border-seam pt-3">
      <h3 className="text-sm font-semibold">Schedule</h3>
      {schedule.isError && <ErrorText>{schedule.error.message}</ErrorText>}
      {schedule.isPending && (
        <div className="flex flex-col gap-2" role="status" aria-label="Loading the worker's schedule">
          {Array.from({ length: WORKER_DUTY_COUNT }, (_, i) => (
            <Skeleton key={i} className="h-11 w-full" />
          ))}
        </div>
      )}
      {schedule.data && next && (
        <ul className="flex flex-col divide-y divide-seam">
          {DUTY_ORDER.map((duty) => (
            <li key={duty} className="flex min-w-0 flex-col gap-1 py-2">
              <span className="text-sm font-semibold">{DUTY_LABEL[duty]}</span>
              {/* As a switched-off crawl source: nothing to start until a person clears the block. */}
              {duty === "topdeck" && schedule.data.topdeck?.disabled ? (
                <span className="text-sm text-muted-foreground">Not scheduled: TopDeck is switched off</span>
              ) : (
                <RunNow duty={duty} label={DUTY_LABEL[duty]} next={next[duty]} waitingSince={waitingSince(schedule.data, duty)} />
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/**
 * A duty's next run, or the ask still waiting for the worker, beside the button that asks for a run now. The button
 * asks for a confirmation first, then stays off while the ask waits and for a minute after it was sent.
 */
function RunNow({ duty, label, next, waitingSince }: { duty: string; label: string; next: NextRun; waitingSince: string | null }) {
  const dataProvider = useDataProvider<AdminDataProvider>();
  const queryClient = useQueryClient();
  const [confirming, setConfirming] = useState(false);
  const [coolingDown, setCoolingDown] = useState(false);
  const ask = useMutation({
    mutationFn: () => dataProvider.requestWorkerRun(duty),
    onSuccess: () => {
      setCoolingDown(true);
      return queryClient.invalidateQueries({ queryKey: SCHEDULE_QUERY });
    },
  });

  useEffect(() => {
    if (!coolingDown) return;
    const timer = setTimeout(() => setCoolingDown(false), RUN_NOW_COOLDOWN_MS);
    return () => clearTimeout(timer);
  }, [coolingDown]);

  const waiting = waitingSince !== null;
  const off = waiting || coolingDown || ask.isPending;
  const crawlSource = crawlDutySource(duty);
  const cost = crawlSource === null ? DUTY_COST[duty as WorkerDuty] : CRAWL_COST;

  return (
    <div className="flex min-w-0 flex-col gap-1">
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-1">
        <span className="text-sm text-muted-foreground">
          {waiting ? `Asked ${ago(waitingSince)}, waiting for the worker` : nextRunText(next)}
        </span>
        <Button
          type="button"
          variant="outline"
          className="h-11 px-4 sm:h-9"
          disabled={off}
          onClick={() => setConfirming(true)}
          aria-label={`Run ${label} now`}
        >
          {waiting || coolingDown ? "Asked" : "Run now"}
        </Button>
      </div>
      {ask.isError && <ErrorText className="text-xs">{ask.error.message}</ErrorText>}
      <Dialog open={confirming} onOpenChange={setConfirming}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle className="capitalize">Run {label} now?</DialogTitle>
            <DialogDescription>{cost}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <DialogClose asChild>
              <Button type="button" variant="outline">
                Cancel
              </Button>
            </DialogClose>
            <Button
              type="button"
              disabled={off}
              onClick={() => {
                setConfirming(false);
                ask.mutate();
              }}
            >
              Run now
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

/**
 * TopDeck's tournament decks (T113): what the fetch holds and the switch that lets them reach recommendations. Off,
 * every stats job skips them, so they change nothing a visitor sees; on, the commanders they lead are recounted at the
 * worker's next collation pass. The switch asks for a confirmation either way.
 */
function TopdeckSection({ poll }: { poll: number | false }) {
  const dataProvider = useDataProvider<AdminDataProvider>();
  const queryClient = useQueryClient();
  const overview = useQuery({ queryKey: TOPDECK_QUERY, queryFn: () => dataProvider.getTopdeckOverview(), refetchInterval: poll });
  const [confirming, setConfirming] = useState(false);
  const toggle = useMutation({
    mutationFn: (counted: boolean) => dataProvider.setTopdeckCounted(counted),
    onSuccess: (next) => queryClient.setQueryData(TOPDECK_QUERY, next),
  });

  const data = overview.data;
  const turningOn = data ? !data.counted : false;

  return (
    <section aria-labelledby="home-topdeck" className={SECTION}>
      <h2 id="home-topdeck" className={SECTION_HEADING}>
        TopDeck
      </h2>
      {overview.isError && <ErrorText>{overview.error.message}</ErrorText>}
      {overview.isPending && (
        <div className="flex flex-col gap-2" role="status" aria-label="Loading TopDeck">
          {Array.from({ length: TOPDECK_LINE_COUNT }, (_, i) => (
            <Skeleton key={i} className="h-6 w-full" />
          ))}
        </div>
      )}
      {data && (
        <div className="flex min-w-0 flex-col gap-2">
          <div className="flex min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-2">
            <span className="flex items-center gap-2">
              <span className="text-sm font-semibold">Recommendations</span>
              <TopdeckState overview={data} />
            </span>
            <Button
              type="button"
              variant="outline"
              className="h-11 px-4 sm:h-9"
              disabled={toggle.isPending}
              onClick={() => setConfirming(true)}
            >
              {data.counted ? "Stop counting" : "Count in recommendations"}
            </Button>
          </div>
          <p className="text-sm text-foreground">
            {data.rawDecks.toLocaleString()} decks from {data.tournaments.toLocaleString()} tournaments ·{" "}
            {data.corpusDecks.toLocaleString()} in the corpus, {data.commanders.toLocaleString()} commanders
            {data.newestTournamentAt && ` · newest event ${ago(data.newestTournamentAt)}`}
          </p>
          <p className="text-sm text-muted-foreground">
            {data.lastRun
              ? `Last fetch ${data.lastRun.status.replace("_", " ")} · ${data.lastRun.finishedAt ? `finished ${ago(data.lastRun.finishedAt)}` : `started ${ago(data.lastRun.startedAt)}`} · ${data.lastRun.decksWritten.toLocaleString()} decks written`
              : "Never fetched"}
          </p>
          {data.unresolved > 0 && (
            <p className="text-sm text-muted-foreground">
              {data.unresolved.toLocaleString()} lists name a card the catalog doesn&apos;t know yet: kept as stored, read again after the
              next catalog update
            </p>
          )}
          {data.lastRun?.error && <p className="text-xs break-words text-muted-foreground">{data.lastRun.error}</p>}
          {data.disabledReason && (
            <p className="flex items-center gap-1 text-xs break-words text-muted-foreground">
              <Ban aria-hidden size={12} className="shrink-0 text-cut" />
              Fetch off: {data.disabledReason}
            </p>
          )}
          {toggle.isError && <ErrorText className="text-xs">{toggle.error.message}</ErrorText>}
          <Dialog open={confirming} onOpenChange={setConfirming}>
            <DialogContent>
              <DialogHeader>
                <DialogTitle>{turningOn ? "Count TopDeck decks?" : "Stop counting TopDeck decks?"}</DialogTitle>
                <DialogDescription>
                  {turningOn
                    ? `Recommendations for ${data.commanders.toLocaleString()} commanders will count ${data.corpusDecks.toLocaleString()} tournament decks in play rates and card pairs, from the worker's next collation (Run now under Corpus collation applies it sooner). Only after the evaluation passes them.`
                    : "Recommendations stop counting TopDeck decks from the worker's next collation. The decks stay stored."}
                </DialogDescription>
              </DialogHeader>
              <DialogFooter>
                <DialogClose asChild>
                  <Button type="button" variant="outline">
                    Cancel
                  </Button>
                </DialogClose>
                <Button
                  type="button"
                  disabled={toggle.isPending}
                  onClick={() => {
                    setConfirming(false);
                    toggle.mutate(turningOn);
                  }}
                >
                  {turningOn ? "Count them" : "Stop counting"}
                </Button>
              </DialogFooter>
            </DialogContent>
          </Dialog>
        </div>
      )}
    </section>
  );
}

function TopdeckState({ overview }: { overview: AdminTopdeckOverview }) {
  if (overview.counted) {
    return (
      <Pill tone="add">
        <CircleCheck aria-hidden size={12} />
        Counted
      </Pill>
    );
  }
  return <Pill tone="muted">Not counted</Pill>;
}
