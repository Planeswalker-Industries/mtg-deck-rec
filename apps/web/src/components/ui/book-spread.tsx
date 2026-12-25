import type { ReactNode } from "react";
import { cn } from "cn";

/** A page of the book from `lg`; below it, a plain stack of the sheets it holds. Those are then parts of its paper. */
const PAGE = "flex min-w-0 flex-col gap-6 lg:sheet lg:gap-0 lg:[&_.sheet]:shadow-none lg:[&_.sheet]:before:hidden";

/**
 * An open book from `lg` (the `book` utility): what a page is about on the left, and stays in view while the right page
 * is read, its contents on the right. Give each side the sheets it stacks on a phone, in reading order: in the book
 * they lose their own paper and shadow and lie on the page's. The left side stays in view by its foot, at least a
 * window tall: one that fits holds still from the top, a taller one scrolls to its last line first, so its actions are
 * never out of reach.
 */
export function BookSpread({ left, right, className }: { left: ReactNode; right: ReactNode; className?: string }) {
  return (
    <div className={cn("flex flex-col gap-6 lg:book lg:grid lg:grid-cols-[20rem_minmax(0,1fr)] lg:gap-0", className)}>
      <div className={PAGE}>
        <div className="flex flex-col gap-6 lg:sticky lg:bottom-0 lg:mt-auto lg:min-h-dvh lg:gap-0">{left}</div>
      </div>
      <div className={PAGE}>{right}</div>
    </div>
  );
}
