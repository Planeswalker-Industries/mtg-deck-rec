"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Title, useDataProvider } from "react-admin";
import { Link as RouterLink } from "react-router-dom";
import { Activity, Ban, ChevronRight, CircleAlert, CircleCheck, CircleMinus, Inbox, TriangleAlert, type LucideIcon } from "lucide-react";
import { crawlDuty, crawlDutySource, nextWorkerRuns, type NextRun, type WorkerDuty } from "@mtg/core/worker";
import {
  ADMIN_RETIRED_SYNC_JOBS,
  ADMIN_SYNC_JOBS,
  ADMIN_TREND_DAYS,
  type AdminCrawlSource,
  type AdminSyncJob,
  type AdminSyncRun,
  type AdminSiteStats,
  type AdminTopdeckOverview,
  type AdminTrendDay,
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
import { ago, elapsed } from "./format";
import type { AdminDataProvider } from "./data-provider";
import { Pill } from "./pill";
import { JOB_LABEL, LATEST_RUNS_QUERY, RunStatusPill, isLive, isStuck } from "./sync-runs";
import { Sparkline } from "./trend-charts";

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
/** The sync job each duty records its runs as, so a duty's row shows its last run beside its next one. */
const DUTY_JOB: Record<WorkerDuty, AdminSyncJob> = {
  collate: "corpus_collate",
  baseline: "precompute_baseline",
  scores: "precompute_scores",
  global_pairs: "precompute_global_pairs",
  edhrec: "edhrec_pages",
  topdeck: "topdeck_entries",
};
/** The jobs with no Run now of their own (syncs, and the steps a collation runs), listed under the duties. */
const OTHER_JOBS = ADMIN_SYNC_JOBS.filter((job) => !ADMIN_RETIRED_SYNC_JOBS.has(job) && !Object.values(DUTY_JOB).includes(job));
/** A run that needs nobody: it did its work, or found nothing new to do. Every other run stays in view. */
const runIsFine = (run: AdminSyncRun) => run.status === "succeeded" || run.status === "skipped_unchanged";
/**
 * How long a due duty may wait before it reads as late. The worker takes one duty at a time, and a collation or a
 * baseline ahead of it takes minutes; an hour behind means the worker isn't reaching it.
 */
const OVERDUE_GRACE_MS = 60 * 60_000;
const RUN_STARTED_AT = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });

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
/** A Needs attention badge: icon, a few words, and (for a link) the chevron; 44 px tall on a phone. */
const BADGE = "inline-flex min-h-11 max-w-full items-center gap-1.5 rounded-full border px-3 text-sm font-semibold sm:min-h-8";
const BADGE_LINK =
  "group transition-colors hover:border-primary/60 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary";
/** The worker's table: job, last run, next run, Run now. Rows stack on a phone and line up as columns past it. */
const JOB_TABLE = "flex min-w-0 flex-col sm:grid sm:grid-cols-[minmax(0,14rem)_auto_1fr_auto] sm:gap-x-4";
/** A job's name, linking to its newest run: a 44 px target on a phone. */
const JOB_LINK =
  "inline-flex min-h-11 items-center text-primary underline decoration-primary/40 underline-offset-2 hover:decoration-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary sm:min-h-0";
const TOPDECK_QUERY = ["admin", "topdeck"] as const;
const SECTION_HEADING = "font-heading text-lg leading-none font-semibold";

/**
 * The admin area's front page: what needs a person first, then the site's numbers, the worker's jobs and the crawler,
 * each linking on to the screen with the detail. Everything is read live on every visit; the app bar's refresh button reads it all again.
 */
export function AdminHome() {
  const poll = useLivePoll();
  return (
    <div className="flex min-w-0 flex-col gap-4">
      <Title title="Home" />
      <NeedsAttention poll={poll} />
      <SiteSection />
      <WorkerSection poll={poll} />
      <SourcesSection poll={poll} />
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

/** One thing for a person to handle: how bad it is (with its icon), what it is, and the screen that handles it. */
interface Attention {
  key: string;
  level: "bad" | "warn" | "inbox";
  text: string;
  to?: string;
}

/**
 * Each level's badge: its icon (named for screen readers) and its tint. Problems are brick red and warnings amber, as
 * every status on the site; an inbox isn't a status, so it stays in ink on the seam's rim.
 */
const ATTENTION_LOOK: Record<Attention["level"], { Icon: LucideIcon; className: string; label: string }> = {
  bad: { Icon: CircleAlert, className: "border-destructive/45 bg-destructive/10 text-destructive", label: "Problem" },
  warn: { Icon: TriangleAlert, className: "border-warning/45 bg-warning/10 text-warning", label: "Warning" },
  inbox: { Icon: Inbox, className: "border-seam bg-transparent text-foreground", label: "Inbox" },
};

/** A crawl source's id as a name in a sentence ("archidekt" → "Archidekt"). */
const sourceName = (source: string) => source.charAt(0).toUpperCase() + source.slice(1);

const plural = (count: number, one: string, many = `${one}s`) => `${count.toLocaleString()} ${count === 1 ? one : many}`;

/** What a job's newest run needs said, when it needs anything. */
function runTrouble(run: AdminSyncRun): string | null {
  if (isStuck(run)) return "stuck";
  if (run.status === "failed") return `failed ${ago(run.startedAt)}`;
  if (run.status === "failed_sanity") return `failed its check ${ago(run.startedAt)}`;
  if (run.status === "abandoned") return `cut short ${ago(run.startedAt)}`;
  return null;
}

/**
 * The home's first section: everything that needs a person, from what the home reads anyway (the same cached
 * queries, no request of its own): open reports and errors, a job whose last run failed or stuck, a duty the worker
 * is late with, a crawl whose last run failed, TopDeck's fetch switched off. A line saying so when there is nothing.
 */
function NeedsAttention({ poll }: { poll: number | false }) {
  const dataProvider = useDataProvider<AdminDataProvider>();
  const stats = useQuery({ queryKey: SITE_STATS_QUERY, queryFn: () => dataProvider.getSiteStats() });
  const latest = useQuery({ queryKey: LATEST_RUNS_QUERY, queryFn: () => dataProvider.getLatestSyncRuns(), refetchInterval: poll });
  const schedule = useQuery({ queryKey: SCHEDULE_QUERY, queryFn: () => dataProvider.getWorkerSchedule(), refetchInterval: poll });
  const sources = useQuery({ queryKey: CRAWL_SOURCES_QUERY, queryFn: () => dataProvider.getCrawlSources(), refetchInterval: poll });
  const topdeck = useQuery({ queryKey: TOPDECK_QUERY, queryFn: () => dataProvider.getTopdeckOverview(), refetchInterval: poll });

  const loading = stats.isPending || latest.isPending || schedule.isPending || sources.isPending || topdeck.isPending;
  const items: Attention[] = [];
  if (stats.data?.openReports) {
    items.push({ key: "reports", level: "inbox", text: plural(stats.data.openReports, "open report"), to: "/reports" });
  }
  if (stats.data?.openErrors) {
    items.push({ key: "errors", level: "bad", text: plural(stats.data.openErrors, "open error"), to: "/errors" });
  }
  for (const run of latest.data ?? []) {
    if (ADMIN_RETIRED_SYNC_JOBS.has(run.job)) continue;
    const trouble = runTrouble(run);
    if (trouble)
      items.push({ key: `run-${run.job}`, level: "bad", text: `${JOB_LABEL[run.job]} ${trouble}`, to: `/sync-runs/${run.id}/show` });
  }
  if (schedule.data) {
    const next = nextWorkerRuns(schedule.data, schedule.dataUpdatedAt);
    for (const duty of DUTY_ORDER) {
      const late = overdueSince(next.duties[duty], schedule.dataUpdatedAt);
      if (late !== null && waitingSince(schedule.data, duty) === null) {
        items.push({ key: `late-${duty}`, level: "warn", text: `${DUTY_LABEL[duty]} overdue ${elapsed(late)}` });
      }
    }
  }
  for (const source of sources.data ?? []) {
    if (
      source.runningRunId !== null &&
      source.claimedAt !== null &&
      sources.dataUpdatedAt - Date.parse(source.claimedAt) > CRAWL_STALE_CLAIM_MS
    ) {
      items.push({
        key: `crawl-stale-${source.source}`,
        level: "warn",
        text: `${sourceName(source.source)} crawl stuck ${elapsed(source.claimedAt)}`,
        to: "/crawls",
      });
    }
    if (!source.disabled && source.runningRunId === null && source.lastRun?.state === "failed") {
      items.push({
        key: `crawl-${source.source}`,
        level: "warn",
        text: `${sourceName(source.source)} crawl failed ${ago(source.lastRun.startedAt)}`,
        to: "/crawls",
      });
    }
  }
  if (topdeck.data?.disabledReason) {
    // The reason is long; the TopDeck row under Deck sources carries it.
    items.push({ key: "topdeck", level: "bad", text: "TopDeck fetch off" });
  }

  return (
    // Badges, not a list of sentences: one glance says how many things want a person and how bad they are. The
    // heading is for screen readers; the badges speak for themselves.
    <section aria-labelledby="home-attention" className="min-w-0">
      <h2 id="home-attention" className="sr-only">
        Needs attention
      </h2>
      {loading && items.length === 0 && <Skeleton className="h-8 w-64" role="status" aria-label="Loading what needs attention" />}
      {(!loading || items.length > 0) && (
        <ul className="flex flex-wrap gap-2">
          {items.length === 0 && (
            <li className={cn(BADGE, "border-success/45 bg-success/10 text-success")}>
              <CircleCheck aria-hidden className="size-4 shrink-0" />
              All clear
            </li>
          )}
          {items.map((item) => {
            const { Icon, className, label } = ATTENTION_LOOK[item.level];
            const body = (
              <>
                <Icon role="img" aria-label={label} className="size-4 shrink-0" />
                <span className="min-w-0">{item.text}</span>
                {/* Espresso marks the badges that open something. */}
                {item.to && (
                  <ChevronRight
                    aria-hidden
                    className="-mr-1 size-4 shrink-0 text-primary transition-transform group-hover:translate-x-0.5"
                  />
                )}
              </>
            );
            return (
              <li key={item.key} className="min-w-0">
                {item.to ? (
                  <RouterLink to={item.to} className={cn(BADGE, BADGE_LINK, className)}>
                    {body}
                  </RouterLink>
                ) : (
                  <span className={cn(BADGE, className)}>{body}</span>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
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
    <section aria-labelledby="home-site" className={SECTION}>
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
    </section>
  );
}

/** One series of the trends, with the day labels it pairs with. */
function seriesOf(series: AdminTrendDay[] | null, key: keyof Omit<AdminTrendDay, "day">) {
  return series ? { days: series.map((d) => d.day), values: series.map((d) => d[key]) } : null;
}

const sumOf = (series: AdminTrendDay[] | null, key: keyof Omit<AdminTrendDay, "day">) =>
  series ? series.reduce((total, day) => total + day[key], 0) : null;

/**
 * Every tile with a line but Collections, which has no daily series. What needs handling (open reports and errors) is
 * in Needs attention above; here errors are a trend, new kinds of failure per day.
 */
function SiteStats({ stats, series }: { stats: AdminSiteStats; series: AdminTrendDay[] | null }) {
  const window = series ? `last ${series.length} days` : "";
  const accepted = sumOf(series, "accepted");
  const decided = accepted === null ? null : accepted + (sumOf(series, "declined") ?? 0);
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
      <Stat
        label="Suggested cards taken"
        value={accepted}
        to="/accept-rates"
        detail={decided ? `of ${decided.toLocaleString()} swiped · ${window}` : window}
        trend={seriesOf(series, "accepted")}
        trendLabel="Suggested cards taken per day"
      />
      <Stat
        label="New kinds of error"
        value={sumOf(series, "newErrors")}
        to="/errors"
        detail={`first seen · ${window}`}
        trend={seriesOf(series, "newErrors")}
        trendLabel="New kinds of error per day"
      />
      <Stat label="Collections" value={stats.collections} detail={`${stats.importsLast7d.toLocaleString()} imports this week`} />
    </ul>
  );
}

/** Where a stat leads: a screen of the admin app (a react-router path under its /admin basename). */
type StatTarget = "/users" | "/accept-rates" | "/errors";

function Stat({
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

/**
 * Where the corpus's decks come from, one row each: the crawled sites, then TopDeck's tournaments. Each says its state,
 * what its newest run did, and offers what can be done with it (a crawl's Run now, TopDeck's counting switch).
 */
function SourcesSection({ poll }: { poll: number | false }) {
  const dataProvider = useDataProvider<AdminDataProvider>();
  const sources = useQuery({ queryKey: CRAWL_SOURCES_QUERY, queryFn: () => dataProvider.getCrawlSources(), refetchInterval: poll });
  const schedule = useQuery({ queryKey: SCHEDULE_QUERY, queryFn: () => dataProvider.getWorkerSchedule(), refetchInterval: poll });
  // As of the read, not the render: the app bar's refresh reads the schedule again and moves "now" with it.
  const next = schedule.data ? nextWorkerRuns(schedule.data, schedule.dataUpdatedAt).crawls : null;

  return (
    <section aria-labelledby="home-sources" className={SECTION}>
      <h2 id="home-sources" className={SECTION_HEADING}>
        Deck sources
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
              now={schedule.dataUpdatedAt}
            />
          ))}
          <TopdeckRow poll={poll} />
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
function CrawlSourceRow({
  source,
  next,
  waitingSince,
  now,
}: {
  source: AdminCrawlSource;
  next: NextRun | null;
  waitingSince: string | null;
  now: number;
}) {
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
        {!live && !last && !source.disabled && <span className="col-start-2 text-sm text-muted-foreground">Never run</span>}
        {source.disabled && source.disabledReason && (
          <span className="col-start-2 text-sm break-words text-muted-foreground">{source.disabledReason}</span>
        )}
        {!live && last?.error && <span className="col-start-2 text-xs break-words text-muted-foreground">{last.error}</span>}
      </RouterLink>
      {/* Outside the row's link: a button can't sit inside one. A running or switched-off source has nothing to start. */}
      {!source.disabled && !running && next && (
        <div className="col-start-2 flex min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-1 pb-2">
          <span className="text-sm text-muted-foreground">
            <NextRunText next={next} waitingSince={waitingSince} now={now} />
          </span>
          <RunNowButton duty={crawlDuty(source.source)} label={`${source.source} crawl`} waiting={waitingSince !== null} />
        </div>
      )}
    </li>
  );
}

/** When the duty's run-now ask was made, while the worker hasn't taken it yet; null when nothing waits. */
function waitingSince(schedule: AdminWorkerSchedule | undefined, duty: string): string | null {
  return schedule?.waiting.find((ask) => ask.duty === duty)?.requestedAt ?? null;
}

/** How far past its slot a due duty is, or null while it is within the grace (or has never run, so has no slot). */
function overdueSince(next: NextRun, now: number): string | null {
  if (next.kind !== "due" || next.since === null) return null;
  return now - Date.parse(next.since) > OVERDUE_GRACE_MS ? next.since : null;
}

/**
 * A duty's next run in words, or the ask still waiting for the worker. A duty the worker hasn't reached within the
 * grace says how late it is, in the warning's amber with its icon.
 */
function NextRunText({ next, waitingSince, now }: { next: NextRun; waitingSince: string | null; now: number }) {
  if (waitingSince !== null) return <>Asked {ago(waitingSince)}, waiting for the worker</>;
  const late = overdueSince(next, now);
  if (late !== null) {
    return (
      <Pill tone="warning">
        <TriangleAlert aria-hidden size={12} />
        Overdue by {elapsed(late)}
      </Pill>
    );
  }
  switch (next.kind) {
    case "at":
      return <>Next {NEXT_AT.format(new Date(next.at))}</>;
    case "due":
      return <>{next.since === null ? "Due now · never run" : "Due now"}</>;
    case "every":
      return <>Every {next.minutes} min</>;
    case "onChange":
      return <>When the scoring settings change</>;
    case "off":
      return <>Not scheduled</>;
  }
}

/** A job's newest run: its status and how long ago it started (the date and time in full on the run's page). */
function LastRun({ run }: { run: AdminSyncRun | undefined }) {
  if (!run) return <span className="text-sm text-muted-foreground">Never run</span>;
  // A run that went fine says so quietly, in ink with its icon: a column of green Succeeded pills drowned the one row
  // that wasn't. Anything else keeps its coloured pill.
  const quiet = runIsFine(run) && !isStuck(run);
  const QuietIcon = run.status === "succeeded" ? CircleCheck : CircleMinus;
  return (
    <span className="flex items-center gap-1.5">
      {quiet ? (
        <QuietIcon
          role="img"
          aria-label={run.status === "succeeded" ? "Succeeded" : "Nothing new"}
          className="size-4 shrink-0 text-muted-foreground"
        />
      ) : (
        <RunStatusPill run={run} />
      )}
      <time dateTime={run.startedAt} title={RUN_STARTED_AT.format(new Date(run.startedAt))} className="text-sm text-muted-foreground">
        {ago(run.startedAt)}
      </time>
    </span>
  );
}

/** One job as a row of the worker's table: name (to its newest run), last run, next run and the Run now, if any. */
function JobRow({
  job,
  label = JOB_LABEL[job],
  run,
  next,
  action,
}: {
  job: AdminSyncJob;
  /** A duty's row goes by the duty's name, which Run now and its confirmation use too. */
  label?: string;
  run: AdminSyncRun | undefined;
  next?: ReactNode;
  action?: ReactNode;
}) {
  return (
    <li className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 border-t border-seam py-2 first:border-t-0 sm:col-span-4 sm:grid sm:grid-cols-subgrid">
      {/* On a phone: name and Run now on one line, last and next run under them. Past it, four columns. */}
      <span className="min-w-0 flex-1 text-sm font-semibold sm:flex-none">
        {run ? (
          <RouterLink to={`/sync-runs/${run.id}/show`} className={JOB_LINK}>
            {label}
          </RouterLink>
        ) : (
          label
        )}
      </span>
      <span className="order-2 sm:order-none">
        <LastRun run={run} />
      </span>
      <span className="order-2 text-sm text-muted-foreground sm:order-none">{next}</span>
      <span className="order-1 sm:order-none sm:justify-self-end">{action}</span>
      <span aria-hidden className="order-1 basis-full sm:hidden" />
    </li>
  );
}

/**
 * The worker in one table. The duties come first, each with its last run, its next and a Run now. Below them, the
 * jobs that have no Run now (the syncs, and the steps a collation runs) are folded into one line while every one of
 * them is fine; a failed, stuck, cut-short or running one stays in view.
 */
function WorkerSection({ poll }: { poll: number | false }) {
  const dataProvider = useDataProvider<AdminDataProvider>();
  const latest = useQuery({ queryKey: LATEST_RUNS_QUERY, queryFn: () => dataProvider.getLatestSyncRuns(), refetchInterval: poll });
  const schedule = useQuery({ queryKey: SCHEDULE_QUERY, queryFn: () => dataProvider.getWorkerSchedule(), refetchInterval: poll });
  const [showAll, setShowAll] = useState(false);
  // As of the read, not the render: the app bar's refresh reads the schedule again and moves "now" with it.
  const now = schedule.dataUpdatedAt;
  const next = schedule.data ? nextWorkerRuns(schedule.data, now).duties : null;
  const byJob = new Map((latest.data ?? []).map((run) => [run.job, run]));
  const others = OTHER_JOBS.flatMap((job) => byJob.get(job) ?? []);
  const fine = others.filter((run) => runIsFine(run) && !isStuck(run));
  const shown = showAll ? others : others.filter((run) => !fine.includes(run));
  const newestFine = fine.reduce<string | null>(
    (newest, run) => (newest === null || run.startedAt > newest ? run.startedAt : newest),
    null,
  );

  return (
    <section aria-labelledby="home-worker" className={SECTION}>
      <h2 id="home-worker" className={SECTION_HEADING}>
        Worker
      </h2>
      {latest.isError && <ErrorText>{latest.error.message}</ErrorText>}
      {schedule.isError && <ErrorText>{schedule.error.message}</ErrorText>}
      {(latest.isPending || schedule.isPending) && (
        <div className="flex flex-col gap-2" role="status" aria-label="Loading the worker's jobs">
          {Array.from({ length: WORKER_DUTY_COUNT }, (_, i) => (
            <Skeleton key={i} className="h-11 w-full" />
          ))}
        </div>
      )}
      {latest.data && schedule.data && next && (
        <>
          <ul className={JOB_TABLE} aria-label="Scheduled duties">
            {DUTY_ORDER.map((duty) => {
              const switchedOff = duty === "topdeck" && schedule.data.topdeck?.disabled;
              const waiting = waitingSince(schedule.data, duty);
              return (
                <JobRow
                  key={duty}
                  job={DUTY_JOB[duty]}
                  label={DUTY_LABEL[duty]}
                  run={byJob.get(DUTY_JOB[duty])}
                  next={switchedOff ? "Off: TopDeck is switched off" : <NextRunText next={next[duty]} waitingSince={waiting} now={now} />}
                  // As a switched-off crawl source: nothing to start until a person clears the block.
                  action={switchedOff ? null : <RunNowButton duty={duty} label={DUTY_LABEL[duty]} waiting={waiting !== null} />}
                />
              );
            })}
          </ul>
          <div className="flex min-w-0 flex-col gap-1 border-t border-seam pt-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-semibold">Other jobs</h3>
              {fine.length > 0 && (
                <Button
                  type="button"
                  variant="ghost"
                  className="h-11 px-3 sm:h-9"
                  aria-expanded={showAll}
                  aria-controls="home-other-jobs"
                  onClick={() => setShowAll((open) => !open)}
                >
                  {showAll ? "Hide the fine ones" : `Show all ${others.length}`}
                </Button>
              )}
            </div>
            {!showAll && fine.length > 0 && (
              <p className="flex items-center gap-1.5 text-sm">
                <CircleCheck aria-hidden className="size-4 shrink-0 text-success" />
                {fine.length === others.length ? "All" : `${fine.length} of`} {others.length} succeeded or had nothing new
                {newestFine && <span className="text-muted-foreground"> · newest {ago(newestFine)}</span>}
              </p>
            )}
            {shown.length > 0 && (
              <ul id="home-other-jobs" className={JOB_TABLE}>
                {shown.map((run) => (
                  <JobRow key={run.job} job={run.job} run={run} />
                ))}
              </ul>
            )}
          </div>
        </>
      )}
    </section>
  );
}

/**
 * Run now: asks for a confirmation first, then stays off while the ask waits for the worker and for a minute after it
 * was sent.
 */
function RunNowButton({ duty, label, waiting }: { duty: string; label: string; waiting: boolean }) {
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

  const off = waiting || coolingDown || ask.isPending;
  const crawlSource = crawlDutySource(duty);
  const cost = crawlSource === null ? DUTY_COST[duty as WorkerDuty] : CRAWL_COST;

  return (
    <span className="flex flex-col items-end gap-1">
      <Button
        type="button"
        variant="ghost"
        className="h-11 px-3 sm:h-9"
        disabled={off}
        onClick={() => setConfirming(true)}
        aria-label={`Run ${label} now`}
      >
        {waiting || coolingDown ? "Asked" : "Run now"}
      </Button>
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
    </span>
  );
}

/**
 * TopDeck's tournament decks (T113), as a row of Deck sources: what the fetch holds and the switch that lets them
 * reach recommendations. Off, every stats job skips them, so they change nothing a visitor sees; on, the commanders
 * they lead are recounted at the worker's next collation pass. The switch asks for a confirmation either way.
 */
function TopdeckRow({ poll }: { poll: number | false }) {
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
  const last = data?.lastRun;

  return (
    <li className="col-span-2 grid grid-cols-subgrid border-t border-seam">
      <RouterLink to="/crawls" className={CRAWL_ROW_LINK}>
        <span className="flex items-center gap-0.5 self-center text-sm font-semibold text-primary">
          TopDeck
          <ChevronRight aria-hidden className="size-4 transition-transform group-hover:translate-x-0.5" />
        </span>
        <span className="flex items-center gap-2 self-center justify-self-start">
          {data && <TopdeckState overview={data} />}
          {data?.disabledReason && (
            <Pill tone="cut">
              <Ban aria-hidden size={12} />
              Fetch off
            </Pill>
          )}
        </span>
        {overview.isError && (
          <span className="col-start-2">
            <ErrorText>{overview.error.message}</ErrorText>
          </span>
        )}
        {overview.isPending && <Skeleton className="col-start-2 h-5 w-full" role="status" aria-label="Loading TopDeck" />}
        {data && (
          <>
            <span className="col-start-2 text-sm text-foreground">
              {data.rawDecks.toLocaleString()} decks from {data.tournaments.toLocaleString()} tournaments ·{" "}
              {data.corpusDecks.toLocaleString()} in the corpus
              {data.newestTournamentAt && ` · newest event ${ago(data.newestTournamentAt)}`}
            </span>
            <span className="col-start-2 text-sm text-muted-foreground">
              {last
                ? `Last fetch ${last.status.replace("_", " ")} ${ago(last.finishedAt ?? last.startedAt)} · ${last.decksWritten.toLocaleString()} decks written`
                : "Never fetched"}
              {data.unresolved > 0 && ` · ${data.unresolved.toLocaleString()} lists with cards the catalog doesn't know yet`}
            </span>
            {data.disabledReason && <span className="col-start-2 text-sm break-words text-muted-foreground">{data.disabledReason}</span>}
            {last?.error && <span className="col-start-2 text-xs break-words text-muted-foreground">{last.error}</span>}
          </>
        )}
      </RouterLink>
      {data && (
        // Under the lines it acts on, its words lined up with theirs.
        <div className="col-start-2 -ml-3 flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 pb-2">
          {toggle.isError && <ErrorText className="text-xs">{toggle.error.message}</ErrorText>}
          <Button
            type="button"
            variant="ghost"
            className="h-11 px-3 sm:h-9"
            disabled={toggle.isPending}
            onClick={() => setConfirming(true)}
          >
            {data.counted ? "Stop counting" : "Count in recommendations"}
          </Button>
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
    </li>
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
