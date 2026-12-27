"use client";

import type { Route } from "next";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link as RouterLink, useNavigate, useParams } from "react-router-dom";
import { Check, CircleAlert, Clock, MailCheck, MessageSquare, RotateCcw, Send } from "lucide-react";
import { cn } from "cn";
import { MAX_FEEDBACK_REPLY_CHARS } from "@/lib/admin/schemas";
import type { AdminFeedbackReport, AdminFeedbackReportPage } from "@/lib/admin/types";
import { Button } from "@/components/ui/button";
import { ErrorText } from "@/components/ui/error-text";
import { Label } from "@/components/ui/label";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { FOCUS_RING, LABEL_TITLE, TEXT_LINK } from "@/lib/constants";
import { adminApi } from "./api";
import { Board, Nothing } from "./console/board";
import { useNotice } from "./console/notices";
import { ConsolePage } from "./console/page";
import { ListAndSheet, RecordSheet } from "./console/record-sheet";
import { Status } from "./console/status";
import { useKeys } from "./console/use-keys";
import { useWide } from "./console/use-wide";
import { elapsed, plural, when } from "./format";
import { OPEN_COUNTS_QUERY } from "./open-counts";
import { useEditPages, useOffsetPages } from "./paged";
import { RevalidateButton } from "./revalidate";

/** Rows drawn while the first page loads. */
const LOADING_ROWS = 6;

type Filter = "open" | "all";
const reportsKey = (filter: Filter) => ["admin", "reports", filter] as const;

/**
 * Feedback reports, newest first, the open one on paper beside the list with the box to answer it. Senders stay
 * anonymous here: a reply goes out by email from the server, which looks the address up itself. J and K walk the list
 * and E resolves.
 */
export function ReportsView() {
  const router = useRouter();
  const navigate = useNavigate();
  const queries = useQueryClient();
  const say = useNotice();
  const wide = useWide("split");
  const { id } = useParams();
  const [filter, setFilter] = useState<Filter>("open");
  const key = reportsKey(filter);
  const {
    query,
    rows: reports,
    total,
    first,
  } = useOffsetPages(
    key,
    (offset) => adminApi.getReports(filter === "open", offset),
    (page: AdminFeedbackReportPage) => page.reports,
    filter === "open" ? (r) => r.resolvedAt === null : undefined,
  );
  const edit = useEditPages<AdminFeedbackReportPage>(key);

  function change(report: AdminFeedbackReport, next: Partial<AdminFeedbackReport>) {
    const closes = next.resolvedAt !== undefined && (next.resolvedAt === null) !== (report.resolvedAt === null);
    edit((page) => ({
      ...page,
      reports: page.reports.map((r) => (r.id === report.id ? { ...r, ...next } : r)),
      total: filter === "open" && closes ? page.total + (next.resolvedAt ? -1 : 1) : page.total,
    }));
    if (!closes) return;
    // The navigation and the site header count open reports: both follow.
    void queries.invalidateQueries({ queryKey: OPEN_COUNTS_QUERY });
    router.refresh();
  }

  const setResolved = useMutation({
    mutationFn: ({ report, resolved }: { report: AdminFeedbackReport; resolved: boolean }) =>
      adminApi.setReportResolved(report.id, resolved),
    onSuccess: (_, { report, resolved }) => {
      const resolvedAt = resolved ? new Date().toISOString() : null;
      change(report, { resolvedAt });
      say({
        text: `${resolved ? "Resolved" : "Reopened"} report #${report.id}.`,
        ...(resolved ? { undo: () => setResolved.mutate({ report: { ...report, resolvedAt }, resolved: false }) } : {}),
      });
    },
    onError: (error) => say({ text: error.message, error: true }),
  });

  const index = reports ? (id ? reports.findIndex((r) => r.id === Number(id)) : wide && reports.length > 0 ? 0 : -1) : -1;
  const open = reports?.[index] ?? null;
  const show = (report: AdminFeedbackReport | undefined) => report && void navigate(`/reports/${report.id}`, { replace: Boolean(id) });
  const previous = index > 0 ? () => show(reports![index - 1]) : undefined;
  const next = reports && index >= 0 && index < reports.length - 1 ? () => show(reports[index + 1]) : undefined;
  const resolveOpen = () => open && !setResolved.isPending && setResolved.mutate({ report: open, resolved: open.resolvedAt === null });
  useKeys({ j: next, k: previous, e: open ? resolveOpen : undefined });

  return (
    <ConsolePage
      title="Feedback"
      record={Boolean(id)}
      beside={
        <SegmentedControl
          label="Show"
          options={[
            { value: "open", label: filter === "open" && total !== null ? `Open ${total.toLocaleString()}` : "Open" },
            { value: "all", label: filter === "all" && total !== null ? `All ${total.toLocaleString()}` : "All" },
          ]}
          value={filter}
          onChange={(value) => {
            setFilter(value);
            if (id) void navigate("/reports", { replace: true });
          }}
        />
      }
    >
      {query.isError && (
        <Board>
          <ErrorText>{query.error.message}</ErrorText>
        </Board>
      )}
      <ListAndSheet
        list={
          <Board flush label="Reports">
            {reports === null && !query.isError && (
              <div role="status" aria-label="Loading reports" className="flex flex-col gap-3 p-4">
                {Array.from({ length: LOADING_ROWS }, (_, i) => (
                  <Skeleton key={i} className="h-14 w-full" />
                ))}
              </div>
            )}
            {reports?.length === 0 && <Nothing>{filter === "open" ? "No reports waiting." : "No reports yet."}</Nothing>}
            <ul aria-label="Reports">
              {reports?.map((report) => {
                const here = report.id === open?.id;
                const done = report.resolvedAt !== null;
                return (
                  <li
                    key={report.id}
                    className={cn(
                      "border-b border-seam last:border-b-0",
                      here ? "paper bg-background shadow-[inset_4px_0_0_var(--primary)]" : "hover:bg-accent/60",
                    )}
                  >
                    <RouterLink
                      to={`/reports/${report.id}`}
                      aria-current={here ? "true" : undefined}
                      className={cn(
                        FOCUS_RING,
                        "flex min-h-16 items-start gap-3 px-4 py-2.5 focus-visible:-outline-offset-2",
                        done && !here && "opacity-80",
                      )}
                    >
                      {done ? (
                        <Check aria-label="Resolved" className="mt-1 size-4 shrink-0 text-success" />
                      ) : (
                        <MessageSquare aria-hidden className="mt-1 size-4 shrink-0 text-primary" />
                      )}
                      <span className="min-w-0 flex-1">
                        <span className="line-clamp-2 break-words">{report.message}</span>
                        <span className="block truncate text-sm text-muted-foreground">
                          {report.pagePath}
                          {report.replies.length > 0 && `, ${plural(report.replies.length, "reply", "replies")}`}
                        </span>
                      </span>
                      <span className="shrink-0 text-sm text-muted-foreground">
                        {elapsed(report.createdAt)}
                        <span className="sr-only"> ago</span>
                      </span>
                    </RouterLink>
                  </li>
                );
              })}
            </ul>
            {query.hasNextPage && (
              <Button
                type="button"
                variant="ghost"
                className="h-12 rounded-none"
                disabled={query.isFetchingNextPage}
                onClick={() => void query.fetchNextPage()}
              >
                More reports
              </Button>
            )}
          </Board>
        }
        sheet={
          open && (
            <RecordSheet
              key={open.id}
              label={`Report ${open.id}`}
              listName="Feedback"
              closable={false}
              place={`${index + 1} of ${Math.max(total ?? 0, reports!.length).toLocaleString()}`}
              onPrevious={previous}
              onNext={next}
              onClose={() => void navigate("/reports")}
            >
              <Report
                report={open}
                replyEnabled={first?.replyEnabled ?? false}
                saving={setResolved.isPending}
                onResolve={resolveOpen}
                onChange={(change_) => change(open, change_)}
              />
            </RecordSheet>
          )
        }
      />
    </ConsolePage>
  );
}

const REPLY_STATUS = {
  sent: { tone: "ok", icon: MailCheck, label: "Emailed" },
  failed: { tone: "bad", icon: CircleAlert, label: "Not sent" },
  sending: { tone: "warn", icon: Clock, label: "Outcome unknown" },
} as const;

function Report({
  report,
  replyEnabled,
  saving,
  onResolve,
  onChange,
}: {
  report: AdminFeedbackReport;
  replyEnabled: boolean;
  saving: boolean;
  onResolve: () => void;
  onChange: (next: Partial<AdminFeedbackReport>) => void;
}) {
  const done = report.resolvedAt !== null;
  return (
    <div className="flex min-w-0 flex-col gap-5">
      <div className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center gap-x-4 text-sm text-muted-foreground">
          <span className="font-mono">#{report.id}</span>
          <time dateTime={report.createdAt}>{when(report.createdAt)}</time>
          {done && <Status tone="ok">Resolved</Status>}
        </div>
        <p className="max-w-prose text-lg break-words whitespace-pre-wrap">{report.message}</p>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant={done ? "outline" : "default"}
            size="lg"
            title={done ? undefined : "Resolve (E)"}
            disabled={saving}
            onClick={onResolve}
          >
            {done ? <RotateCcw aria-hidden /> : <Check aria-hidden />}
            {done ? "Reopen" : "Resolve"}
          </Button>
          <RevalidateButton path={report.pagePath} />
        </div>
        <p className="text-sm text-muted-foreground">
          Sent from{" "}
          <Link href={report.pagePath as Route} className={cn(TEXT_LINK, "break-all")}>
            {report.pagePath}
          </Link>
        </p>
      </div>

      {report.replies.length > 0 && (
        <ol aria-label="Replies" className="flex flex-col divide-y divide-seam border-y border-seam">
          {report.replies.map((reply) => {
            const status = REPLY_STATUS[reply.status];
            return (
              <li key={reply.id} className="flex flex-col gap-1 py-3">
                <div className="flex flex-wrap items-center gap-x-4 text-sm text-muted-foreground">
                  <span>You replied {when(reply.createdAt)}</span>
                  <Status tone={status.tone} icon={status.icon}>
                    {status.label}
                  </Status>
                </div>
                <p className="max-w-prose break-words whitespace-pre-wrap">{reply.message}</p>
                {reply.failure && <ErrorText>{reply.failure}</ErrorText>}
              </li>
            );
          })}
        </ol>
      )}

      {replyEnabled ? (
        <ReplyBox report={report} onChange={onChange} />
      ) : (
        <p className="text-sm text-muted-foreground">Replies need email set up on this deployment.</p>
      )}
      <ErrorsAround reportId={report.id} />
    </div>
  );
}

/** Writes to the sender by email. The server looks the address up; it never reaches this page. */
function ReplyBox({ report, onChange }: { report: AdminFeedbackReport; onChange: (next: Partial<AdminFeedbackReport>) => void }) {
  const [message, setMessage] = useState("");
  const [resolve, setResolve] = useState(report.resolvedAt === null);
  const send = useMutation({
    mutationFn: () => adminApi.replyToReport(report.id, message, resolve),
    onSuccess: (reply) => {
      setMessage("");
      onChange({ replies: [...report.replies, reply], ...(resolve ? { resolvedAt: report.resolvedAt ?? new Date().toISOString() } : {}) });
    },
  });
  const id = `report-${report.id}-reply`;
  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        send.mutate();
      }}
    >
      <Label htmlFor={id}>Reply by email</Label>
      <Textarea
        id={id}
        value={message}
        maxLength={MAX_FEEDBACK_REPLY_CHARS}
        rows={4}
        onChange={(event) => setMessage(event.target.value)}
        aria-describedby={`${id}-note`}
      />
      <p id={`${id}-note`} className="text-sm text-muted-foreground">
        It quotes their report. You won&apos;t see their address.
      </p>
      {send.isError && <ErrorText>{send.error.message}</ErrorText>}
      <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
        <Button type="submit" size="lg" disabled={send.isPending || message.trim() === ""}>
          <Send aria-hidden />
          {send.isPending ? "Sending…" : "Send reply"}
        </Button>
        <span className="flex min-h-11 items-center gap-2 sm:min-h-9">
          <Switch id={`${id}-resolve`} checked={resolve} onCheckedChange={setResolve} />
          <Label htmlFor={`${id}-resolve`} className="font-normal">
            Resolve once it&apos;s sent
          </Label>
        </span>
      </div>
    </form>
  );
}

/** The error tickets around a report: on its page, or from its sender, in the hour before it. */
function ErrorsAround({ reportId }: { reportId: number }) {
  const errors = useQuery({ queryKey: ["admin", "report-errors", reportId], queryFn: () => adminApi.getReportErrors(reportId) });
  return (
    <section aria-labelledby="report-errors" className="flex flex-col gap-2 border-t border-seam pt-4">
      <h3 id="report-errors" className={LABEL_TITLE}>
        Errors around it
      </h3>
      {errors.isPending && <Skeleton className="h-12 w-full" />}
      {errors.isError && <ErrorText>{errors.error.message}</ErrorText>}
      {errors.data?.length === 0 && (
        <p className="text-sm text-muted-foreground">None on that page or from that account in the hour before.</p>
      )}
      <ul className="divide-y divide-seam">
        {errors.data?.map((t) => {
          const where = [t.samePage && "on this page", t.sameAccount && "from this account"].filter(Boolean).join(", ");
          return (
            <li key={t.ticketId} className="flex min-w-0 flex-col gap-0.5 py-2 text-sm first:pt-0">
              <span className="flex flex-wrap items-center gap-x-3">
                <Status tone={t.level === "error" ? "bad" : "warn"}>{t.level === "error" ? "Error" : "Warning"}</Status>
                <RouterLink
                  to={`/errors/${t.ticketId}?${new URLSearchParams({ area: t.area, open: "all", muted: "all", origin: "all" })}`}
                  className={cn(TEXT_LINK, "break-all")}
                >
                  {t.area}
                  {t.code && ` ${t.code}`}
                </RouterLink>
                {t.resolved && <span className="text-muted-foreground">resolved</span>}
              </span>
              <span className="line-clamp-2 break-words">{t.message}</span>
              <span className="text-muted-foreground">
                {plural(t.events, "time")} {where}, last {when(t.lastAt)}
              </span>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
