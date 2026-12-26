"use client";

import type { ReactNode } from "react";
import { ArrowDown, ArrowUp, ChevronLeft, ChevronRight } from "lucide-react";
import { cn } from "cn";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { FOCUS_RING, PHONE_HIT_AREA } from "@/lib/constants";
import { Choice } from "./fields";
import { useWide } from "./use-wide";

export interface Sorting<S extends string> {
  sort: S;
  ascending: boolean;
}

export interface Column<Row, S extends string> {
  key: string;
  label: string;
  /** What the server sorts this column by. Every column that can be sorted is. */
  sort?: S;
  /** Figures and dates line up on the right, and sort largest or latest first. */
  figure?: boolean;
  render: (row: Row) => ReactNode;
}

/** Rows drawn while the first page loads. */
const LOADING_ROWS = 8;

const ROW_OPEN = "paper bg-background hover:bg-background";

/**
 * A console table: every column that has a sort is sorted from its head, the first column stays put while the rest
 * scroll sideways, and pressing a row opens it (its first cell holds the link the keyboard uses). On a phone each row is
 * the first column beside the one it is sorted by, with the sorts in a select; rows that open nothing show every column.
 */
export function ConsoleTable<Row, S extends string>({
  label,
  columns,
  rows,
  rowKey,
  openKey,
  onOpen,
  sorting,
  onSort,
  empty,
  busy = false,
}: {
  label: string;
  columns: readonly Column<Row, S>[];
  /** Null while the first page loads. */
  rows: readonly Row[] | null;
  rowKey: (row: Row) => string | number;
  openKey?: string | number | null | undefined;
  onOpen?: (row: Row) => void;
  sorting?: Sorting<S>;
  onSort?: (next: Sorting<S>) => void;
  empty: ReactNode;
  /** A newer page is on its way: the rows on screen fade a little. */
  busy?: boolean;
}) {
  const asTable = useWide("table");
  if (rows === null) {
    return (
      <div role="status" aria-label={`Loading ${label.toLowerCase()}`} className="flex flex-col gap-3 px-4 py-4 sm:px-5">
        {Array.from({ length: LOADING_ROWS }, (_, i) => (
          <Skeleton key={i} className="h-7 w-full" />
        ))}
      </div>
    );
  }
  if (rows.length === 0) return empty;

  const press = (column: Column<Row, S>) => {
    if (!column.sort || !onSort) return;
    const same = sorting?.sort === column.sort;
    onSort({ sort: column.sort, ascending: same ? !sorting.ascending : !column.figure });
  };

  if (!asTable) {
    const [first, ...rest] = columns;
    const shown = rest.find((c) => c.sort !== undefined && c.sort === sorting?.sort) ?? rest[0];
    return (
      <ul aria-label={label} className={cn("divide-y divide-seam transition-opacity", busy && "opacity-60")}>
        {rows.map((row) => {
          const open = openKey === rowKey(row);
          // With a record to open, the row is a way in; without one it is all there is, so it says everything.
          if (!onOpen) {
            return (
              <li key={rowKey(row)} className="flex flex-col gap-1.5 px-4 py-3">
                {first!.render(row)}
                <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 text-sm">
                  {rest.map((column) => {
                    const cell = column.render(row);
                    return cell === null || cell === "" ? null : (
                      <div key={column.key} className="contents">
                        <dt className="text-muted-foreground">{column.label}</dt>
                        <dd className="min-w-0">{cell}</dd>
                      </div>
                    );
                  })}
                </dl>
              </li>
            );
          }
          return (
            <li
              key={rowKey(row)}
              onClick={(e) => !pressedInside(e.target) && onOpen(row)}
              className={cn("flex min-h-14 items-center gap-3 px-4 py-2", open && ROW_OPEN)}
            >
              <div className="min-w-0 flex-1">{first!.render(row)}</div>
              {shown && (
                <div className="shrink-0 text-right text-sm">
                  <span className="block text-xs text-muted-foreground">{shown.label}</span>
                  {shown.render(row)}
                </div>
              )}
              <ChevronRight aria-hidden className="size-4 shrink-0 text-primary" />
            </li>
          );
        })}
      </ul>
    );
  }

  return (
    <div className="min-w-0 overflow-x-auto bg-(--table-ground)">
      {/* Separate borders: a collapsed one is painted under the fixed column's ground and goes missing there. */}
      <table className="w-full border-separate border-spacing-0 text-left text-sm">
        <caption className="sr-only">{label}</caption>
        <thead>
          <tr className="*:border-b *:border-foreground/20">
            {columns.map((column, i) => {
              const on = column.sort !== undefined && sorting?.sort === column.sort;
              const Arrow = sorting?.ascending ? ArrowUp : ArrowDown;
              return (
                <th
                  key={column.key}
                  scope="col"
                  aria-sort={on ? (sorting.ascending ? "ascending" : "descending") : undefined}
                  className={cn(
                    "px-3 h-10 align-middle font-normal whitespace-nowrap",
                    CELL_EDGE,
                    column.figure && "text-right",
                    i === 0 && STAYS,
                  )}
                >
                  {column.sort && onSort ? (
                    <button
                      type="button"
                      onClick={() => press(column)}
                      className={cn(
                        FOCUS_RING,
                        PHONE_HIT_AREA,
                        "group inline-flex items-center gap-1 rounded-md font-semibold text-primary",
                        column.figure && "flex-row-reverse",
                      )}
                    >
                      <span className={cn("underline-offset-4 group-hover:underline", on && "text-foreground")}>{column.label}</span>
                      <Arrow aria-hidden className={cn("size-3.5", on ? "text-foreground" : "opacity-0 group-hover:opacity-50")} />
                    </button>
                  ) : (
                    <span className="text-muted-foreground">{column.label}</span>
                  )}
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody className={cn("transition-opacity", busy && "opacity-60")}>
          {rows.map((row) => {
            const open = openKey === rowKey(row);
            return (
              <tr
                key={rowKey(row)}
                aria-current={open ? "true" : undefined}
                onClick={onOpen ? (e) => !pressedInside(e.target) && onOpen(row) : undefined}
                className={cn(
                  "*:border-b *:border-seam last:*:border-b-0",
                  onOpen && "cursor-pointer hover:bg-accent/60",
                  open && ROW_OPEN,
                )}
              >
                {columns.map((column, i) => (
                  <td
                    key={column.key}
                    className={cn(
                      "h-12 px-3 py-1.5",
                      CELL_EDGE,
                      column.figure && "text-right whitespace-nowrap",
                      i === 0 && cn(STAYS, open && "bg-background shadow-[inset_4px_0_0_var(--primary)] lg:bg-transparent"),
                    )}
                  >
                    {column.render(row)}
                  </td>
                ))}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

const CELL_EDGE = "first:pl-4 last:pr-4 sm:first:pl-5 sm:last:pr-5";
/** The first column holds still while the others pass under it. */
const STAYS = "sticky left-0 z-10 bg-(--ground) in-[.sheet]:lg:bg-transparent";

/** A press on a link or a button inside a row is that control's, not the row's. */
const pressedInside = (target: EventTarget) => target instanceof Element && target.closest("a, button, input, label") !== null;

/** The sorts as a select, for phones, and beside a list whose columns are cut short by an open record. */
export function SortChoice<Row, S extends string>({
  columns,
  sorting,
  onSort,
  className,
}: {
  columns: readonly Column<Row, S>[];
  sorting: Sorting<S>;
  onSort: (next: Sorting<S>) => void;
  className?: string;
}) {
  const sorted = columns.filter((c) => c.sort !== undefined);
  const Arrow = sorting.ascending ? ArrowUp : ArrowDown;
  return (
    <div className={cn("flex items-center gap-1", className)}>
      <Choice
        label="Sort by"
        value={sorting.sort}
        options={sorted.map((c) => ({ value: c.sort!, label: c.label }))}
        onChange={(sort) => onSort({ sort, ascending: !sorted.find((c) => c.sort === sort)?.figure })}
      />
      <Button
        type="button"
        variant="ghost"
        size="icon-lg"
        aria-label={sorting.ascending ? "Lowest or earliest first" : "Highest or latest first"}
        onClick={() => onSort({ ...sorting, ascending: !sorting.ascending })}
      >
        <Arrow aria-hidden />
      </Button>
    </div>
  );
}

/** "51 to 100 of 724", and the way to the pages beside it. */
export function Pager({
  offset,
  limit,
  total,
  onOffset,
}: {
  offset: number;
  limit: number;
  total: number;
  onOffset: (offset: number) => void;
}) {
  if (total === 0) return null;
  const last = Math.min(total, offset + limit);
  return (
    <div className="flex items-center justify-between gap-3 border-t border-foreground/20 px-4 py-2 text-sm sm:px-5">
      <p aria-live="polite" className="text-muted-foreground">
        {(offset + 1).toLocaleString()} to {last.toLocaleString()} of {total.toLocaleString()}
      </p>
      {total > limit && (
        <div className="flex gap-1">
          <Button type="button" variant="ghost" size="lg" disabled={offset === 0} onClick={() => onOffset(Math.max(0, offset - limit))}>
            <ChevronLeft aria-hidden />
            Previous
          </Button>
          <Button type="button" variant="ghost" size="lg" disabled={last >= total} onClick={() => onOffset(offset + limit)}>
            Next
            <ChevronRight aria-hidden />
          </Button>
        </div>
      )}
    </div>
  );
}
