"use client";

import type { Route } from "next";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Title, useDataProvider } from "react-admin";
import {
  Check,
  ChevronDown,
  CircleAlert,
  CircleCheck,
  ClipboardCopy,
  Inbox,
  MonitorSmartphone,
  RotateCcw,
  Server,
  TriangleAlert,
} from "lucide-react";
import { cn } from "cn";
import type { AdminErrorEvent, AdminErrorTicket, AdminErrorTicketPage } from "@/lib/admin/types";
import { Button } from "@/components/ui/button";
import { ErrorText } from "@/components/ui/error-text";
import { Skeleton } from "@/components/ui/skeleton";
import { TEXT_LINK, TOGGLE_OFF, TOGGLE_ON } from "@/lib/constants";
import type { AdminDataProvider } from "./data-provider";
import { OPEN_COUNTS_QUERY } from "./open-counts";
import { useEditPages, useOffsetPages } from "./paged";

/** Rows drawn while the first page loads: enough to fill a phone screen. */
const SKELETON_ROWS = 3;

/** How long the copy button shows its check before it reads as a clipboard again. */
const COPIED_NOTICE_MS = 2000;
/** Indent for the copied JSON: readable when pasted into a chat or an issue. */
const COPY_JSON_INDENT = 2;

type Filter = "open" | "all";

const FILTERS: readonly { value: Filter; label: string }[] = [
  { value: "open", label: "Open" },
  { value: "all", label: "All" },
];

const WHEN = new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeStyle: "medium" });

const ticketsKey = (filter: Filter) => ["admin", "error-tickets", filter] as const;

/**
 * Error tickets for platform admins, most recently seen first. A ticket is one kind of failure; Details opens every
 * kept time it happened, with the stack, what the visitor saw, the request and the deployment. Resolving keeps the
 * ticket in place, marked, until the list reloads, so a slip can be undone where it happened.
 */
export function ErrorsView() {
  const router = useRouter();
  const dataProvider = useDataProvider<AdminDataProvider>();
  const queryClient = useQueryClient();
  const [filter, setFilter] = useState<Filter>("open");
  const key = ticketsKey(filter);
  const {
    query,
    rows: tickets,
    total,
  } = useOffsetPages(
    key,
    (offset) => dataProvider.getErrorTickets(filter === "open", offset),
    (page: AdminErrorTicketPage) => page.tickets,
  );
  const edit = useEditPages<AdminErrorTicketPage>(key);
  const [saving, setSaving] = useState<number | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  async function setResolved(ticket: AdminErrorTicket, resolved: boolean) {
    setSaving(ticket.id);
    try {
      await dataProvider.setErrorResolved(ticket.id, resolved);
      setProblem(null);
      const resolvedAt = resolved ? new Date().toISOString() : null;
      edit((page) => ({
        tickets: page.tickets.map((t) => (t.id === ticket.id ? { ...t, resolvedAt } : t)),
        // The Open count follows the change at once; All counts every ticket either way.
        total: filter === "open" ? page.total + (resolved ? -1 : 1) : page.total,
      }));
      void queryClient.invalidateQueries({ queryKey: OPEN_COUNTS_QUERY });
      router.refresh();
    } catch (error) {
      setProblem(error instanceof Error ? error.message : "That didn't work.");
    } finally {
      setSaving(null);
    }
  }

  const shownProblem = problem ?? (query.isError ? query.error.message : null);

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <Title title="Error tickets" />
      <p className="max-w-prose text-sm text-muted-foreground">
        Every failure the site hit, on the server or in a visitor&apos;s browser, one ticket per kind. Accounts show by id, never by email.
        A browser&apos;s report says what that browser claimed: treat it as a lead, not proof.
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
        {tickets === null && !query.isError && (
          <ul className="flex flex-col gap-4">
            {Array.from({ length: SKELETON_ROWS }, (_, i) => (
              <li key={i}>
                <Skeleton className="h-28 w-full" />
              </li>
            ))}
          </ul>
        )}

        {tickets !== null && tickets.length === 0 && (
          <p className="flex items-center gap-2 py-2 text-sm text-muted-foreground">
            <Inbox aria-hidden className="size-4" />
            {filter === "open" ? "No open tickets." : "No tickets yet."}
          </p>
        )}

        {tickets !== null && tickets.length > 0 && (
          <ul
            aria-label="Tickets"
            className={cn("flex flex-col divide-y divide-seam transition-opacity", query.isFetching && "opacity-60")}
          >
            {tickets.map((ticket) => (
              <TicketRow
                key={ticket.id}
                ticket={ticket}
                saving={saving === ticket.id}
                onResolve={(resolved) => void setResolved(ticket, resolved)}
              />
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
            More tickets
          </Button>
        )}
      </div>
    </div>
  );
}

type CopyState = "idle" | "copied" | "failed";

/**
 * Copies the ticket and every kept event, in full, as JSON: one paste hands the whole failure to whoever fixes it.
 * Fetches the events first when Details hasn't been opened.
 */
function CopyTicketButton({ ticket, loadEvents }: { ticket: AdminErrorTicket; loadEvents: () => Promise<AdminErrorEvent[] | null> }) {
  const [copy, setCopy] = useState<CopyState>("idle");

  useEffect(() => {
    if (copy === "idle") return;
    const timer = setTimeout(() => setCopy("idle"), COPIED_NOTICE_MS);
    return () => clearTimeout(timer);
  }, [copy]);

  async function copyTicket() {
    const events = await loadEvents();
    if (events === null) return setCopy("failed");
    try {
      await navigator.clipboard.writeText(JSON.stringify({ ticket, events }, null, COPY_JSON_INDENT));
      setCopy("copied");
    } catch {
      // Clipboard access can be refused (an insecure origin, a denied permission).
      setCopy("failed");
    }
  }

  return (
    <>
      <Button
        type="button"
        variant="ghost"
        size="icon"
        className="size-11"
        onClick={() => void copyTicket()}
        aria-label={`Copy ticket #${ticket.id} with its events`}
        title="Copy ticket with its events"
      >
        {copy === "copied" ? <Check aria-hidden /> : <ClipboardCopy aria-hidden />}
      </Button>
      {copy === "failed" && <ErrorText className="text-xs">Copy failed.</ErrorText>}
      <span role="status" aria-live="polite" className="sr-only">
        {copy === "copied" ? `Ticket #${ticket.id} copied to the clipboard` : ""}
      </span>
    </>
  );
}

function LevelLabel({ level }: { level: AdminErrorTicket["level"] }) {
  return level === "error" ? (
    <span className="flex items-center gap-1 font-semibold text-destructive">
      <CircleAlert aria-hidden className="size-3.5" />
      Error
    </span>
  ) : (
    <span className="flex items-center gap-1 font-semibold text-warning">
      <TriangleAlert aria-hidden className="size-3.5" />
      Warning
    </span>
  );
}

function SourceLabel({ source }: { source: AdminErrorTicket["source"] }) {
  const Icon = source === "server" ? Server : MonitorSmartphone;
  return (
    <span className="flex items-center gap-1">
      <Icon aria-hidden className="size-3.5" />
      {source === "server" ? "Server" : "Browser"}
    </span>
  );
}

function TicketRow({ ticket, saving, onResolve }: { ticket: AdminErrorTicket; saving: boolean; onResolve: (resolved: boolean) => void }) {
  const dataProvider = useDataProvider<AdminDataProvider>();
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const detailsId = `ticket-${ticket.id}-events`;
  const eventsKey = ["admin", "error-events", ticket.id] as const;
  // Fetched on the first open (or Copy) and kept: shared by Details and Copy.
  const eventsQuery = useQuery({
    queryKey: eventsKey,
    queryFn: () => dataProvider.getErrorEvents(ticket.id),
    enabled: open,
    staleTime: Infinity,
  });
  const events = eventsQuery.data ?? null;
  const problem = eventsQuery.isError ? eventsQuery.error.message : null;

  /** The kept events for Copy, fetched now when Details hasn't been opened. */
  async function loadEvents(): Promise<AdminErrorEvent[] | null> {
    try {
      return await queryClient.fetchQuery({
        queryKey: eventsKey,
        queryFn: () => dataProvider.getErrorEvents(ticket.id),
        staleTime: Infinity,
      });
    } catch {
      return null;
    }
  }

  function toggle() {
    setOpen((was) => !was);
  }

  return (
    <li className="flex min-w-0 flex-col gap-3 py-4 first:pt-0 last:pb-0">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
        <LevelLabel level={ticket.level} />
        <SourceLabel source={ticket.source} />
        <span className="font-mono">#{ticket.id}</span>
        {ticket.resolvedAt && (
          <span className="flex items-center gap-1 font-semibold text-success">
            <CircleCheck aria-hidden className="size-3.5" />
            Resolved
          </span>
        )}
        {ticket.recurrenceOf !== null && (
          <span className="flex items-center gap-1 font-semibold text-warning">
            <RotateCcw aria-hidden className="size-3.5" />
            Back after #{ticket.recurrenceOf} was resolved
          </span>
        )}
      </div>

      <div className="flex min-w-0 flex-col gap-1">
        <p className="text-sm font-semibold break-all">
          {ticket.area}
          {ticket.code && <span className="text-muted-foreground"> · {ticket.code}</span>}
        </p>
        <p className="text-sm break-words whitespace-pre-wrap">{ticket.message}</p>
      </div>

      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
        <dt className="text-muted-foreground">Seen</dt>
        <dd>
          <span className="font-mono">{ticket.occurrences.toLocaleString()}</span> {ticket.occurrences === 1 ? "time" : "times"}
          {ticket.accounts > 0 && (
            <>
              , by at least <span className="font-mono">{ticket.accounts}</span> signed-in {ticket.accounts === 1 ? "account" : "accounts"}
            </>
          )}
        </dd>
        <dt className="text-muted-foreground">First</dt>
        <dd>
          <time dateTime={ticket.firstSeenAt}>{WHEN.format(new Date(ticket.firstSeenAt))}</time>
        </dd>
        <dt className="text-muted-foreground">Last</dt>
        <dd>
          <time dateTime={ticket.lastSeenAt}>{WHEN.format(new Date(ticket.lastSeenAt))}</time>
        </dd>
        {ticket.pagePath && (
          <>
            <dt className="text-muted-foreground">Page</dt>
            <dd className="min-w-0">
              <Link href={ticket.pagePath as Route} className={cn(TEXT_LINK, "break-all")}>
                {ticket.pagePath}
              </Link>
            </dd>
          </>
        )}
      </dl>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1">
          <Button type="button" variant="ghost" className="h-11 px-3" aria-expanded={open} aria-controls={detailsId} onClick={toggle}>
            <ChevronDown aria-hidden className={cn("size-4 transition-transform", open && "rotate-180")} />
            Details
          </Button>
          <CopyTicketButton ticket={ticket} loadEvents={loadEvents} />
        </div>
        <Button
          type="button"
          variant="outline"
          className="h-11 px-4"
          disabled={saving}
          onClick={() => onResolve(ticket.resolvedAt === null)}
        >
          {ticket.resolvedAt === null ? "Resolve" : "Reopen"}
        </Button>
      </div>

      {open && (
        <div id={detailsId} className="flex min-w-0 flex-col gap-4 border-t border-seam pt-3">
          {problem && <ErrorText>{problem}</ErrorText>}
          {events === null && !problem && <Skeleton className="h-24 w-full" />}
          {events?.length === 0 && <p className="text-sm text-muted-foreground">No events kept.</p>}
          {events && events.length > 0 && (
            <ol aria-label={`Times ticket ${ticket.id} happened, newest first`} className="flex flex-col divide-y divide-seam">
              {events.map((event) => (
                <EventDetail key={event.id} event={event} />
              ))}
            </ol>
          )}
        </div>
      )}
    </li>
  );
}

/** Scalar facts as a two-column list. Objects and arrays print as JSON, so nothing in the detail is ever hidden. */
function Facts({ label, facts }: { label: string; facts: unknown }) {
  if (typeof facts !== "object" || facts === null) return null;
  const entries = Object.entries(facts as Record<string, unknown>).filter(([, v]) => v !== undefined);
  if (entries.length === 0) return null;
  return (
    <section className="flex min-w-0 flex-col gap-1">
      <h3 className="text-xs font-semibold">{label}</h3>
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-xs">
        {entries.map(([key, value]) => (
          <div key={key} className="contents">
            <dt className="text-muted-foreground">{key}</dt>
            <dd className="min-w-0 break-all">{typeof value === "string" ? value : JSON.stringify(value)}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

interface ErrorShape {
  name?: string;
  message?: string;
  stack?: string;
  digest?: string;
  code?: string;
  details?: string;
  hint?: string;
  causes?: ErrorShape[];
}

/** An error and its causes. `repeats` is the message already shown above it, left out here so it reads once. */
function ErrorBlock({ error, label, repeats }: { error: ErrorShape; label: string; repeats?: string }) {
  const { stack, causes, message, ...rest } = error;
  const facts = message === repeats ? rest : { ...rest, message };
  return (
    <section className="flex min-w-0 flex-col gap-1">
      <Facts label={label} facts={facts} />
      {stack && (
        // The stack scrolls inside its own box, so a long frame never widens the page.
        <pre className="max-h-64 overflow-auto border border-seam p-2 font-mono text-xs whitespace-pre">{stack}</pre>
      )}
      {causes?.map((cause, i) => (
        <ErrorBlock key={i} error={cause} label={`Caused by (${i + 1})`} />
      ))}
    </section>
  );
}

function EventDetail({ event }: { event: AdminErrorEvent }) {
  const { error, shown, context, request, deployment, ...rest } = event.detail;
  return (
    <li className="flex min-w-0 flex-col gap-3 py-3 first:pt-0 last:pb-0">
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
        <dt className="text-muted-foreground">When</dt>
        <dd>
          <time dateTime={event.occurredAt}>{WHEN.format(new Date(event.occurredAt))}</time>
        </dd>
        <dt className="text-muted-foreground">Account</dt>
        <dd className="min-w-0 break-all">{event.userId ?? "signed out"}</dd>
        {event.pagePath && (
          <>
            <dt className="text-muted-foreground">Page</dt>
            <dd className="min-w-0">
              <Link href={event.pagePath as Route} className={cn(TEXT_LINK, "break-all")}>
                {event.pagePath}
              </Link>
            </dd>
          </>
        )}
        {typeof shown === "string" && (
          <>
            <dt className="text-muted-foreground">They saw</dt>
            <dd>{shown}</dd>
          </>
        )}
      </dl>
      <p className="text-sm break-words whitespace-pre-wrap">{event.message}</p>
      {typeof error === "object" && error !== null && <ErrorBlock error={error as ErrorShape} label="Error" repeats={event.message} />}
      <Facts label="What the code was doing" facts={context} />
      <Facts label="Request" facts={request} />
      <Facts label="Deployment" facts={deployment} />
      <Facts label="Other" facts={rest} />
    </li>
  );
}
