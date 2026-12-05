"use client";

import type { Route } from "next";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Title, useDataProvider } from "react-admin";
import { Link as RouterLink } from "react-router-dom";
import { CircleAlert, CircleCheck, Clock, Inbox, MailCheck, Reply, TriangleAlert } from "lucide-react";
import { cn } from "cn";
import { MAX_FEEDBACK_REPLY_CHARS } from "@/lib/admin/schemas";
import type { AdminFeedbackReply, AdminFeedbackReport, AdminFeedbackReportPage } from "@/lib/admin/types";
import { Button } from "@/components/ui/button";
import { ErrorText } from "@/components/ui/error-text";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { TEXT_LINK, TOGGLE_OFF, TOGGLE_ON } from "@/lib/constants";
import type { AdminDataProvider } from "./data-provider";
import { OPEN_COUNTS_QUERY } from "./open-counts";
import { useEditPages, useOffsetPages } from "./paged";
import { RevalidateButton } from "./revalidate";

/** Rows drawn while the first page loads: enough to fill a phone screen. */
const SKELETON_ROWS = 3;

type Filter = "open" | "all";

const FILTERS: readonly { value: Filter; label: string }[] = [
  { value: "open", label: "Open" },
  { value: "all", label: "All" },
];

const WHEN = new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeStyle: "short" });

/** The inbox's cache key, one per filter; the header's badge counts open reports, so a change refreshes it too. */
const reportsKey = (filter: Filter) => ["admin", "reports", filter] as const;

/**
 * Feedback reports for platform admins (T077), newest first. Resolving a report keeps it in place, marked, until the
 * list reloads, so a slip can be undone where it happened; the header's count and the menu's badge refresh with it.
 */
export function ReportsView() {
  const router = useRouter();
  const dataProvider = useDataProvider<AdminDataProvider>();
  const queryClient = useQueryClient();
  const [filter, setFilter] = useState<Filter>("open");
  const key = reportsKey(filter);
  const {
    query,
    rows: reports,
    total,
    first,
  } = useOffsetPages(
    key,
    (offset) => dataProvider.getReports(filter === "open", offset),
    (page: AdminFeedbackReportPage) => page.reports,
    filter === "open" ? (r) => r.resolvedAt === null : undefined,
  );
  const edit = useEditPages<AdminFeedbackReportPage>(key);
  const [saving, setSaving] = useState<number | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  /** The badges in the menu and the site header count open reports: both follow a change. */
  function countsChanged() {
    void queryClient.invalidateQueries({ queryKey: OPEN_COUNTS_QUERY });
    router.refresh();
  }

  function mark(report: AdminFeedbackReport, change: Partial<AdminFeedbackReport>, closes: boolean, reopens: boolean) {
    edit((page) => ({
      ...page,
      reports: page.reports.map((r) => (r.id === report.id ? { ...r, ...change } : r)),
      // The Open count follows the change at once; All counts every report either way.
      total: filter === "open" ? page.total - (closes ? 1 : 0) + (reopens ? 1 : 0) : page.total,
    }));
  }

  async function setResolved(report: AdminFeedbackReport, resolved: boolean) {
    setSaving(report.id);
    try {
      await dataProvider.setReportResolved(report.id, resolved);
      setProblem(null);
      mark(report, { resolvedAt: resolved ? new Date().toISOString() : null }, resolved, !resolved);
      countsChanged();
    } catch (error) {
      setProblem(error instanceof Error ? error.message : "That didn't work.");
    } finally {
      setSaving(null);
    }
  }

  const shownProblem = problem ?? (query.isError ? query.error.message : null);

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <Title title="Feedback reports" />
      <p className="max-w-prose text-sm text-muted-foreground">
        What signed-in players sent from Send feedback and deck pages&apos; Report links. Senders stay anonymous here.
      </p>

      <div className="flex flex-wrap items-center gap-3">
        <div role="group" aria-label="Show" className="flex gap-1">
          {FILTERS.map((f) => (
            <button
              key={f.value}
              type="button"
              aria-pressed={filter === f.value}
              onClick={() => setFilter(f.value)}
              className={cn(
                "min-h-11 rounded-md px-4 text-sm font-normal transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary",
                filter === f.value ? TOGGLE_ON : TOGGLE_OFF,
              )}
            >
              {f.label}
            </button>
          ))}
        </div>
        {total !== null && (
          <p aria-live="polite" className="text-xs text-muted-foreground tabular-nums">
            {total.toLocaleString()} {filter === "open" ? "open" : "in all"}
          </p>
        )}
      </div>

      {shownProblem && <ErrorText>{shownProblem}</ErrorText>}

      <div className="flex min-w-0 flex-col gap-4 border-t border-seam pt-4">
        {reports === null && !query.isError && (
          <ul className="flex flex-col gap-4">
            {Array.from({ length: SKELETON_ROWS }, (_, i) => (
              <li key={i}>
                <Skeleton className="h-24 w-full" />
              </li>
            ))}
          </ul>
        )}

        {reports !== null && reports.length === 0 && (
          <p className="flex items-center gap-2 py-2 text-sm text-muted-foreground">
            <Inbox aria-hidden className="size-4" />
            {filter === "open" ? "No open reports." : "No reports yet."}
          </p>
        )}

        {reports !== null && reports.length > 0 && (
          <ul
            aria-label="Reports"
            className={cn("flex flex-col divide-y divide-seam transition-opacity", query.isFetching && "opacity-60")}
          >
            {reports.map((report) => (
              <li key={report.id} className="flex flex-col gap-3 py-4 first:pt-0 last:pb-0">
                <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 text-xs text-muted-foreground">
                  <span className="flex flex-wrap items-baseline gap-x-3">
                    <span className="font-mono">#{report.id}</span>
                    <time dateTime={report.createdAt}>{WHEN.format(new Date(report.createdAt))}</time>
                  </span>
                  {report.resolvedAt && (
                    <span className="flex items-center gap-1 font-semibold text-success">
                      <CircleCheck aria-hidden className="size-3.5" />
                      Resolved
                    </span>
                  )}
                </div>
                <p className="text-sm break-words whitespace-pre-wrap">{report.message}</p>
                <ReplyThread
                  report={report}
                  enabled={first?.replyEnabled ?? false}
                  send={(message, resolve) => dataProvider.replyToReport(report.id, message, resolve)}
                  onSent={(reply, resolved) => {
                    const closes = resolved && report.resolvedAt === null;
                    mark(
                      report,
                      {
                        replies: [...report.replies, reply],
                        resolvedAt: resolved ? (report.resolvedAt ?? new Date().toISOString()) : report.resolvedAt,
                      },
                      closes,
                      false,
                    );
                    if (closes) countsChanged();
                  }}
                />
                <ReportErrors reportId={report.id} />
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
                    <Link href={report.pagePath as Route} className={cn(TEXT_LINK, "min-w-0 text-sm break-all")}>
                      {report.pagePath}
                    </Link>
                    <RevalidateButton path={report.pagePath} />
                  </span>
                  <Button
                    type="button"
                    variant="outline"
                    className="h-11 px-4"
                    disabled={saving === report.id}
                    onClick={() => void setResolved(report, report.resolvedAt === null)}
                  >
                    {report.resolvedAt === null ? "Resolve" : "Reopen"}
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        )}

        {query.hasNextPage && (
          <Button
            type="button"
            variant="outline"
            disabled={query.isFetchingNextPage}
            className="self-start"
            onClick={() => void query.fetchNextPage()}
          >
            More reports
          </Button>
        )}
      </div>
    </div>
  );
}

const LEVEL = {
  error: { Icon: CircleAlert, label: "Error", className: "text-destructive" },
  warning: { Icon: TriangleAlert, label: "Warning", className: "text-warning" },
} as const;

/**
 * The error tickets around a report (on its page, or from its sender, shortly before it), read when opened. Each links
 * to the Error tickets list narrowed to its area, resolved and muted ones included, since the report's may be either.
 */
function ReportErrors({ reportId }: { reportId: number }) {
  const dataProvider = useDataProvider<AdminDataProvider>();
  const [open, setOpen] = useState(false);
  const errors = useQuery({
    queryKey: ["admin", "report-errors", reportId],
    queryFn: () => dataProvider.getReportErrors(reportId),
    enabled: open,
  });
  const listId = `report-${reportId}-errors`;

  return (
    <div className="flex flex-col gap-2">
      <Button
        type="button"
        variant="ghost"
        className="h-11 self-start px-0 sm:h-9"
        aria-expanded={open}
        aria-controls={listId}
        onClick={() => setOpen((was) => !was)}
      >
        {open ? "Hide errors around this report" : "Errors around this report"}
      </Button>
      {open && (
        <div id={listId} className="flex flex-col gap-2">
          {errors.isPending && <Skeleton className="h-12 w-full" />}
          {errors.isError && <ErrorText>{errors.error.message}</ErrorText>}
          {errors.data?.length === 0 && (
            <p className="text-sm text-muted-foreground">No errors on this page or from this account in the hour before it.</p>
          )}
          {errors.data && errors.data.length > 0 && (
            <ul className="flex flex-col divide-y divide-seam">
              {errors.data.map((t) => {
                const level = LEVEL[t.level];
                const where = [t.samePage && "on this page", t.sameAccount && "from this account"].filter(Boolean).join(", ");
                const query = new URLSearchParams({ area: t.area, open: "all", muted: "all" });
                return (
                  <li key={t.ticketId} className="flex min-w-0 flex-col gap-0.5 py-2 text-sm first:pt-0">
                    <span className="flex flex-wrap items-center gap-x-2">
                      <span className={cn("flex items-center gap-1 font-semibold", level.className)}>
                        <level.Icon aria-hidden className="size-4 shrink-0" />
                        {level.label}
                      </span>
                      <RouterLink to={`/errors?${query}`} className={cn(TEXT_LINK, "font-mono break-all")}>
                        {t.area}
                        {t.code && ` · ${t.code}`}
                      </RouterLink>
                      {t.resolved && <span className="text-xs text-muted-foreground">resolved</span>}
                    </span>
                    <span className="line-clamp-2 break-words">{t.message}</span>
                    <span className="text-xs text-muted-foreground">
                      {`${t.events} ${t.events === 1 ? "time" : "times"} ${where}, last ${WHEN.format(new Date(t.lastAt))}`}
                    </span>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}

const REPLY_STATUS = {
  sent: { Icon: MailCheck, label: "Emailed", className: "text-success" },
  failed: { Icon: CircleAlert, label: "Not sent", className: "text-destructive" },
  sending: { Icon: Clock, label: "Outcome unknown", className: "text-warning" },
} as const;

/**
 * A report's replies, and the box to write one. A reply goes by email to the address on the sender's account; the
 * server looks it up and sends it, so it never reaches this page.
 */
function ReplyThread({
  report,
  enabled,
  send: sendReply,
  onSent,
}: {
  report: AdminFeedbackReport;
  enabled: boolean;
  send: (message: string, resolve: boolean) => Promise<AdminFeedbackReply>;
  onSent: (reply: AdminFeedbackReply, resolved: boolean) => void;
}) {
  const [open, setOpen] = useState(false);
  const [message, setMessage] = useState("");
  const [resolve, setResolve] = useState(report.resolvedAt === null);
  const [sending, setSending] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const id = `report-${report.id}-reply`;

  async function send() {
    setSending(true);
    setProblem(null);
    try {
      onSent(await sendReply(message, resolve), resolve);
      setMessage("");
      setOpen(false);
    } catch (error) {
      setProblem(error instanceof Error ? error.message : "That didn't work.");
    } finally {
      setSending(false);
    }
  }

  return (
    <div className="flex flex-col gap-3">
      {report.replies.length > 0 && (
        <ol aria-label="Replies" className="flex flex-col gap-3 border-l-2 border-seam pl-3">
          {report.replies.map((reply) => {
            const status = REPLY_STATUS[reply.status];
            return (
              <li key={reply.id} className="flex flex-col gap-1">
                <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1 text-xs text-muted-foreground">
                  <span className="font-semibold">Your reply</span>
                  <time dateTime={reply.createdAt}>{WHEN.format(new Date(reply.createdAt))}</time>
                  <span className={cn("flex items-center gap-1 font-semibold", status.className)}>
                    <status.Icon aria-hidden className="size-3.5" />
                    {status.label}
                  </span>
                </div>
                <p className="text-sm break-words whitespace-pre-wrap">{reply.message}</p>
                {reply.failure && <ErrorText>{reply.failure}</ErrorText>}
              </li>
            );
          })}
        </ol>
      )}

      {!open ? (
        <Button
          type="button"
          variant="ghost"
          className="h-11 self-start px-3"
          disabled={!enabled}
          aria-describedby={enabled ? undefined : `${id}-off`}
          onClick={() => setOpen(true)}
        >
          <Reply aria-hidden className="size-4" />
          Reply by email
        </Button>
      ) : (
        <form
          className="flex flex-col gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            void send();
          }}
        >
          <Label htmlFor={id}>Reply to the sender</Label>
          <Textarea
            id={id}
            value={message}
            maxLength={MAX_FEEDBACK_REPLY_CHARS}
            rows={4}
            autoFocus
            onChange={(event) => setMessage(event.target.value)}
            aria-describedby={`${id}-note`}
          />
          <p id={`${id}-note`} className="text-xs text-muted-foreground">
            Emailed to the address on their account, with their report quoted. You won&apos;t see the address.
          </p>
          <div className="flex min-h-11 items-center gap-2">
            <Switch id={`${id}-resolve`} checked={resolve} onCheckedChange={setResolve} />
            <Label htmlFor={`${id}-resolve`} className="font-normal">
              Resolve the report once it&apos;s sent
            </Label>
          </div>
          {problem && <ErrorText>{problem}</ErrorText>}
          <div className="flex flex-wrap gap-2">
            <Button type="submit" className="h-11 px-5" disabled={sending || message.trim().length === 0}>
              {sending ? "Sending…" : "Send reply"}
            </Button>
            <Button type="button" variant="ghost" className="h-11 px-4" disabled={sending} onClick={() => setOpen(false)}>
              Cancel
            </Button>
          </div>
        </form>
      )}
      {!enabled && (
        <p id={`${id}-off`} className="text-xs text-muted-foreground">
          Replies need email set up on this deployment.
        </p>
      )}
    </div>
  );
}
