import { cn } from "cn";
import { Sheet, SHEET_STACK } from "@/components/ui/sheet";
import { Skeleton } from "@/components/ui/skeleton";
import { HOME_RECENT_DECKS } from "@/lib/home-returning";

/** Hide a place the account has no deck for, by `data-rows` on the `group/home` ancestor: the second, then the third. */
const HIDDEN_PLACES = ["", "group-data-[rows=1]/home:hidden", "group-data-[rows=1]/home:hidden group-data-[rows=2]/home:hidden"];

/**
 * The places held for deck rows while they load, each as tall as a `HomeDeckRow`. With `rows`, exactly that many; without,
 * as many as the script marked (CSS hides the rest), for the server's HTML.
 */
export function DeckRowPlaces({ rows }: { rows?: number }) {
  return (
    <ul>
      {Array.from({ length: rows ?? HOME_RECENT_DECKS }, (_, i) => (
        <li key={i} className={cn("border-t border-seam py-3", rows === undefined && HIDDEN_PLACES[i])}>
          <Skeleton className="h-38" />
        </li>
      ))}
    </ul>
  );
}

/** "Your decks" while they load: its heading's row and the places. */
function DecksPlace() {
  return (
    <div className="flex flex-col gap-2">
      <Skeleton className="h-11 w-1/2 max-w-48" />
      <DeckRowPlaces />
    </div>
  );
}

/**
 * The returning Home's shape, in the server's HTML and hidden unless the page's script marks the visitor as returning.
 * It is the shape `ReturningView` takes, so nothing moves under a thumb as that arrives: with an unsaved deck
 * (`data-unsaved`) the decks have a sheet of their own, without one they share the heading's; a place is held for each
 * saved deck (`data-rows`). No words or links: this is in everyone's HTML.
 */
export function ReturningSkeleton() {
  return (
    <div className={`${SHEET_STACK} pt-2 md:pt-4`}>
      <Sheet as="div" padding="wide" aria-busy="true" className="flex flex-col gap-4">
        <Skeleton className="h-10 w-3/4 max-w-sm sm:h-14" />
        <div className="hidden flex-col gap-4 group-data-[unsaved=1]/home:flex">
          <Skeleton className="h-33 max-w-2xl" />
          <Skeleton className="h-6 w-1/2 max-w-xs" />
          <Skeleton className="h-14 max-w-md" />
        </div>
        <div className="group-data-[rows=0]/home:hidden group-data-[unsaved=1]/home:hidden">
          <DecksPlace />
        </div>
      </Sheet>
      {/* Shown with an unsaved deck, unless there is no saved one: two rules, so on two elements. */}
      <div className="hidden group-data-[unsaved=1]/home:contents">
        <Sheet as="div" padding="wide" aria-busy="true" className="group-data-[rows=0]/home:hidden">
          <DecksPlace />
        </Sheet>
      </div>
      {/* "Start another deck" and its three ways. */}
      <Sheet as="div" padding="wide" className="flex flex-col gap-3">
        <Skeleton className="h-7.5 w-1/2 max-w-64" />
        <div className="grid gap-3 md:grid-cols-3">
          <Skeleton className="h-14" />
          <Skeleton className="h-14" />
          <Skeleton className="h-14" />
        </div>
      </Sheet>
    </div>
  );
}
