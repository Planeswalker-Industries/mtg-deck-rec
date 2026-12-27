"use client";

import type { ReactNode } from "react";
import { ChevronDown } from "lucide-react";
import { cn } from "cn";
import { PlateScope, usePlateMotionBusy } from "@/components/cards/plate-scope";
import { Sheet, type SheetPadding } from "@/components/ui/sheet";
import { SECTION_TITLE, FOCUS_RING } from "@/lib/constants";

/**
 * One group of cards as its own sheet (no paper on paper), with a heading that opens and closes it. Controlled: the
 * page keeps which groups are closed, so a group filtered away and back keeps its state. `count` sits beside the label
 * (how many cards, or how many are left). The saved deck page folds its types with it too, at its own `wide` padding.
 * While a filter's change is still erasing plates or easing the list into its new shape (about a second), the heading
 * doesn't open or close the group: it would move the list under the brush.
 */
export function CollapsibleGroup({
  id,
  label,
  count,
  open,
  onToggle,
  padding = "page",
  pending = false,
  tourTarget,
  inBook = false,
  children,
}: {
  /** Unique on the page; the heading and the body take ids from it. */
  id: string;
  label: string;
  count?: ReactNode;
  open: boolean;
  onToggle: () => void;
  /** The sheet's padding step: the page's own sections' (`wide` on the saved deck page). */
  padding?: SheetPadding;
  /** The list is about to change shape (a filter or sort the list hasn't rendered yet): the heading waits too. */
  pending?: boolean;
  /** The group's `data-tour` id (Assemble's first). */
  tourTarget?: string | undefined;
  /** On a `BookSpread`'s right page from `lg`: a seam closes each group, and its chevron follows the count, as on a built deck. */
  inBook?: boolean;
  children: ReactNode;
}) {
  const busy = usePlateMotionBusy() || pending;
  return (
    <Sheet data-plate-panel data-tour={tourTarget} padding={padding} aria-labelledby={`${id}-heading`} className="flex flex-col gap-2">
      <h2 id={`${id}-heading`}>
        <button
          type="button"
          aria-expanded={open}
          aria-controls={id}
          // Not `disabled`: the heading keeps the focus a keyboard user left on it, and takes the press again a moment later.
          aria-disabled={busy || undefined}
          onClick={() => !busy && onToggle()}
          className={`flex min-h-11 items-center gap-2 rounded-lg aria-disabled:cursor-progress ${SECTION_TITLE} ${FOCUS_RING}`}
        >
          <ChevronDown
            aria-hidden
            className={cn("size-5 self-center transition-transform", inBook && "lg:order-last lg:text-primary", !open && "-rotate-90")}
          />
          {label}
          {count !== undefined && <span className="font-mono text-base font-normal text-muted-foreground">{count}</span>}
        </button>
      </h2>
      {/* A closed group's plates go with it, not erased over the groups that move up. */}
      <PlateScope active={open}>{open && <div id={id}>{children}</div>}</PlateScope>
      {inBook && <span aria-hidden className="mt-1 border-b border-seam max-lg:hidden" />}
    </Sheet>
  );
}
