"use client";

import { Fragment, useState, type ReactNode } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { ExternalLink, Square } from "lucide-react";
import { cn } from "cn";
import type { ClosedTicket, OpenTicket } from "@mtg/core/tickets";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { buttonVariants } from "@/components/ui/button";
import { ErrorText } from "@/components/ui/error-text";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { Skeleton } from "@/components/ui/skeleton";
import { FOCAL_TITLE, FOCUS_RING, LABEL_TITLE } from "@/lib/constants";
import { Board, Nothing } from "./console/board";
import { ConsolePage } from "./console/page";
import { ListAndSheet, RecordSheet } from "./console/record-sheet";
import { useKeys } from "./console/use-keys";
import { useWide } from "./console/use-wide";
import { useTicketBoard } from "./tickets-board";

/** Problems listed before the rest are summed up: a file in the wrong shape trips one per line. */
const MAX_PROBLEMS_SHOWN = 10;
const OPEN_FILE_URL = "https://github.com/Planeswalker-Industries/mtg-deck-rec/blob/develop/docs/tasks_open.md";

type Shown = "open" | "closed";

/**
 * The project's tickets, read from docs/tasks_open.md and docs/tasks_closed.md. Read-only: the files are the record and
 * change through commits. Open ones stand in priority order under their sections, and the one picked is on paper.
 */
export function TicketsView() {
  const navigate = useNavigate();
  const wide = useWide("split");
  const { id } = useParams();
  const board = useTicketBoard();
  const [shown, setShown] = useState<Shown>("open");
  const data = board.data;
  const open: OpenTicket[] = data?.sections.flatMap((s) => s.tickets) ?? [];
  const list: readonly (OpenTicket | ClosedTicket)[] = shown === "open" ? open : (data?.closed ?? []);
  const index = id ? list.findIndex((t) => t.id === id) : wide && list.length > 0 ? 0 : -1;
  const ticket = list[index];
  const go = (to: number) => (list[to] ? () => void navigate(`/tickets/${list[to]!.id}`, { replace: Boolean(id) }) : undefined);
  const previous = index > 0 ? go(index - 1) : undefined;
  const next = index >= 0 ? go(index + 1) : undefined;
  useKeys({ j: next, k: previous });

  const row = (t: OpenTicket | ClosedTicket) => {
    const here = t.id === ticket?.id;
    return (
      <li
        key={t.id}
        className={cn("border-t border-seam", here ? "paper bg-background shadow-[inset_4px_0_0_var(--primary)]" : "hover:bg-accent/60")}
      >
        <Link
          to={`/tickets/${t.id}`}
          replace={Boolean(id)}
          aria-current={here ? "true" : undefined}
          className={cn(FOCUS_RING, "flex min-h-11 items-baseline gap-3 px-4 py-2 focus-visible:-outline-offset-2 sm:px-5")}
        >
          <span className="w-11 shrink-0 font-mono text-sm text-muted-foreground">{t.id}</span>
          <span className={cn("line-clamp-2 min-w-0 flex-1", !here && "text-primary")}>
            <Inline text={t.title} />
          </span>
          {"items" in t && t.items.length > 0 && <span className="shrink-0 text-sm text-muted-foreground">{t.items.length} to do</span>}
          {"closedOn" in t && t.closedOn && <span className="shrink-0 text-sm text-muted-foreground">{t.closedOn}</span>}
        </Link>
      </li>
    );
  };

  return (
    <ConsolePage
      title="Tickets"
      record={Boolean(id)}
      beside={
        <SegmentedControl<Shown>
          label="Show"
          options={[
            { value: "open", label: data ? `Open ${data.openCount}` : "Open" },
            { value: "closed", label: data ? `Closed ${data.closed.length}` : "Closed" },
          ]}
          value={shown}
          onChange={(value) => {
            setShown(value);
            if (id) void navigate("/tickets", { replace: true });
          }}
        />
      }
      tools={
        data && (
          <>
            <span className="text-sm text-muted-foreground">
              {data.source === "develop" ? "Live from develop" : "This deploy's copy"}, next id{" "}
              <span className="font-mono text-foreground">{data.nextId ?? "unknown"}</span>
            </span>
            <a href={OPEN_FILE_URL} target="_blank" rel="noreferrer" className={buttonVariants({ variant: "ghost", size: "lg" })}>
              <ExternalLink aria-hidden />
              The file
            </a>
          </>
        )
      }
    >
      {board.isError && (
        <Board>
          <ErrorText>{board.error.message}</ErrorText>
        </Board>
      )}
      {board.isPending && <Skeleton className="h-96 w-full" role="status" aria-label="Loading tickets" />}
      {data && data.problems.length > 0 && (
        <Board>
          <Alert variant="warning">
            <AlertTitle>The files break their own format</AlertTitle>
            <AlertDescription>
              <ul className="list-disc pl-5">
                {data.problems.slice(0, MAX_PROBLEMS_SHOWN).map((p, i) => (
                  <li key={i}>{p}</li>
                ))}
                {data.problems.length > MAX_PROBLEMS_SHOWN && (
                  <li>and {(data.problems.length - MAX_PROBLEMS_SHOWN).toLocaleString()} more</li>
                )}
              </ul>
            </AlertDescription>
          </Alert>
        </Board>
      )}
      {data && (
        <ListAndSheet
          list={
            <Board flush label="Tickets">
              {shown === "closed" &&
                (data.closed.length > 0 ? (
                  <ul className="*:first:border-t-0">{data.closed.map(row)}</ul>
                ) : (
                  <Nothing>No ticket is closed yet.</Nothing>
                ))}
              {shown === "open" &&
                data.sections
                  .filter((s) => s.tickets.length > 0)
                  .map((s) => (
                    <section key={s.name} aria-labelledby={`tickets-${s.name.toLowerCase()}`}>
                      <h2 id={`tickets-${s.name.toLowerCase()}`} className={cn(LABEL_TITLE, "px-4 pt-4 pb-2 sm:px-5")}>
                        {s.name} <span className="font-mono font-normal text-muted-foreground">{s.tickets.length}</span>
                      </h2>
                      <ul>{s.tickets.map(row)}</ul>
                    </section>
                  ))}
              {shown === "open" && data.openCount === 0 && <Nothing>No open tickets.</Nothing>}
            </Board>
          }
          sheet={
            ticket && (
              <RecordSheet
                key={ticket.id}
                label={ticket.id}
                listName="Tickets"
                closable={false}
                place={`${index + 1} of ${list.length}`}
                onPrevious={previous}
                onNext={next}
                onClose={() => void navigate("/tickets")}
              >
                <Ticket ticket={ticket} />
              </RecordSheet>
            )
          }
        />
      )}
    </ConsolePage>
  );
}

function Ticket({ ticket }: { ticket: OpenTicket | ClosedTicket }) {
  const meta = "items" in ticket ? ticket.meta : ticket.closedOn && `Closed ${ticket.closedOn}`;
  const paragraphs = "items" in ticket ? ticket.notes : ticket.summary ? [ticket.summary] : [];
  const items = "items" in ticket ? ticket.items : [];
  return (
    <div className="flex max-w-prose min-w-0 flex-col gap-3">
      <div className="flex flex-col gap-1">
        <span className="font-mono text-sm text-muted-foreground">{ticket.id}</span>
        <h2 className={FOCAL_TITLE}>
          <Inline text={ticket.title} />
        </h2>
        {meta && (
          <p className="text-sm text-muted-foreground">
            <Inline text={meta} />
          </p>
        )}
      </div>
      {paragraphs.map((text, i) => (
        <p key={i}>
          <Inline text={text} />
        </p>
      ))}
      {items.length > 0 && (
        <ul aria-label="To do" className="divide-y divide-seam border-y border-seam">
          {items.map((item, i) => (
            <li key={i} className="flex gap-3 py-2.5">
              <Square aria-hidden className="mt-1 size-4 shrink-0 text-muted-foreground" />
              <span className="min-w-0">
                <Inline text={item} />
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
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
