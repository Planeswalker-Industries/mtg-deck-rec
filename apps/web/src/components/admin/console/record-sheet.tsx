"use client";

import { useEffect, useRef, type ReactNode } from "react";
import { ChevronDown, ChevronLeft, ChevronUp, X } from "lucide-react";
import { cn } from "cn";
import { Button } from "@/components/ui/button";
import { Sheet } from "@/components/ui/sheet";
import { useWide } from "./use-wide";

/** How the width is shared with the open record: more of it goes to a record that holds a table of its own. */
const COLUMNS = {
  narrow: "lg:grid-cols-[minmax(0,1fr)_minmax(0,25rem)]",
  even: "lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]",
  wide: "lg:grid-cols-[minmax(0,1fr)_minmax(0,34rem)] 2xl:grid-cols-[minmax(0,1fr)_minmax(0,44rem)]",
  form: "lg:grid-cols-[minmax(0,15rem)_minmax(0,1fr)]",
} as const;

/**
 * A list on its board with the open record on paper beside it. Below `lg` the record takes the screen and the list
 * waits behind Back, where it was: its scroll position comes back with it. Focus moves to a record as it opens and back to
 * what opened it as it closes, so the keyboard isn't left in a list that has gone.
 */
export function ListAndSheet({ list, sheet, split = "even" }: { list: ReactNode; sheet: ReactNode; split?: keyof typeof COLUMNS }) {
  const wide = useWide("split");
  const open = Boolean(sheet);
  const listAt = useRef(0);
  const wasOpen = useRef(open);
  /** What was pressed to open the record: focus goes back to it on close. */
  const opener = useRef<HTMLElement | null>(null);
  const frame = useRef<HTMLDivElement>(null);
  const focusWas = useRef(open);

  useEffect(() => {
    if (focusWas.current === open) return;
    focusWas.current = open;
    if (open) {
      const active = document.activeElement;
      opener.current = active instanceof HTMLElement && frame.current?.contains(active) ? active : null;
      frame.current?.querySelector<HTMLElement>("[data-record]")?.focus({ preventScroll: true });
    } else if (opener.current?.isConnected) opener.current.focus({ preventScroll: true });
  }, [open]);

  useEffect(() => {
    if (wide || wasOpen.current === open) {
      wasOpen.current = open;
      return;
    }
    if (open) {
      listAt.current = window.scrollY;
      window.scrollTo(0, 0);
    } else window.scrollTo(0, listAt.current);
    wasOpen.current = open;
  }, [open, wide]);

  return (
    <div ref={frame} className={cn("grid min-w-0 grid-cols-1 items-start", open && COLUMNS[split])}>
      <div className={cn("min-w-0", open && "max-lg:hidden")}>{list}</div>
      {sheet}
    </div>
  );
}

/**
 * The record in hand, on paper. It stays in view while the list beside it scrolls, and scrolls inside itself when it is
 * longer than the window. `onClose` puts it back; `place` with `onPrevious` and `onNext` walks the list from here.
 */
export function RecordSheet({
  label,
  listName,
  onClose,
  place,
  onPrevious,
  onNext,
  closable = true,
  foot,
  children,
}: {
  label: string;
  /** What Back leads to on a phone. */
  listName: string;
  onClose: () => void;
  place?: string;
  onPrevious?: (() => void) | undefined;
  onNext?: (() => void) | undefined;
  /** False where the list always shows a record beside it, so there is nothing to close on a wide screen. */
  closable?: boolean;
  /** A bar held at the sheet's foot: a form's Save. */
  foot?: ReactNode;
  children: ReactNode;
}) {
  const walks = onPrevious !== undefined || onNext !== undefined || place !== undefined;
  return (
    <Sheet
      as="article"
      padding="none"
      inset
      data-record=""
      tabIndex={-1}
      aria-label={label}
      className="paper min-w-0 outline-none lg:sticky lg:top-4"
    >
      <div className="flex flex-col lg:max-h-[calc(100dvh-2rem)]">
        {/* With nothing but Close in it, the bar floats over the corner, so the record's title starts at the top. */}
        <div
          className={cn(
            "flex items-center gap-1 px-2 pt-2",
            !walks && (closable ? "lg:absolute lg:top-0 lg:right-0 lg:z-20" : "lg:hidden"),
          )}
        >
          <Button type="button" variant="ghost" size="icon-xl" className="w-auto gap-1 px-2 lg:hidden" onClick={onClose}>
            <ChevronLeft aria-hidden />
            {listName}
          </Button>
          {closable && (
            <Button
              type="button"
              variant="ghost"
              size="icon-lg"
              aria-label="Close"
              className="order-last ml-auto max-lg:hidden"
              onClick={onClose}
            >
              <X aria-hidden />
            </Button>
          )}
          {walks && (
            <div className={cn("ml-auto flex items-center gap-1", closable && "lg:ml-3")}>
              {place && <span className="px-2 text-sm text-muted-foreground">{place}</span>}
              <Button
                type="button"
                variant="ghost"
                size="icon-lg"
                aria-label="Previous"
                title="Previous (K)"
                disabled={!onPrevious}
                onClick={onPrevious}
              >
                <ChevronUp aria-hidden />
              </Button>
              <Button type="button" variant="ghost" size="icon-lg" aria-label="Next" title="Next (J)" disabled={!onNext} onClick={onNext}>
                <ChevronDown aria-hidden />
              </Button>
            </div>
          )}
        </div>
        <div
          className={cn(
            "min-h-0 min-w-0 overflow-y-auto px-4 pb-6 sm:px-6",
            walks ? "pt-1" : cn("pt-2 lg:pt-5", closable && "lg:[&_h2]:pr-10"),
          )}
        >
          {children}
        </div>
        {foot && <div className="border-t border-seam bg-muted/45 px-4 py-3 sm:px-6">{foot}</div>}
      </div>
    </Sheet>
  );
}

/** A record's facts, label over value, as many across as fit. */
export function Facts({
  facts,
  columns = "flow",
}: {
  facts: readonly (readonly [string, ReactNode] | null | false)[];
  columns?: "flow" | "two";
}) {
  return (
    <dl
      className={cn(
        "border-y border-seam py-3",
        columns === "flow" ? "flex flex-wrap gap-x-8 gap-y-3" : "grid grid-cols-2 gap-x-6 gap-y-3",
      )}
    >
      {facts.map(
        (fact) =>
          fact && (
            <div key={fact[0]} className="min-w-0">
              <dt className="text-sm text-muted-foreground">{fact[0]}</dt>
              <dd className="min-w-0 break-words">{fact[1]}</dd>
            </div>
          ),
      )}
    </dl>
  );
}
