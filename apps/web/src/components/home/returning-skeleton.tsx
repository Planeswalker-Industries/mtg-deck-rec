import { cn } from "cn";
import { Sheet, SHEET_STACK } from "@/components/ui/sheet";
import { Skeleton } from "@/components/ui/skeleton";
import { HOME_RECENT_DECKS } from "@/lib/home-returning";

/* The returning Home's layouts, shared with `ReturningView` so a place and what arrives in it are one shape. */

/** "Your decks": one under another, three across from `lg`. */
export const DECK_LIST = "lg:grid lg:grid-cols-3 lg:gap-x-6";
/**
 * One deck, inside an `@container`: its stack beside its words; the words under the stack where the column is too narrow
 * for both (three across on a small desktop, very large text).
 */
export const DECK_ROW =
  "flex items-center gap-3 py-3 sm:gap-4 @max-[17rem]:flex-col @max-[17rem]:items-start lg:flex-col lg:items-start lg:py-5";
export const DECK_ROW_STACK = "w-28 shrink-0 sm:w-32 lg:w-full lg:max-w-56";
/** One height for every row and its place: a two-line name over a state, a total and its date is the tallest. */
export const DECK_ROW_WORDS =
  "flex min-h-38 min-w-0 flex-1 flex-col items-start justify-center gap-0.5 @max-[17rem]:w-full @max-[17rem]:flex-none lg:@max-[20rem]:w-full lg:@max-[20rem]:flex-none lg:@max-[20rem]:justify-start";
/** The unsaved deck: its plate over what can be done with it, side by side from `lg`. */
export const UNSAVED_LAYOUT = "flex-col gap-4 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)] lg:items-center lg:gap-8";
export const UNSAVED_PLATE_HEIGHT = "lg:min-h-44";

/** Hide a place the account has no deck for, by `data-rows` on the `group/home` ancestor: the second, then the third. */
const HIDDEN_PLACES = ["", "group-data-[rows=1]/home:hidden", "group-data-[rows=1]/home:hidden group-data-[rows=2]/home:hidden"];

/**
 * The places held for deck rows while they load, each shaped like a `HomeDeckRow`. With `rows`, exactly that many;
 * without, as many as the script marked (CSS hides the rest), for the server's HTML.
 */
export function DeckRowPlaces({ rows }: { rows?: number }) {
  return (
    <ul className={DECK_LIST}>
      {Array.from({ length: rows ?? HOME_RECENT_DECKS }, (_, i) => (
        <li key={i} className={cn("@container border-t border-seam", rows === undefined && HIDDEN_PLACES[i])}>
          <div className={DECK_ROW}>
            <Skeleton className={cn(DECK_ROW_STACK, "h-28 sm:h-32")} />
            <div className={DECK_ROW_WORDS}>
              <Skeleton className="h-6 w-3/5" />
              <Skeleton className="mt-1 h-5 w-20" />
              <Skeleton className="mt-1 h-4 w-2/5" />
            </div>
          </div>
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
        <div className={cn("hidden group-data-[unsaved=1]/home:flex lg:group-data-[unsaved=1]/home:grid", UNSAVED_LAYOUT)}>
          <Skeleton className="h-33 lg:h-45" />
          <div className="flex flex-col gap-4">
            <Skeleton className="h-6 w-1/2 max-w-xs" />
            <Skeleton className="h-12 max-w-md" />
          </div>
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
          <Skeleton className="h-14 md:h-17 lg:h-14" />
          <Skeleton className="h-14 md:h-17 lg:h-14" />
          <Skeleton className="h-14 md:h-17 lg:h-14" />
        </div>
      </Sheet>
    </div>
  );
}
