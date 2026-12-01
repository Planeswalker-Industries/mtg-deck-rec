"use client";

import type { ReactNode } from "react";
import { ChevronDown } from "lucide-react";
import { cn } from "cn";

/**
 * One group of cards as its own sheet (no paper on paper), with a heading that opens and closes it. Controlled: the
 * page keeps which groups are closed, so a group filtered away and back keeps its state. `count` sits beside the label
 * (how many cards, or how many are left).
 */
export function CollapsibleGroup({
  id,
  label,
  count,
  open,
  onToggle,
  children,
}: {
  /** Unique on the page; the heading and the body take ids from it. */
  id: string;
  label: string;
  count?: ReactNode;
  open: boolean;
  onToggle: () => void;
  children: ReactNode;
}) {
  return (
    <section aria-labelledby={`${id}-heading`} className="sheet flex flex-col gap-2 p-4 max-sm:-mx-4 sm:p-6">
      <h2 id={`${id}-heading`}>
        <button
          type="button"
          aria-expanded={open}
          aria-controls={id}
          onClick={onToggle}
          className="flex min-h-11 items-center gap-2 rounded-md font-heading text-xl font-semibold tracking-tight focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
        >
          <ChevronDown aria-hidden className={cn("size-5 self-center transition-transform", !open && "-rotate-90")} />
          {label}
          {count !== undefined && <span className="font-mono text-base font-normal text-muted-foreground">{count}</span>}
        </button>
      </h2>
      {open && <div id={id}>{children}</div>}
    </section>
  );
}
