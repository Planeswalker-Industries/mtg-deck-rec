"use client";

import { useId, useState, type ReactNode } from "react";
import { ChevronDown } from "lucide-react";
import { cn } from "cn";
import { FOCUS_RING, LABEL_TITLE, SUBSECTION_TITLE } from "@/lib/constants";

/**
 * A secondary part of Review behind its heading: closed until asked for, with a few words beside the heading that say
 * where it stands without opening it. The words are the button's description, so the heading is named by its title alone.
 */
export function ReviewDisclosure({
  title,
  summary,
  startsOpen = false,
  nested = false,
  below,
  children,
}: {
  title: string;
  summary: ReactNode;
  /** Open until the player closes it: for a part that needs a look now. */
  startsOpen?: boolean;
  /** Inside another part: an `h4` under that part's heading, in a small label's type. */
  nested?: boolean;
  /** Shown open or closed, for what must show wherever the summary does (a data credit). */
  below?: ReactNode;
  children: ReactNode;
}) {
  /** Null until the player chooses, so the default can follow the deck. */
  const [chosen, setChosen] = useState<boolean | null>(null);
  const open = chosen ?? startsOpen;
  const titleId = useId();
  const summaryId = useId();
  const panelId = useId();
  const Heading = nested ? "h4" : "h3";
  return (
    <section aria-labelledby={titleId} className="flex flex-col gap-2 py-1">
      <Heading>
        <button
          type="button"
          aria-expanded={open}
          aria-controls={open ? panelId : undefined}
          aria-labelledby={titleId}
          aria-describedby={summaryId}
          onClick={() => setChosen(!open)}
          className={cn(
            FOCUS_RING,
            "grid min-h-11 w-full cursor-pointer grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 rounded-md py-1 text-left",
          )}
        >
          <span className="flex flex-wrap items-center justify-between gap-x-3">
            <span id={titleId} className={nested ? LABEL_TITLE : SUBSECTION_TITLE}>
              {title}
            </span>
            <span id={summaryId} className="flex items-center gap-1.5 text-sm text-muted-foreground">
              {summary}
            </span>
          </span>
          <ChevronDown
            aria-hidden
            className={cn("size-4 shrink-0 text-primary transition-transform motion-reduce:transition-none", !open && "-rotate-90")}
          />
        </button>
      </Heading>
      {open && (
        <div id={panelId} className="flex flex-col gap-3 pb-3">
          {children}
        </div>
      )}
      {below}
    </section>
  );
}
