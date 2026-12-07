"use client";

import { Fragment, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { Title, useDataProvider } from "react-admin";
import { ChevronRight, Square, TriangleAlert } from "lucide-react";
import type { ClosedTicket, OpenTicket, TicketSection } from "@mtg/core/tickets";
import { ErrorText } from "@/components/ui/error-text";
import { Skeleton } from "@/components/ui/skeleton";
import { TEXT_LINK } from "@/lib/constants";
import type { AdminDataProvider } from "./data-provider";

const SECTION = "flex min-w-0 flex-col gap-2 border-t border-seam pt-4 first:border-t-0 first:pt-0";
const SECTION_HEADING = "font-heading text-lg leading-none font-semibold";
/** A tappable row: a phone's 44 px touch target. */
const ROW = "flex min-h-11 cursor-pointer list-none items-baseline gap-3 py-2 [&::-webkit-details-marker]:hidden";
/** Placeholder blocks while the files are read. */
const SKELETON_SECTIONS = 3;
/** The ticket list changes only with a deploy, so the menu's count and the screen share one read for this long. */
const TICKETS_STALE_MS = 300_000;
/** Problems listed before the rest are summed up: a file in the wrong shape trips one per line. */
const MAX_PROBLEMS_SHOWN = 10;
/** Where the list lives, for the note under the title. */
const OPEN_FILE_URL = "https://github.com/Planeswalker-Industries/mtg-deck-rec/blob/develop/docs/tasks_open.md";

export const TICKETS_QUERY = ["admin", "tickets"] as const;

/** The ticket board, shared by this screen and the menu's count. */
export function useTicketBoard() {
  const dataProvider = useDataProvider<AdminDataProvider>();
  return useQuery({ queryKey: TICKETS_QUERY, queryFn: () => dataProvider.getTickets(), staleTime: TICKETS_STALE_MS });
}

/**
 * The project's ticket list, read from docs/tasks_open.md and docs/tasks_closed.md (live from `develop` on Vercel,
 * this deploy's copy locally or when GitHub doesn't answer). Read-only: the files
 * are the record, and they change through commits, not here. Open tickets in priority order under Now, Next, Waiting
 * and Later; closed ones folded at the bottom, newest first.
 */
export function TicketsView() {
  const board = useTicketBoard();
  const data = board.data;

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <Title title="Tickets" />
      {board.isError && <ErrorText>{board.error.message}</ErrorText>}
      {!data && !board.isError && (
        <div className="flex flex-col gap-4" role="status" aria-label="Loading tickets">
          {Array.from({ length: SKELETON_SECTIONS }, (_, i) => (
            <Skeleton key={i} className="h-24 w-full" />
          ))}
        </div>
      )}
      {data && (
        <>
          <section aria-label="Open tickets" className="flex flex-wrap items-end gap-x-8 gap-y-3">
            <p className="flex items-baseline gap-2">
              <span className="font-mono text-4xl leading-none">{data.openCount}</span>
              <span className="text-sm text-muted-foreground">open</span>
            </p>
            <ul className="flex flex-wrap gap-x-5 gap-y-1 text-sm">
              {data.sections.map((s) => (
                <li key={s.name}>
                  {s.name} <span className="font-mono">{s.tickets.length}</span>
                </li>
              ))}
              <li className="text-muted-foreground">
                Closed <span className="font-mono">{data.closed.length}</span>
              </li>
            </ul>
            <p className="w-full text-sm text-muted-foreground">
              The order is the priority. {data.source === "develop" ? "Live from the " : "From this deploy's copy of the "}
              <a href={OPEN_FILE_URL} className={TEXT_LINK} target="_blank" rel="noreferrer">
                ticket files
              </a>
              {data.source === "develop" ? " on develop" : ""}; the next new id is{" "}
              <span className="font-mono">{data.nextId ?? "unknown"}</span>.
            </p>
          </section>
          {data.problems.length > 0 && <Problems problems={data.problems} />}
          {data.sections.map((s) => (
            <OpenSection key={s.name} section={s} />
          ))}
          <ClosedSection closed={data.closed} />
        </>
      )}
    </div>
  );
}

function Problems({ problems }: { problems: string[] }) {
  return (
    <section aria-labelledby="tickets-problems" className="flex flex-col gap-1 text-sm">
      <h2 id="tickets-problems" className="flex items-center gap-1.5 font-semibold text-warning">
        <TriangleAlert aria-hidden className="size-4" /> The files break their own format
      </h2>
      <ul className="list-disc pl-5">
        {problems.slice(0, MAX_PROBLEMS_SHOWN).map((p, i) => (
          <li key={i}>{p}</li>
        ))}
        {problems.length > MAX_PROBLEMS_SHOWN && <li>and {(problems.length - MAX_PROBLEMS_SHOWN).toLocaleString()} more</li>}
      </ul>
    </section>
  );
}

function OpenSection({ section }: { section: TicketSection }) {
  const headingId = `tickets-${section.name.toLowerCase()}`;
  return (
    <section aria-labelledby={headingId} className={SECTION}>
      <h2 id={headingId} className={SECTION_HEADING}>
        {section.name} <span className="font-sans text-sm font-normal text-muted-foreground">{section.tickets.length}</span>
      </h2>
      <ul className="flex flex-col divide-y divide-seam">
        {section.tickets.map((t) => (
          <li key={t.id}>{t.meta === null && !t.items.length && !t.notes.length ? <LaterRow ticket={t} /> : <TicketRow ticket={t} />}</li>
        ))}
      </ul>
    </section>
  );
}

function TicketRow({ ticket }: { ticket: OpenTicket }) {
  return (
    <details className="group">
      <summary className={ROW}>
        <ChevronRight aria-hidden className="size-4 shrink-0 self-center text-primary transition-transform group-open:rotate-90" />
        <span className="w-12 shrink-0 font-mono text-sm text-muted-foreground">{ticket.id}</span>
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="font-semibold">
            <Inline text={ticket.title} />
          </span>
          {ticket.meta && (
            <span className="text-sm text-muted-foreground">
              <Inline text={ticket.meta} />
            </span>
          )}
        </span>
        {ticket.items.length > 0 && (
          <span className="shrink-0 text-sm text-muted-foreground">
            <span className="font-mono">{ticket.items.length}</span> to do
          </span>
        )}
      </summary>
      <div className="flex max-w-prose flex-col gap-2 pb-3 pl-7 text-sm sm:pl-[4.75rem]">
        {ticket.notes.map((n, i) => (
          <p key={i}>
            <Inline text={n} />
          </p>
        ))}
        {ticket.items.length > 0 && (
          <ul className="flex flex-col gap-1.5">
            {ticket.items.map((item, i) => (
              <li key={i} className="flex gap-2">
                <Square aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
                <span className="min-w-0">
                  <Inline text={item} />
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </details>
  );
}

function LaterRow({ ticket }: { ticket: OpenTicket }) {
  return (
    <div className="flex items-baseline gap-3 py-2 pl-7">
      <span className="w-12 shrink-0 font-mono text-sm text-muted-foreground">{ticket.id}</span>
      <span className="min-w-0 text-sm">
        <Inline text={ticket.title} />
      </span>
    </div>
  );
}

function ClosedSection({ closed }: { closed: ClosedTicket[] }) {
  return (
    <section aria-label="Closed tickets" className={SECTION}>
      <details className="group">
        <summary className={ROW}>
          <ChevronRight aria-hidden className="size-4 shrink-0 self-center text-primary transition-transform group-open:rotate-90" />
          <span className={SECTION_HEADING}>
            Closed <span className="font-sans text-sm font-normal text-muted-foreground">{closed.length}</span>
          </span>
        </summary>
        <ul className="flex flex-col divide-y divide-seam">
          {closed.map((t) => (
            <li key={t.id} className="flex items-baseline gap-3 py-2 pl-7 text-sm">
              <span className="w-12 shrink-0 font-mono text-muted-foreground">{t.id}</span>
              <span className="min-w-0 flex-1">
                <span className="font-semibold">
                  <Inline text={t.title} />
                </span>
                {t.summary && (
                  <span className="text-muted-foreground">
                    {" "}
                    <Inline text={t.summary} />
                  </span>
                )}
              </span>
              {t.closedOn && <span className="hidden shrink-0 font-mono text-xs text-muted-foreground sm:inline">{t.closedOn}</span>}
            </li>
          ))}
        </ul>
      </details>
    </section>
  );
}

/** The two inline marks the ticket files use: `code` and **bold**. Everything else is plain text. */
function Inline({ text }: { text: string }): ReactNode {
  return text.split(/(`[^`]+`|\*\*[^*]+\*\*)/).map((part, i) => {
    if (part.startsWith("`") && part.endsWith("`") && part.length > 1)
      return (
        <code key={i} className="font-mono break-words">
          {part.slice(1, -1)}
        </code>
      );
    if (part.startsWith("**") && part.endsWith("**") && part.length > 3) return <strong key={i}>{part.slice(2, -2)}</strong>;
    return <Fragment key={i}>{part}</Fragment>;
  });
}
