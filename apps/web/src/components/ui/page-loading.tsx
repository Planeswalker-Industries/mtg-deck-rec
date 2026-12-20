"use client";

import { useEffect, useId, useState, type CSSProperties, type ReactNode } from "react";
import { cn } from "cn";
import { ShuffleStack } from "@/components/deck/shuffle-deck";
import { useDeckView, type DeckViewPage } from "@/components/decks/deck-view";
import { Sheet, SHEET_STACK } from "@/components/ui/sheet";
import { Skeleton } from "@/components/ui/skeleton";
import { CARD_SHAPE, GRID_COLUMNS, PLATE_COLUMNS } from "@/lib/constants";

/** How long the shuffle holds back before it fades in: a quick load shows only the outline, never a flash of cards. */
const SHOW_DELAY_MS = 250;
/** The fade in after the hold: short, so the shuffle reads as arriving rather than blinking on. */
const FADE_MS = 200;
/**
 * The layer's fade (keyframes `page-loading-in`, globals.css), in CSS so it runs from the server's HTML unhydrated.
 * `delayMs` is what is left of the hold: less, or negative (part way through the fade), for a wait handed on.
 */
const fadeIn = (delayMs: number): CSSProperties => ({ animation: `page-loading-in ${FADE_MS}ms ease-out ${delayMs}ms both` });
/**
 * A loader that mounts this soon after one that had shown went away is the same wait handed on (a page's server
 * fallback giving way to its browser load): it shows at once, so the shuffle doesn't blink out and back.
 */
const HANDOFF_MS = 500;
/** The grid outline's pockets: two rows at six across, enough to fill a phone's screen at three. */
const GRID_POCKETS = 18;
/** The list outline's plates: a phone's screen of them in one column, a few rows at three across. */
const LIST_PLATES = 24;
/** The form outline's fields. */
const FORM_FIELDS = 3;

/** The last loader to go away: when its wait began and when it went (the page clock), or none yet. */
let lastLoader: { startedAt: number; goneAt: number } | null = null;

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

/** The cards as the page will show them: whole images in pockets, or one plate a card (the player's List view). */
function Cards({ plates }: { plates: boolean }) {
  if (plates) {
    return (
      <div className={PLATE_COLUMNS}>
        {Array.from({ length: LIST_PLATES }, (_, i) => (
          <Block key={i} className="h-12 w-full" />
        ))}
      </div>
    );
  }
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

/** `box`: the page's big box, a decklist to paste or a file to drop (the deck tool, an import); not on a small form. */
function FormBody({ box }: { box: boolean }) {
  return (
    <div className="flex flex-col gap-4">
      <Block className="h-4 w-2/3" />
      {box && <Block className="h-96 w-full" />}
      {Array.from({ length: FORM_FIELDS }, (_, i) => (
        <Block key={i} className="h-11 w-full" />
      ))}
      <Block className="h-11 w-32" />
    </div>
  );
}

/** The outline as the page's own sheets: an opening sheet with its title, then the body's sheets. */
function Outline({ shape, plates }: { shape: PageLoadingShape; plates: boolean }) {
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
          <Cards plates={plates} />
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
          <Cards plates={plates} />
        </Sheet>
      </>
    );
  }
  return (
    <Sheet as="div" className="flex flex-col gap-4">
      <Block className="h-8 w-1/2" />
      <FormBody box />
    </Sheet>
  );
}

/**
 * A page still loading: a faint outline of the page coming, with the shuffling deck dead centre of the window over
 * it. The shuffle and the shade over the window (the dialogs' scrim) hold back a quarter second, so a quick
 * load shows only the outline. The layer lets every tap through, so the header and its links stay in reach while the
 * page loads.
 *
 * `inSheet` draws the outline's body alone, for a wait inside a sheet that already holds the page's heading. The sheet
 * isolates its stacking, so the shade layers inside it: fine while that sheet is the page's last, as on the account,
 * feedback and My decks pages, but a sheet after it would paint over the shade. `view`
 * names the page whose Images or List choice (`useDeckView`) the outline's cards follow; without it they are images.
 * `children` sit under the label: a count and a bar for a load that knows its length (the collection).
 */
export function PageLoading({
  shape,
  label,
  inSheet = false,
  view,
  children,
}: {
  shape: PageLoadingShape;
  label: string;
  inSheet?: boolean;
  view?: DeckViewPage;
  children?: ReactNode;
}) {
  // The server and the first render show the page's default view; the player's own choice follows at once.
  const [remembered] = useDeckView(view);
  const plates = view !== undefined && remembered === "plates";
  const body = shape === "form" ? <FormBody box={false} /> : <Cards plates={plates} />;
  const labelId = useId();
  // When this wait began, and what is left of its hold. A loader just gone hands on its start, so the hold and fade
  // carry on where they were instead of starting over; on the server (and so at hydration) none has gone, so the hold
  // is whole.
  const [{ startedAt, delayMs }] = useState(() => {
    const now = performance.now();
    if (lastLoader === null || now - lastLoader.goneAt >= HANDOFF_MS) return { startedAt: now, delayMs: SHOW_DELAY_MS };
    return { startedAt: lastLoader.startedAt, delayMs: SHOW_DELAY_MS - Math.round(now - lastLoader.startedAt) };
  });

  useEffect(
    () => () => {
      lastLoader = { startedAt, goneAt: performance.now() };
    },
    [startedAt],
  );

  return (
    <>
      <div aria-hidden className={cn("pointer-events-none select-none", !inSheet && SHEET_STACK)}>
        {inSheet ? body : <Outline shape={shape} plates={plates} />}
      </div>
      <div
        role="status"
        aria-labelledby={labelId}
        // A tour waits behind it (`tour-dom.ts`): nothing on the page is ready to explain yet.
        data-shuffle
        className="pointer-events-none fixed inset-0 z-30 flex flex-col items-center justify-center gap-4 bg-(--scrim)"
        style={fadeIn(delayMs)}
      >
        <ShuffleStack />
        <div className="flex max-w-xs flex-col items-center gap-1.5 rounded-lg border border-seam bg-sleeve px-4 py-2 text-center text-sm shadow-lift">
          <p id={labelId} className="font-semibold">
            {label}
          </p>
          {children}
        </div>
      </div>
    </>
  );
}
