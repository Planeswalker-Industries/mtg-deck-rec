"use client";

import type { Route } from "next";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Title, useDataProvider } from "react-admin";
import { Link as RouterLink, useSearchParams } from "react-router-dom";
import {
  BellOff,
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
import {
  MAX_ERROR_AREA_CHARS,
  type AdminErrorEvent,
  type AdminErrorMute,
  type AdminErrorMuted,
  type AdminErrorSort,
  type AdminErrorTicket,
  type AdminErrorTicketPage,
  type AdminErrorTriage,
} from "@/lib/admin/types";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { ErrorText } from "@/components/ui/error-text";
import { Skeleton } from "@/components/ui/skeleton";
import { TEXT_LINK, TOGGLE_OFF, TOGGLE_ON } from "@/lib/constants";
import type { AdminDataProvider, AdminErrorFilter } from "./data-provider";
import { OPEN_COUNTS_QUERY } from "./open-counts";
import { useEditPages, useOffsetPages } from "./paged";

/** Rows drawn while the first page loads: enough to fill a phone screen. */
const SKELETON_ROWS = 3;

/** How long the copy button shows its check before it reads as a clipboard again. */
const COPIED_NOTICE_MS = 2000;
/** Indent for the copied JSON: readable when pasted into a chat or an issue. */
const COPY_JSON_INDENT = 2;

const WHEN = new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeStyle: "medium" });

/** The list as it opens: open tickets, muted ones left out, most recently seen first. */
const DEFAULT_FILTER: AdminErrorFilter = { openOnly: true, level: null, source: null, area: null, muted: "hide", sort: "last_seen" };

/**
 * The filter a link opens the list with: `?area=` narrows to an area, `open=all` keeps resolved tickets and
 * `muted=all` muted ones (a feedback report links to the tickets around it this way). Anything else is the default.
 */
function filterFromAddress(params: URLSearchParams): AdminErrorFilter {
  const area = params.get("area");
  return {
    ...DEFAULT_FILTER,
    ...(area && area.length <= MAX_ERROR_AREA_CHARS ? { area } : {}),
    ...(params.get("open") === "all" ? { openOnly: false } : {}),
    ...(params.get("muted") === "all" ? { muted: "all" as const } : {}),
  };
}

const ticketsKey = (filter: AdminErrorFilter) => ["admin", "error-tickets", filter] as const;
const TRIAGE_QUERY = ["admin", "error-triage"] as const;

/** A native select in the toggles' espresso: compact, and as large as a touch target on a phone. */
const SELECT =
  "min-h-11 rounded-md border border-primary bg-sleeve px-3 text-sm text-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary sm:min-h-9";

/**
 * Error tickets for platform admins. A ticket is one kind of failure; Details opens every kept time it happened, with
 * the stack, what the visitor saw, the request and the deployment. Filters narrow by level, source and area, and sort
 * by last seen or by occurrences. Tickets can be resolved one at a time or picked and resolved together. Resolving
 * keeps a ticket in place, marked, until the list reloads, so a slip can be undone where it happened.
 *
 * A mute (an area, or one code in it) is for a failure that is known and accepted: its tickets keep recording, but
 * don't alert or count in the badge, and the list hides them unless asked.
 */
export function ErrorsView() {
  const router = useRouter();
  const dataProvider = useDataProvider<AdminDataProvider>();
  const queryClient = useQueryClient();
  const [params] = useSearchParams();
  const [filter, setFilter] = useState<AdminErrorFilter>(() => filterFromAddress(params));
  const key = ticketsKey(filter);
  const {
    query,
    rows: tickets,
    total,
  } = useOffsetPages(
    key,
    (offset) => dataProvider.getErrorTickets(filter, offset),
    (page: AdminErrorTicketPage) => page.tickets,
    filter.openOnly ? (t) => t.resolvedAt === null : undefined,
  );
  const triage = useQuery({ queryKey: TRIAGE_QUERY, queryFn: () => dataProvider.getErrorTriage() });
  const edit = useEditPages<AdminErrorTicketPage>(key);
  const [saving, setSaving] = useState<number | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [picked, setPicked] = useState<ReadonlySet<number>>(new Set());
  const [bulkSaving, setBulkSaving] = useState(false);

  /** A new filter is a new list: nothing picked on the old one carries over. */
  function applyFilter(next: AdminErrorFilter) {
    setFilter(next);
    setPicked(new Set());
  }
  const update = (change: Partial<AdminErrorFilter>) => applyFilter({ ...filter, ...change });

  /** After a resolve or a mute: the badge, the server-rendered header and the filter's counts read again. */
  function refreshAround() {
    void queryClient.invalidateQueries({ queryKey: OPEN_COUNTS_QUERY });
    void queryClient.invalidateQueries({ queryKey: TRIAGE_QUERY });
    router.refresh();
  }

  async function setResolved(ticket: AdminErrorTicket, resolved: boolean) {
    setSaving(ticket.id);
    try {
      await dataProvider.setErrorResolved(ticket.id, resolved);
      setProblem(null);
      if (resolved) unpick([ticket.id]);
      const resolvedAt = resolved ? new Date().toISOString() : null;
      edit((page) => ({
        tickets: page.tickets.map((t) => (t.id === ticket.id ? { ...t, resolvedAt } : t)),
        // The Open count follows the change at once; All counts every ticket either way.
        total: filter.openOnly ? page.total + (resolved ? -1 : 1) : page.total,
      }));
      refreshAround();
    } catch (error) {
      setProblem(error instanceof Error ? error.message : "That didn't work.");
    } finally {
      setSaving(null);
    }
  }

  async function resolvePicked() {
    const ids = pickedOpen;
    setBulkSaving(true);
    try {
      const { resolved } = await dataProvider.resolveErrors(ids);
      setProblem(null);
      const resolvedAt = new Date().toISOString();
      const done = new Set(ids);
      edit((page) => ({
        tickets: page.tickets.map((t) => (done.has(t.id) && t.resolvedAt === null ? { ...t, resolvedAt } : t)),
        total: filter.openOnly ? page.total - resolved : page.total,
      }));
      unpick(ids);
      refreshAround();
    } catch (error) {
      setProblem(error instanceof Error ? error.message : "That didn't work.");
    } finally {
      setBulkSaving(false);
    }
  }

  const pickable = (tickets ?? []).filter((t) => t.resolvedAt === null).map((t) => t.id);
  const allPicked = pickable.length > 0 && pickable.every((id) => picked.has(id));
  // Only what can still be resolved here counts: a ticket resolved on its own or hidden by a mute keeps no tick.
  const pickedOpen = pickable.filter((id) => picked.has(id));
  function unpick(ids: readonly number[]) {
    setPicked((was) => new Set([...was].filter((id) => !ids.includes(id))));
  }
  function togglePick(id: number) {
    setPicked((was) => {
      const next = new Set(was);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  const shownProblem = problem ?? (query.isError ? query.error.message : triage.isError ? triage.error.message : null);
  const filtered = filter.level !== null || filter.source !== null || filter.area !== null || filter.muted !== "hide";

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <Title title="Error tickets" />
      <p className="max-w-prose text-sm text-muted-foreground">
        Every failure the site hit, on the server or in a visitor&apos;s browser, one ticket per kind. Accounts show by id, never by email.
        A browser&apos;s report says what that browser claimed: treat it as a lead, not proof.
      </p>

      <div className="flex flex-wrap items-center gap-2">
        <div role="group" aria-label="Show" className="flex gap-1">
          {([true, false] as const).map((openOnly) => (
            <button
              key={String(openOnly)}
              type="button"
              aria-pressed={filter.openOnly === openOnly}
              onClick={() => update({ openOnly })}
              className={cn(
                "min-h-11 rounded-md px-4 text-sm font-normal transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary sm:min-h-9",
                filter.openOnly === openOnly ? TOGGLE_ON : TOGGLE_OFF,
              )}
            >
              {openOnly ? "Open" : "All"}
            </button>
          ))}
        </div>
        <select
          aria-label="Level"
          value={filter.level ?? ""}
          onChange={(e) => update({ level: (e.target.value || null) as AdminErrorFilter["level"] })}
          className={SELECT}
        >
          <option value="">Errors and warnings</option>
          <option value="error">Errors</option>
          <option value="warning">Warnings</option>
        </select>
        <select
          aria-label="Where"
          value={filter.source ?? ""}
          onChange={(e) => update({ source: (e.target.value || null) as AdminErrorFilter["source"] })}
          className={SELECT}
        >
          <option value="">Server and browser</option>
          <option value="server">Server</option>
          <option value="client">Browser</option>
        </select>
        <select
          aria-label="Area"
          value={filter.area ?? ""}
          onChange={(e) => update({ area: e.target.value || null })}
          className={cn(SELECT, "max-w-full")}
        >
          <option value="">Every area</option>
          {filter.area !== null && !triage.data?.areas.some((a) => a.area === filter.area) && (
            <option value={filter.area}>{filter.area}</option>
          )}
          {triage.data?.areas.map((a) => (
            <option key={a.area} value={a.area}>
              {`${a.area} (${a.openCount} open${a.muted ? ", muted" : ""})`}
            </option>
          ))}
        </select>
        <select
          aria-label="Muted tickets"
          value={filter.muted}
          onChange={(e) => update({ muted: e.target.value as AdminErrorMuted })}
          className={SELECT}
        >
          <option value="hide">Hide muted</option>
          <option value="only">Only muted</option>
          <option value="all">Muted and not</option>
        </select>
        <select
          aria-label="Sort"
          value={filter.sort}
          onChange={(e) => update({ sort: e.target.value as AdminErrorSort })}
          className={SELECT}
        >
          <option value="last_seen">Last seen first</option>
          <option value="occurrences">Most occurrences first</option>
        </select>
        {filtered && (
          <Button
            type="button"
            variant="ghost"
            className="h-11 px-3 sm:h-9"
            onClick={() => applyFilter({ ...DEFAULT_FILTER, openOnly: filter.openOnly })}
          >
            Clear filters
          </Button>
        )}
        {total !== null && (
          <p aria-live="polite" className="text-xs text-muted-foreground tabular-nums">
            {total.toLocaleString()} {filter.openOnly ? "open" : "in all"}
            {filtered && " that match"}
          </p>
        )}
      </div>

      {triage.data && triage.data.mutes.length > 0 && (
        <MutesPanel mutes={triage.data.mutes} onChanged={(next) => queryClient.setQueryData(TRIAGE_QUERY, next)} onAfter={refreshAround} />
      )}

      {shownProblem && <ErrorText>{shownProblem}</ErrorText>}

      <div className="flex min-w-0 flex-col gap-4 border-t border-seam pt-4">
        {pickable.length > 0 && (
          <div className="flex flex-wrap items-center gap-3">
            <label className="flex min-h-11 items-center gap-2 text-sm sm:min-h-9">
              <input
                type="checkbox"
                checked={allPicked}
                onChange={() => setPicked(allPicked ? new Set() : new Set(pickable))}
                className="size-4 accent-(--primary)"
              />
              Pick every open ticket shown
            </label>
            {pickedOpen.length > 0 && (
              <Button
                type="button"
                variant="outline"
                className="h-11 px-4 sm:h-9"
                disabled={bulkSaving}
                onClick={() => void resolvePicked()}
              >
                Resolve {pickedOpen.length} {pickedOpen.length === 1 ? "ticket" : "tickets"}
              </Button>
            )}
          </div>
        )}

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
            {filtered ? "No ticket matches." : filter.openOnly ? "No open tickets." : "No tickets yet."}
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
                saving={saving === ticket.id || bulkSaving}
                picked={picked.has(ticket.id)}
                onPick={() => togglePick(ticket.id)}
                onResolve={(resolved) => void setResolved(ticket, resolved)}
                onMuted={(next) => {
                  queryClient.setQueryData(TRIAGE_QUERY, next);
                  // Hidden by default from now on: the list reads again under the same filter.
                  void queryClient.invalidateQueries({ queryKey: ["admin", "error-tickets"] });
                  refreshAround();
                }}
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

/** The mutes in force, each with what it covers now and an Unmute. */
function MutesPanel({
  mutes,
  onChanged,
  onAfter,
}: {
  mutes: AdminErrorMute[];
  onChanged: (next: AdminErrorTriage) => void;
  onAfter: () => void;
}) {
  const dataProvider = useDataProvider<AdminDataProvider>();
  const queryClient = useQueryClient();
  const unmute = useMutation({
    mutationFn: (id: number) => dataProvider.unmuteErrors(id),
    onSuccess: (next) => {
      onChanged(next);
      void queryClient.invalidateQueries({ queryKey: ["admin", "error-tickets"] });
      onAfter();
    },
  });

  return (
    <section aria-labelledby="error-mutes" className="flex min-w-0 flex-col gap-2 border-t border-seam pt-3">
      <h2 id="error-mutes" className="flex items-center gap-1.5 text-sm font-semibold">
        <BellOff aria-hidden className="size-4" />
        Muted
      </h2>
      <ul className="flex flex-col gap-1">
        {mutes.map((mute) => (
          <li key={mute.id} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-sm">
            <span className="min-w-0 break-all">
              <span className="font-semibold">{mute.area}</span>
              {mute.code ? (
                <span className="text-muted-foreground"> · {mute.code}</span>
              ) : (
                <span className="text-muted-foreground"> · every code</span>
              )}
              <span className="text-xs text-muted-foreground">
                {" "}
                · {mute.openCount.toLocaleString()} open · by {mute.createdByEmail ?? "a removed admin"}
              </span>
            </span>
            <Button
              type="button"
              variant="ghost"
              className="h-11 px-3 sm:h-8"
              disabled={unmute.isPending}
              onClick={() => unmute.mutate(mute.id)}
            >
              Unmute
            </Button>
          </li>
        ))}
      </ul>
      {unmute.isError && <ErrorText className="text-xs">{unmute.error.message}</ErrorText>}
    </section>
  );
}

/** Mutes a ticket's area, or only its code there, after asking which. */
function MuteDialog({
  ticket,
  open,
  onClose,
  onMuted,
}: {
  ticket: AdminErrorTicket;
  open: boolean;
  onClose: () => void;
  onMuted: (next: AdminErrorTriage) => void;
}) {
  const dataProvider = useDataProvider<AdminDataProvider>();
  const [scope, setScope] = useState<"code" | "area">(ticket.code ? "code" : "area");
  const mute = useMutation({
    mutationFn: () => dataProvider.muteErrors(ticket.area, scope === "code" ? ticket.code : null),
    onSuccess: (next) => {
      onMuted(next);
      onClose();
    },
  });

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (next) return;
        mute.reset();
        onClose();
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Mute this failure?</DialogTitle>
          <DialogDescription>
            Its tickets keep recording every time it happens, but stop alerting, leave the header&apos;s count and the digest, and are
            hidden here unless you show muted ones. Unmute it from the Muted list above the tickets.
          </DialogDescription>
        </DialogHeader>
        <fieldset className="flex flex-col gap-1 text-sm">
          <legend className="sr-only">What to mute</legend>
          {ticket.code && (
            <label className="flex min-h-11 items-center gap-2">
              <input
                type="radio"
                name={`mute-${ticket.id}`}
                checked={scope === "code"}
                onChange={() => setScope("code")}
                className="accent-(--primary)"
              />
              <span className="break-all">
                {ticket.area} · {ticket.code} only
              </span>
            </label>
          )}
          <label className="flex min-h-11 items-center gap-2">
            <input
              type="radio"
              name={`mute-${ticket.id}`}
              checked={scope === "area"}
              onChange={() => setScope("area")}
              className="accent-(--primary)"
            />
            <span className="break-all">Everything in {ticket.area}</span>
          </label>
        </fieldset>
        {mute.isError && <ErrorText>{mute.error.message}</ErrorText>}
        <DialogFooter>
          <DialogClose asChild>
            <Button type="button" variant="outline">
              Cancel
            </Button>
          </DialogClose>
          <Button type="button" disabled={mute.isPending} onClick={() => mute.mutate()}>
            Mute
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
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

function TicketRow({
  ticket,
  saving,
  picked,
  onPick,
  onResolve,
  onMuted,
}: {
  ticket: AdminErrorTicket;
  saving: boolean;
  picked: boolean;
  onPick: () => void;
  onResolve: (resolved: boolean) => void;
  onMuted: (next: AdminErrorTriage) => void;
}) {
  const dataProvider = useDataProvider<AdminDataProvider>();
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [muting, setMuting] = useState(false);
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
        {ticket.resolvedAt === null && (
          <label className="-my-3 flex min-h-11 items-center pr-1 sm:my-0 sm:min-h-0">
            <input type="checkbox" checked={picked} onChange={onPick} className="size-4 accent-(--primary)" />
            <span className="sr-only">Pick ticket #{ticket.id}</span>
          </label>
        )}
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
        {ticket.muted && (
          <span className="flex items-center gap-1 font-semibold">
            <BellOff aria-hidden className="size-3.5" />
            Muted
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

      {/* One line of facts rather than a four-row table: how often, when first and last, and where. */}
      <p className="flex flex-wrap items-baseline gap-x-3 gap-y-1 text-xs text-muted-foreground">
        <span>
          <span className="font-mono text-foreground">{ticket.occurrences.toLocaleString()}</span>{" "}
          {ticket.occurrences === 1 ? "time" : "times"}
          {ticket.accounts > 0 && (
            <>
              , by at least <span className="font-mono text-foreground">{ticket.accounts}</span> signed-in{" "}
              {ticket.accounts === 1 ? "account" : "accounts"}
            </>
          )}
        </span>
        <span>
          First{" "}
          <time dateTime={ticket.firstSeenAt} className="text-foreground">
            {WHEN.format(new Date(ticket.firstSeenAt))}
          </time>
        </span>
        <span>
          Last{" "}
          <time dateTime={ticket.lastSeenAt} className="text-foreground">
            {WHEN.format(new Date(ticket.lastSeenAt))}
          </time>
        </span>
        {ticket.pagePath && (
          <span className="min-w-0">
            On{" "}
            <Link href={ticket.pagePath as Route} className={cn(TEXT_LINK, "break-all")}>
              {ticket.pagePath}
            </Link>
          </span>
        )}
      </p>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1">
          <Button type="button" variant="ghost" className="h-11 px-3" aria-expanded={open} aria-controls={detailsId} onClick={toggle}>
            <ChevronDown aria-hidden className={cn("size-4 transition-transform", open && "rotate-180")} />
            Details
          </Button>
          <CopyTicketButton ticket={ticket} loadEvents={loadEvents} />
          {!ticket.muted && (
            <Button type="button" variant="ghost" className="h-11 px-3" onClick={() => setMuting(true)}>
              <BellOff aria-hidden className="size-4" />
              Mute
            </Button>
          )}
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

      {muting && <MuteDialog ticket={ticket} open={muting} onClose={() => setMuting(false)} onMuted={onMuted} />}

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
        <dd className="min-w-0 break-all">
          {event.userId ? (
            <RouterLink to={`/users/${event.userId}/show`} className={TEXT_LINK}>
              {event.userId}
            </RouterLink>
          ) : (
            "signed out"
          )}
        </dd>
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
