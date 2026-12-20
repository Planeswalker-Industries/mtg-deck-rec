"use client";

import { useEffect, useState, type ReactNode } from "react";
import { cn } from "cn";
import { GRID_COLUMNS } from "@/components/cards/pocket-grid";
import { ShuffleStack } from "@/components/deck/shuffle-deck";
import { Sheet, SHEET_STACK } from "@/components/ui/sheet";
import { Skeleton } from "@/components/ui/skeleton";
import { CARD_SHAPE } from "@/lib/constants";

/** How long the shuffle holds back before it fades in: `--animate-page-loading-in`'s delay in globals.css. */
const SHOW_DELAY_MS = 250;
/**
 * A loader that mounts this soon after one that had shown went away is the same wait handed on (a page's server
 * fallback giving way to its browser load): it shows at once, so the shuffle doesn't blink out and back.
 */
const HANDOFF_MS = 500;
/** The grid outline's pockets: two rows at six across, enough to fill a phone's screen at three. */
const GRID_POCKETS = 18;
/** The form outline's fields. */
const FORM_FIELDS = 3;

/** When a loader that had shown its shuffle last went away (the page clock), or never. */
let lastShownGoneAt: number | null = null;

/**
 * The kind of page coming, so the outline under the shuffle lies where its parts will land:
 * - `grid`: a heading sheet, a filter bar and a grid of cards (the collection, My decks).
 * - `art`: art beside a heading, then a grid of cards (a saved deck, a card, a commander).
 * - `form`: a heading and a few fields (account, the deck tool, an import).
 */
export type PageLoadingShape = "grid" | "art" | "form";

/** A faint block of the outline. */
function Block({ className }: { className?: string }) {
  return <Skeleton className={cn("bg-seam", className)} />;
}

function GridBody() {
  return (
    <div className="@container">
      <div className={GRID_COLUMNS}>
        {Array.from({ length: GRID_POCKETS }, (_, i) => (
          <Block key={i} className={`${CARD_SHAPE} w-full`} />
        ))}
      </div>
    </div>
  );
}

function FormBody() {
  return (
    <div className="flex flex-col gap-4">
      <Block className="h-4 w-2/3" />
      {Array.from({ length: FORM_FIELDS }, (_, i) => (
        <Block key={i} className="h-11 w-full" />
      ))}
      <Block className="h-11 w-32" />
    </div>
  );
}

const BODY: Record<PageLoadingShape, () => ReactNode> = { grid: GridBody, art: GridBody, form: FormBody };

/** The outline as the page's own sheets: an opening sheet with its title, then the body's sheets. */
function Outline({ shape }: { shape: PageLoadingShape }) {
  if (shape === "grid") {
    return (
      <>
        <Sheet as="div" padding="wide" className="flex flex-col gap-3">
          <Block className="h-8 w-1/2 sm:w-1/3" />
          <Block className="h-4 w-2/3" />
          <Block className="h-4 w-1/2" />
        </Sheet>
        <Sheet as="div" padding="bar">
          <Block className="h-11 w-full" />
        </Sheet>
        <Sheet as="div" className="flex flex-col gap-4">
          <Block className="h-7 w-40" />
          <GridBody />
        </Sheet>
      </>
    );
  }
  if (shape === "art") {
    return (
      <>
        <Sheet as="div" padding="wide" className="flex gap-4">
          <Block className="aspect-[4/3] w-28 shrink-0 sm:w-48" />
          <div className="flex min-w-0 flex-1 flex-col gap-3">
            <Block className="h-8 w-3/4" />
            <Block className="h-4 w-1/2" />
            <Block className="h-4 w-2/3" />
          </div>
        </Sheet>
        <Sheet as="div" className="flex flex-col gap-4">
          <Block className="h-7 w-40" />
          <GridBody />
        </Sheet>
      </>
    );
  }
  return (
    <Sheet as="div" className="flex flex-col gap-4">
      <Block className="h-8 w-1/2" />
      <FormBody />
    </Sheet>
  );
}

/**
 * A page still loading: a faint outline of the page coming, with the shuffling deck dead centre of the window over
 * it. The shuffle holds back a quarter second, so a quick load shows only the outline. The shuffle's layer lets every
 * tap through, so the header and its links stay in reach while the page loads.
 *
 * `inSheet` draws the outline's body alone, for a wait inside a sheet that already holds the page's heading.
 * `children` sit under the label: a count and a bar for a load that knows its length (the collection).
 */
export function PageLoading({
  shape,
  label,
  inSheet = false,
  children,
}: {
  shape: PageLoadingShape;
  label: string;
  inSheet?: boolean;
  children?: ReactNode;
}) {
  // A hand-off from a loader that had already shown: no hold, no fade. Read once, in the browser only.
  const [handedOn] = useState(
    () => typeof performance !== "undefined" && lastShownGoneAt !== null && performance.now() - lastShownGoneAt < HANDOFF_MS,
  );

  useEffect(() => {
    const mountedAt = performance.now();
    return () => {
      const goneAt = performance.now();
      if (handedOn || goneAt - mountedAt >= SHOW_DELAY_MS) lastShownGoneAt = goneAt;
    };
  }, [handedOn]);

  const Body = BODY[shape];

  return (
    <>
      <div aria-hidden className={cn("pointer-events-none select-none", !inSheet && SHEET_STACK)}>
        {inSheet ? <Body /> : <Outline shape={shape} />}
      </div>
      <div
        role="status"
        aria-label={label}
        // A tour waits behind it (`tour-dom.ts`): nothing on the page is ready to explain yet.
        data-shuffle
        className={cn(
          "pointer-events-none fixed inset-0 z-30 flex flex-col items-center justify-center gap-4",
          !handedOn && "animate-page-loading-in",
        )}
      >
        <ShuffleStack synced />
        <div className="flex max-w-xs flex-col items-center gap-1.5 rounded-lg border border-seam bg-sleeve px-4 py-2 text-center text-sm shadow-lift">
          <p className="font-semibold">{label}</p>
          {children}
        </div>
      </div>
    </>
  );
}
