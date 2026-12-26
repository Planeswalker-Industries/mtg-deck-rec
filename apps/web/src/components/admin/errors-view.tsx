"use client";

import type { Route } from "next";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link as RouterLink, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { BellOff, Check, ClipboardCopy, MonitorSmartphone, RotateCcw, Server, Wrench } from "lucide-react";
import { cn } from "cn";
import {
  MAX_ERROR_AREA_CHARS,
  type AdminErrorEvent,
  type AdminErrorMuted,
  type AdminErrorOrigins,
  type AdminErrorSort,
  type AdminErrorTicket,
  type AdminErrorTicketPage,
  type AdminErrorTriage,
} from "@/lib/admin/types";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { ErrorText } from "@/components/ui/error-text";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { Skeleton } from "@/components/ui/skeleton";
import { FOCAL_TITLE, FOCUS_RING, LABEL_TITLE, TEXT_LINK } from "@/lib/constants";
import { adminApi, type AdminErrorFilter } from "./api";
import { Board, Nothing } from "./console/board";
import { Confirm } from "./console/confirm";
import { Choice } from "./console/fields";
import { useNotice } from "./console/notices";
import { ConsolePage } from "./console/page";
import { Facts, ListAndSheet, RecordSheet } from "./console/record-sheet";
import { Status, StatusIcon } from "./console/status";
import { useKeys } from "./console/use-keys";
import { useWide } from "./console/use-wide";
import { elapsed, lastHourCount, plural, when } from "./format";
import { OPEN_COUNTS_QUERY } from "./open-counts";
import { useEditPages, useOffsetPages } from "./paged";

/** Rows drawn while the first page loads. */
const LOADING_ROWS = 8;
/** How long the copy button shows its check before it reads as a clipboard again. */
const COPIED_NOTICE_MS = 2000;
/** Indent for the copied JSON: readable when pasted into a chat or an issue. */
const COPY_JSON_INDENT = 2;

/** The list as it opens: players' open tickets, muted ones left out, most recently seen first. */
const DEFAULT_FILTER: AdminErrorFilter = {
  openOnly: true,
  level: null,
  source: null,
  area: null,
  muted: "hide",
  origin: "visitor",
  sort: "last_seen",
};

/**
 * The filter a link opens the list with: `?area=` narrows to an area, `open=all` keeps resolved tickets (the database
 * keeps those 90 days after resolving: `app_config.error_tickets.resolvedKeepDays`), `muted=all` muted ones and
 * `origin=all` our own (a feedback report links to the tickets around it this way). Anything else is the default.
 */
function filterFromAddress(params: URLSearchParams): AdminErrorFilter {
  const area = params.get("area");
  return {
    ...DEFAULT_FILTER,
    ...(area && area.length <= MAX_ERROR_AREA_CHARS ? { area } : {}),
    ...(params.get("open") === "all" ? { openOnly: false } : {}),
    ...(params.get("muted") === "all" ? { muted: "all" as const } : {}),
    ...(params.get("origin") === "all" ? { origin: "all" as const } : {}),
  };
}

const TICKETS_QUERY = ["admin", "error-tickets"] as const;
const TRIAGE_QUERY = ["admin", "error-triage"] as const;

/**
 * Error tickets, one per kind of failure: the list on its board and the open ticket on paper beside it. J and K walk
 * the list and E resolves, which moves on to the next open one; the notice that says so takes it back. Several can be
 * picked and resolved together. A muted area, or one code in it, keeps recording but doesn't alert or count; nor do our
 * own scripts' and previews' tickets, which are marked Ours and listed when asked for.
 */
export function ErrorsView() {
  const router = useRouter();
  const navigate = useNavigate();
  const queries = useQueryClient();
  const say = useNotice();
  const wide = useWide("split");
  const { id } = useParams();
  const [params] = useSearchParams();
  const [filter, setFilter] = useState<AdminErrorFilter>(() => filterFromAddress(params));
  const [picked, setPicked] = useState<ReadonlySet<number>>(new Set());
  const [showMutes, setShowMutes] = useState(false);
  const key = [...TICKETS_QUERY, filter] as const;
  const {
    query,
    rows: tickets,
    total,
  } = useOffsetPages(
    key,
    (offset) => adminApi.getErrorTickets(filter, offset),
    (page: AdminErrorTicketPage) => page.tickets,
    filter.openOnly ? (t) => t.resolvedAt === null : undefined,
  );
  const triage = useQuery({ queryKey: TRIAGE_QUERY, queryFn: () => adminApi.getErrorTriage() });
  const edit = useEditPages<AdminErrorTicketPage>(key);

  /** A new filter is a new list: nothing picked or open on the old one carries over. */
  function update(change: Partial<AdminErrorFilter>) {
    setFilter({ ...filter, ...change });
    setPicked(new Set());
    if (id) void navigate("/errors", { replace: true });
  }

  /** After a resolve or a mute: the navigation's count, the site header's and the filter's areas read again. */
  function refreshAround() {
    void queries.invalidateQueries({ queryKey: OPEN_COUNTS_QUERY });
    void queries.invalidateQueries({ queryKey: TRIAGE_QUERY });
    router.refresh();
  }

  /** Marks tickets where they stand, so a slip can be taken back, and moves the count of the open list with them. */
  function mark(ids: readonly number[], resolvedAt: string | null, changed: number) {
    const done = new Set(ids);
    edit((page) => ({
      tickets: page.tickets.map((t) => (done.has(t.id) ? { ...t, resolvedAt } : t)),
      total: filter.openOnly ? page.total + (resolvedAt ? -changed : changed) : page.total,
    }));
    setPicked((was) => new Set([...was].filter((n) => !done.has(n))));
    refreshAround();
  }

  const failed = (error: Error) => say({ text: error.message, error: true });
  const setResolved = useMutation({
    mutationFn: ({ ticket, resolved }: { ticket: AdminErrorTicket; resolved: boolean }) => adminApi.setErrorResolved(ticket.id, resolved),
    onSuccess: (_, { ticket, resolved }) => {
      mark([ticket.id], resolved ? new Date().toISOString() : null, 1);
      say({
        text: `${resolved ? "Resolved" : "Reopened"} #${ticket.id}.`,
        ...(resolved ? { undo: () => setResolved.mutate({ ticket, resolved: false }) } : {}),
      });
    },
    onError: failed,
  });
  const resolveMany = useMutation({
    mutationFn: (ids: number[]) => adminApi.resolveErrors(ids),
    onSuccess: ({ resolved }, ids) => {
      mark(ids, new Date().toISOString(), resolved);
      say({ text: `Resolved ${plural(resolved, "ticket")}.` });
    },
    onError: failed,
  });

  const openTickets = (tickets ?? []).filter((t) => t.resolvedAt === null);
  const allPicked = openTickets.length > 0 && openTickets.every((t) => picked.has(t.id));
  // Only what can still be resolved here counts: a ticket resolved on its own or hidden by a mute keeps no tick.
  const pickedOpen = openTickets.filter((t) => picked.has(t.id)).map((t) => t.id);

  // Beside the list there is always a ticket to read: the one in the address, else the first.
  const index = tickets ? (id ? tickets.findIndex((t) => t.id === Number(id)) : wide && tickets.length > 0 ? 0 : -1) : -1;
  const open = tickets?.[index] ?? null;
  const show = (ticket: AdminErrorTicket | undefined) => ticket && void navigate(`/errors/${ticket.id}`, { replace: Boolean(id) });
  const previous = index > 0 ? () => show(tickets![index - 1]) : undefined;
  const next = tickets && index >= 0 && index < tickets.length - 1 ? () => show(tickets[index + 1]) : undefined;

  function resolveOpen() {
    if (!open || setResolved.isPending) return;
    const resolved = open.resolvedAt === null;
    setResolved.mutate({ ticket: open, resolved });
    if (resolved) show(tickets!.slice(index + 1).find((t) => t.resolvedAt === null) ?? openTickets.find((t) => t.id !== open.id));
  }
  useKeys({ j: next, k: previous, e: open ? resolveOpen : undefined });

  const mutes = triage.data?.mutes ?? [];
  const filtered =
    filter.level !== null || filter.source !== null || filter.area !== null || filter.muted !== "hide" || filter.origin !== "visitor";

  return (
    <ConsolePage
      title="Error tickets"
      record={Boolean(id)}
      beside={
        <SegmentedControl
          label="Show"
          options={[
            { value: true, label: filter.openOnly && total !== null ? `Open ${total.toLocaleString()}` : "Open" },
            { value: false, label: !filter.openOnly && total !== null ? `All ${total.toLocaleString()}` : "All" },
          ]}
          value={filter.openOnly}
          onChange={(openOnly) => update({ openOnly })}
        />
      }
      tools={
        // One line that scrolls on a phone, where five filters would push the list off the screen.
        <div className="flex min-w-0 items-center gap-2 *:shrink-0 max-sm:-mx-4 max-sm:overflow-x-auto max-sm:px-4 max-sm:py-1 sm:flex-wrap sm:justify-end">
          <Choice<AdminErrorOrigins>
            label="From"
            value={filter.origin}
            options={[
              { value: "visitor", label: "Players" },
              { value: "own", label: "Ours" },
              { value: "all", label: "Both" },
            ]}
            onChange={(origin) => update({ origin })}
          />
          <Choice
            label="Level"
            value={filter.level ?? ""}
            options={[
              { value: "", label: "Errors and warnings" },
              { value: "error", label: "Errors" },
              { value: "warning", label: "Warnings" },
            ]}
            onChange={(level) => update({ level: level || null })}
          />
          <Choice
            label="Where"
            value={filter.source ?? ""}
            options={[
              { value: "", label: "Server and browser" },
              { value: "server", label: "Server" },
              { value: "client", label: "Browser" },
            ]}
            onChange={(source) => update({ source: source || null })}
          />
          <Choice
            label="Area"
            className="sm:max-w-36"
            value={filter.area ?? ""}
            options={[
              { value: "", label: "Every area" },
              ...(filter.area !== null && !triage.data?.areas.some((a) => a.area === filter.area)
                ? [{ value: filter.area, label: filter.area }]
                : []),
              ...(triage.data?.areas ?? []).map((a) => ({ value: a.area, label: `${a.area} (${a.openCount}${a.muted ? ", muted" : ""})` })),
            ]}
            onChange={(area) => update({ area: area || null })}
          />
          <Choice<AdminErrorMuted>
            label="Muted tickets"
            value={filter.muted}
            options={[
              { value: "hide", label: "Muted hidden" },
              { value: "only", label: "Only muted" },
              { value: "all", label: "Muted shown" },
            ]}
            onChange={(muted) => update({ muted })}
          />
          {mutes.length > 0 && (
            <Button type="button" variant="ghost" size="lg" onClick={() => setShowMutes(true)}>
              <BellOff aria-hidden />
              {plural(mutes.length, "mute")}
            </Button>
          )}
        </div>
      }
    >
      {(query.isError || triage.isError) && (
        <Board>
          <ErrorText>{(query.error ?? triage.error)!.message}</ErrorText>
        </Board>
      )}
      <ListAndSheet
        list={
          <Board flush label="Tickets">
            <div className="flex min-h-12 flex-wrap items-center gap-x-3 gap-y-1 border-b border-(--wood-bar-rule) px-4 py-1 text-sm">
              <label className="flex min-h-11 items-center gap-3 text-muted-foreground sm:min-h-9">
                <input
                  type="checkbox"
                  checked={allPicked}
                  disabled={openTickets.length === 0}
                  onChange={() => setPicked(allPicked ? new Set() : new Set(openTickets.map((t) => t.id)))}
                  className="size-4 accent-(--primary)"
                />
                Pick all shown
              </label>
              {pickedOpen.length > 0 ? (
                <Button
                  type="button"
                  variant="outline"
                  size="lg"
                  className="ml-auto"
                  disabled={resolveMany.isPending}
                  onClick={() => resolveMany.mutate(pickedOpen)}
                >
                  <Check aria-hidden />
                  Resolve {pickedOpen.length}
                </Button>
              ) : (
                <Choice<AdminErrorSort>
                  label="Sort by"
                  className="ml-auto border-transparent bg-transparent"
                  value={filter.sort}
                  options={[
                    { value: "last_seen", label: "Last seen first" },
                    { value: "occurrences", label: "Most often first" },
                  ]}
                  onChange={(sort) => update({ sort })}
                />
              )}
            </div>
            {tickets === null && !query.isError && (
              <div role="status" aria-label="Loading tickets" className="flex flex-col gap-3 p-4">
                {Array.from({ length: LOADING_ROWS }, (_, i) => (
                  <Skeleton key={i} className="h-11 w-full" />
                ))}
              </div>
            )}
            {tickets?.length === 0 && (
              <Nothing>{filtered ? "No ticket matches these filters." : filter.openOnly ? "No open tickets." : "No tickets yet."}</Nothing>
            )}
            {tickets && tickets.length > 0 && (
              <ul aria-label="Tickets" className={cn("transition-opacity", query.isFetching && !query.isFetchingNextPage && "opacity-70")}>
                {tickets.map((ticket) => (
                  <TicketRow
                    key={ticket.id}
                    ticket={ticket}
                    open={ticket.id === open?.id}
                    picked={picked.has(ticket.id)}
                    onPick={() =>
                      setPicked((was) => {
                        const now = new Set(was);
                        if (!now.delete(ticket.id)) now.add(ticket.id);
                        return now;
                      })
                    }
                  />
                ))}
              </ul>
            )}
            {query.hasNextPage && (
              <Button
                type="button"
                variant="ghost"
                className="h-12 rounded-none"
                disabled={query.isFetchingNextPage}
                onClick={() => void query.fetchNextPage()}
              >
                More tickets
              </Button>
            )}
          </Board>
        }
        sheet={
          open ? (
            <RecordSheet
              key={open.id}
              label={`Ticket ${open.id}`}
              listName="Errors"
              closable={false}
              place={`${index + 1} of ${(filter.openOnly ? Math.max(total ?? 0, tickets!.length) : (total ?? 0)).toLocaleString()}`}
              onPrevious={previous}
              onNext={next}
              onClose={() => void navigate("/errors")}
            >
              <Ticket
                ticket={open}
                saving={setResolved.isPending}
                onResolve={resolveOpen}
                onMuted={(triaged) => {
                  queries.setQueryData(TRIAGE_QUERY, triaged);
                  // Hidden by default from now on: the list reads again under the same filter.
                  void queries.invalidateQueries({ queryKey: TICKETS_QUERY });
                  refreshAround();
                  void navigate("/errors", { replace: true });
                  say({ text: "Muted. It keeps recording without alerting." });
                }}
              />
            </RecordSheet>
          ) : id && tickets !== null ? (
            <RecordSheet label="Ticket" listName="Errors" onClose={() => void navigate("/errors")}>
              <p>Ticket #{id} isn&apos;t in this list. It may be resolved, muted, ours or further down.</p>
              <Button
                type="button"
                variant="outline"
                size="lg"
                className="mt-3"
                onClick={() => setFilter({ ...DEFAULT_FILTER, openOnly: false, muted: "all", origin: "all" })}
              >
                Look in every ticket
              </Button>
            </RecordSheet>
          ) : null
        }
      />
      <Mutes
        open={showMutes}
        onClose={() => setShowMutes(false)}
        triage={triage.data}
        onChanged={(triaged) => {
          queries.setQueryData(TRIAGE_QUERY, triaged);
          // The last one lifted: the window closes, rather than wait to reopen at the next mute.
          if (triaged.mutes.length === 0) setShowMutes(false);
          void queries.invalidateQueries({ queryKey: TICKETS_QUERY });
          refreshAround();
        }}
      />
    </ConsolePage>
  );
}

function TicketRow({ ticket, open, picked, onPick }: { ticket: AdminErrorTicket; open: boolean; picked: boolean; onPick: () => void }) {
  const done = ticket.resolvedAt !== null;
  return (
    <li
      className={cn(
        "relative flex items-stretch border-b border-seam last:border-b-0",
        open ? "paper bg-background shadow-[inset_4px_0_0_var(--primary)]" : "hover:bg-accent/60",
      )}
    >
      <label className="flex w-11 shrink-0 items-center justify-center pl-1">
        {done ? (
          <Check aria-label="Resolved" className="size-4 text-success" />
        ) : (
          <>
            <input type="checkbox" checked={picked} onChange={onPick} className="size-4 accent-(--primary)" />
            <span className="sr-only">Pick ticket #{ticket.id}</span>
          </>
        )}
      </label>
      <RouterLink
        to={`/errors/${ticket.id}`}
        aria-current={open ? "true" : undefined}
        className={cn(
          FOCUS_RING,
          "flex min-h-14 min-w-0 flex-1 items-center gap-3 py-1.5 pr-4 focus-visible:-outline-offset-2",
          done && !open && "opacity-80",
        )}
      >
        <StatusIcon tone={ticket.level === "error" ? "bad" : "warn"} className="size-4.5" />
        <span className="min-w-0 flex-1">
          <span className="flex min-w-0 items-center gap-2">
            <span className={cn("truncate font-semibold", !open && "text-primary")}>{ticket.area}</span>
            {ticket.origin === "own" && <Ours />}
          </span>
          <span className="block truncate text-sm text-muted-foreground">{ticket.message}</span>
        </span>
        <span className="shrink-0 text-right text-sm">
          <span className="block font-mono">{ticket.occurrences.toLocaleString()}×</span>
          <span className="block text-muted-foreground">
            {elapsed(ticket.lastSeenAt)}
            <span className="sr-only"> ago</span>
          </span>
        </span>
      </RouterLink>
    </li>
  );
}

/** Marks a ticket from our own scripts or a preview: it never alerts or counts. */
const Ours = () => (
  <span className="flex shrink-0 items-center gap-1.5 text-sm text-muted-foreground">
    <Wrench aria-hidden className="size-4" />
    Ours
  </span>
);

const eventsQuery = (id: number) => ({
  queryKey: ["admin", "error-events", id],
  queryFn: () => adminApi.getErrorEvents(id),
  staleTime: Infinity,
});

function Ticket({
  ticket,
  saving,
  onResolve,
  onMuted,
}: {
  ticket: AdminErrorTicket;
  saving: boolean;
  onResolve: () => void;
  onMuted: (next: AdminErrorTriage) => void;
}) {
  const [muting, setMuting] = useState(false);
  const events = useQuery(eventsQuery(ticket.id));
  const SourceIcon = ticket.source === "server" ? Server : MonitorSmartphone;
  const isDone = ticket.resolvedAt !== null;

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <div className="flex min-w-0 flex-col gap-2">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-muted-foreground">
          <Status tone={ticket.level === "error" ? "bad" : "warn"}>{ticket.level === "error" ? "Error" : "Warning"}</Status>
          <span className="flex items-center gap-1.5">
            <SourceIcon aria-hidden className="size-4" />
            {ticket.source === "server" ? "Server" : "Browser"}
          </span>
          <span className="font-mono">#{ticket.id}</span>
          {ticket.origin === "own" && <Ours />}
          {isDone && <Status tone="ok">Resolved</Status>}
          {ticket.muted && (
            <span className="flex items-center gap-1.5">
              <BellOff aria-hidden className="size-4" />
              Muted
            </span>
          )}
          {ticket.recurrenceOf !== null && (
            <Status tone="warn" icon={RotateCcw}>
              Back after #{ticket.recurrenceOf} was resolved
            </Status>
          )}
        </div>
        <h2 className={cn(FOCAL_TITLE, "break-all")}>
          {ticket.area} {ticket.code && <span className="font-mono text-sm font-normal text-muted-foreground">{ticket.code}</span>}
        </h2>
        <p className="max-w-prose break-words whitespace-pre-wrap">{ticket.message}</p>
        {ticket.source === "client" && (
          <p className="text-sm text-muted-foreground">Reported by a browser, which the server can&apos;t vouch for: a lead, not proof.</p>
        )}
      </div>
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          variant={isDone ? "outline" : "default"}
          size="lg"
          className="max-sm:flex-1"
          title={isDone ? undefined : "Resolve (E)"}
          disabled={saving}
          onClick={onResolve}
        >
          {isDone ? <RotateCcw aria-hidden /> : <Check aria-hidden />}
          {isDone ? "Reopen" : "Resolve"}
        </Button>
        <CopyTicket ticket={ticket} />
        {!ticket.muted && (
          <Button type="button" variant="outline" size="lg" onClick={() => setMuting(true)}>
            <BellOff aria-hidden />
            Mute
          </Button>
        )}
      </div>
      <Facts
        facts={[
          [
            "Happened",
            // All of them this hour: the total says it already.
            `${plural(ticket.occurrences, "time")}${ticket.lastHour && ticket.lastHour < ticket.occurrences ? `, ${lastHourCount(ticket.lastHour)} in the last hour` : ""}`,
          ],
          ["Accounts", ticket.accounts > 0 ? `At least ${ticket.accounts.toLocaleString()}` : "None signed in"],
          ["First seen", when(ticket.firstSeenAt)],
          ["Last seen", when(ticket.lastSeenAt)],
          ticket.pagePath !== null && [
            "Page",
            <Link key="page" href={ticket.pagePath as Route} className={cn(TEXT_LINK, "break-all")}>
              {ticket.pagePath}
            </Link>,
          ],
        ]}
      />
      {events.isError && <ErrorText>{events.error.message}</ErrorText>}
      {events.isPending && <Skeleton className="h-48 w-full" role="status" aria-label="Loading each time it happened" />}
      {events.data && <Events events={events.data} ticket={ticket} />}
      {muting && <MuteTicket ticket={ticket} onClose={() => setMuting(false)} onMuted={onMuted} />}
    </div>
  );
}

/** Every kept time the failure happened: the times on the left, the one picked in full on the right. */
function Events({ events, ticket }: { events: AdminErrorEvent[]; ticket: AdminErrorTicket }) {
  const [at, setAt] = useState(0);
  const event = events[at];
  if (!event) return <p className="text-sm text-muted-foreground">No times kept.</p>;
  return (
    <section aria-labelledby="ticket-events" className="flex min-w-0 flex-col gap-2">
      <h3 id="ticket-events" className={LABEL_TITLE}>
        Each time it happened
        {events.length < ticket.occurrences && <span className="font-normal text-muted-foreground"> newest {events.length} kept</span>}
      </h3>
      <div className="grid min-w-0 gap-x-5 gap-y-3 sm:grid-cols-[auto_minmax(0,1fr)]">
        <ol className="flex max-sm:overflow-x-auto sm:max-h-96 sm:flex-col sm:overflow-y-auto">
          {events.map((e, i) => (
            <li key={e.id} className="shrink-0">
              <button
                type="button"
                aria-pressed={i === at}
                onClick={() => setAt(i)}
                className={cn(
                  FOCUS_RING,
                  "flex min-h-11 w-full items-center px-3 text-left text-sm whitespace-nowrap text-primary focus-visible:-outline-offset-2 max-sm:border-b-3 sm:min-h-8 sm:border-l-3",
                  i === at ? "border-primary bg-muted/60 font-semibold" : "border-primary/20 hover:bg-primary/10",
                )}
              >
                <time dateTime={e.occurredAt}>{when(e.occurredAt, true)}</time>
              </button>
            </li>
          ))}
        </ol>
        <EventDetail key={event.id} event={event} repeats={ticket.message} />
      </div>
    </section>
  );
}

function EventDetail({ event, repeats }: { event: AdminErrorEvent; repeats: string }) {
  const { error, shown, context, request, deployment, ...rest } = event.detail;
  return (
    <div className="flex min-w-0 flex-col gap-4">
      <dl className="grid grid-cols-1 gap-x-6 gap-y-3 text-sm lg:grid-cols-2">
        <div className="min-w-0">
          <dt className="text-muted-foreground">Account</dt>
          <dd className="break-all">
            {event.userId ? (
              <RouterLink to={`/users/${event.userId}/show`} className={TEXT_LINK}>
                {event.userId}
              </RouterLink>
            ) : (
              "Signed out"
            )}
          </dd>
        </div>
        {typeof shown === "string" && (
          <div className="min-w-0">
            <dt className="text-muted-foreground">They saw</dt>
            <dd>{shown}</dd>
          </div>
        )}
        {event.pagePath && (
          <div className="min-w-0">
            <dt className="text-muted-foreground">Page</dt>
            <dd className="break-all">
              <Link href={event.pagePath as Route} className={TEXT_LINK}>
                {event.pagePath}
              </Link>
            </dd>
          </div>
        )}
      </dl>
      {event.message !== repeats && <p className="text-sm break-words whitespace-pre-wrap">{event.message}</p>}
      {typeof error === "object" && error !== null && <ErrorBlock error={error as ErrorShape} label="Error" repeats={event.message} />}
      <Details label="What the code was doing" facts={context} />
      <Details label="Request" facts={request} />
      <Details label="Deployment" facts={deployment} />
      <Details label="Other" facts={rest} />
    </div>
  );
}

/** Facts as they were recorded. Objects and arrays print as JSON, so nothing in the detail is ever hidden. */
function Details({ label, facts }: { label: string; facts: unknown }) {
  if (typeof facts !== "object" || facts === null) return null;
  const entries = Object.entries(facts as Record<string, unknown>).filter(([, v]) => v !== undefined);
  if (entries.length === 0) return null;
  return (
    <section className="flex min-w-0 flex-col gap-1">
      <h4 className={LABEL_TITLE}>{label}</h4>
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-0.5 text-sm">
        {entries.map(([key, value]) => (
          <div key={key} className="contents">
            <dt className="text-muted-foreground">{key}</dt>
            <dd className="break-all">{typeof value === "string" ? value : JSON.stringify(value)}</dd>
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
  return (
    <section className="flex min-w-0 flex-col gap-2">
      <Details label={label} facts={message === repeats ? rest : { ...rest, message }} />
      {/* The stack scrolls inside its own box, so a long frame never widens the page. */}
      {stack && <pre className="max-h-72 overflow-auto border border-seam p-3 font-mono text-xs whitespace-pre">{stack}</pre>}
      {causes?.map((cause, i) => (
        <ErrorBlock key={i} error={cause} label={`Caused by (${i + 1})`} />
      ))}
    </section>
  );
}

/** Copies the ticket and every kept event, in full, as JSON: one paste hands the whole failure to whoever fixes it. */
function CopyTicket({ ticket }: { ticket: AdminErrorTicket }) {
  const queries = useQueryClient();
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  useEffect(() => {
    if (state === "idle") return;
    const timer = setTimeout(() => setState("idle"), COPIED_NOTICE_MS);
    return () => clearTimeout(timer);
  }, [state]);

  async function copy() {
    try {
      const events = await queries.fetchQuery(eventsQuery(ticket.id));
      await navigator.clipboard.writeText(JSON.stringify({ ticket, events }, null, COPY_JSON_INDENT));
      setState("copied");
    } catch {
      // The events didn't load, or clipboard access was refused (an insecure origin, a denied permission).
      setState("failed");
    }
  }

  return (
    <Button type="button" variant="outline" size="lg" onClick={() => void copy()} title="The ticket and every time it happened, as JSON">
      {state === "copied" ? <Check aria-hidden /> : <ClipboardCopy aria-hidden />}
      <span aria-live="polite">{state === "copied" ? "Copied" : state === "failed" ? "Couldn't copy" : "Copy for a fix"}</span>
    </Button>
  );
}

/** Mutes a ticket's area, or only its code there, after asking which. */
function MuteTicket({
  ticket,
  onClose,
  onMuted,
}: {
  ticket: AdminErrorTicket;
  onClose: () => void;
  onMuted: (next: AdminErrorTriage) => void;
}) {
  const [scope, setScope] = useState<"code" | "area">(ticket.code ? "code" : "area");
  const mute = useMutation({
    mutationFn: () => adminApi.muteErrors(ticket.area, scope === "code" ? ticket.code : null),
    onSuccess: (next) => {
      onClose();
      onMuted(next);
    },
  });
  const option = (value: "code" | "area", label: string) => (
    <label className="flex min-h-11 items-center gap-2">
      <input type="radio" name="mute" checked={scope === value} onChange={() => setScope(value)} className="size-4 accent-(--primary)" />
      <span className="break-all">{label}</span>
    </label>
  );
  return (
    <Confirm
      open
      onClose={onClose}
      title="Mute this failure?"
      description="It keeps recording every time it happens, but stops alerting and leaves the counts and the digest. Unmute it from the mutes above the list."
      action="Mute"
      pending={mute.isPending}
      error={mute.error?.message}
      onConfirm={() => mute.mutate()}
    >
      <fieldset className="flex flex-col">
        <legend className="sr-only">What to mute</legend>
        {ticket.code && option("code", `Only ${ticket.code} in ${ticket.area}`)}
        {option("area", `Everything in ${ticket.area}`)}
      </fieldset>
    </Confirm>
  );
}

/** The mutes in force, each with what it covers now and an Unmute. */
function Mutes({
  open,
  onClose,
  triage,
  onChanged,
}: {
  open: boolean;
  onClose: () => void;
  triage: AdminErrorTriage | undefined;
  onChanged: (next: AdminErrorTriage) => void;
}) {
  const unmute = useMutation({ mutationFn: (id: number) => adminApi.unmuteErrors(id), onSuccess: onChanged });
  return (
    <Dialog open={open && (triage?.mutes.length ?? 0) > 0} onOpenChange={(next) => !next && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Muted failures</DialogTitle>
          <DialogDescription>Recorded, but not alerted or counted.</DialogDescription>
        </DialogHeader>
        {unmute.isError && <ErrorText>{unmute.error.message}</ErrorText>}
        <ul className="divide-y divide-seam border-y border-seam">
          {triage?.mutes.map((mute) => (
            <li key={mute.id} className="flex items-center justify-between gap-3 py-1.5">
              <span className="min-w-0">
                <span className="block font-semibold break-all">
                  {mute.area}
                  {mute.code && ` ${mute.code}`}
                </span>
                <span className="block text-muted-foreground">
                  {mute.openCount.toLocaleString()} open, muted by {mute.createdByEmail ?? "a removed admin"}
                </span>
              </span>
              <Button type="button" variant="ghost" size="lg" disabled={unmute.isPending} onClick={() => unmute.mutate(mute.id)}>
                Unmute
              </Button>
            </li>
          ))}
        </ul>
      </DialogContent>
    </Dialog>
  );
}
