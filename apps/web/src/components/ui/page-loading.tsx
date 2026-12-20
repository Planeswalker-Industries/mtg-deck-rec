"use client";

import type { ReactNode } from "react";
import { cn } from "cn";
import { ShuffleDeck } from "@/components/deck/shuffle-deck";
import { useDeckView, type DeckViewPage } from "@/components/decks/deck-view";
import { Sheet, SHEET_STACK } from "@/components/ui/sheet";
import { Skeleton } from "@/components/ui/skeleton";
import { CARD_SHAPE, GRID_COLUMNS, PLATE_COLUMNS } from "@/lib/constants";

/** The grid outline's pockets: two rows at six across, enough to fill a phone's screen at three. */
const GRID_POCKETS = 18;
/** The list outline's plates: a phone's screen of them in one column, a few rows at three across. */
const LIST_PLATES = 24;
/** The form outline's fields. */
const FORM_FIELDS = 3;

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
 * A page still loading: a faint outline of the page coming, under the loading shuffle (`ShuffleDeck`, held: a quick
 * load shows only the outline; once shown it stays half a second). The header's links stay in reach while it loads.
 *
 * `inSheet` draws the outline's body alone, for a wait inside a sheet that already holds the page's heading. `view`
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

  return (
    <>
      <div aria-hidden className={cn("pointer-events-none select-none", !inSheet && SHEET_STACK)}>
        {inSheet ? body : <Outline shape={shape} plates={plates} />}
      </div>
      <ShuffleDeck label={label} hold>
        {children}
      </ShuffleDeck>
    </>
  );
}
