"use client";

import type { ReactNode } from "react";
import { Inbox } from "lucide-react";
import { cn } from "cn";
import { SECTION_TITLE } from "@/lib/constants";

/**
 * One of the console's dark panels, for what is live or listed. A titled board is a labelled region; `flush` leaves the
 * padding to its content (a table, a list that runs to the edges). Never paper: the record in hand is a `RecordSheet`.
 */
export function Board({
  title,
  tools,
  flush = false,
  label,
  className,
  children,
}: {
  title?: ReactNode;
  tools?: ReactNode;
  flush?: boolean;
  /** Names the region where no title shows. */
  label?: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <section
      aria-label={label ?? (typeof title === "string" ? title : undefined)}
      className={cn("board flex min-w-0 flex-col max-sm:border-x-0", !flush && "gap-3 p-4 sm:px-5", className)}
    >
      {(title || tools) && (
        <div className={cn("flex min-w-0 flex-wrap items-center gap-x-4 gap-y-2", flush && "px-4 py-3 sm:px-5")}>
          {title && <h2 className={SECTION_TITLE}>{title}</h2>}
          {tools && <div className="flex min-w-0 flex-wrap items-center gap-2 max-sm:basis-full sm:flex-1 sm:justify-end">{tools}</div>}
        </div>
      )}
      {children}
    </section>
  );
}

/** What a list says when it has nothing, and what to do about it. */
export function Nothing({ children }: { children: ReactNode }) {
  return (
    <p className="flex items-center gap-2 px-4 py-8 text-muted-foreground sm:px-5">
      <Inbox aria-hidden className="size-5 shrink-0" />
      <span>{children}</span>
    </p>
  );
}
