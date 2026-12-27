import { cn } from "cn";
import { Sheet } from "@/components/ui/sheet";
import { Skeleton } from "@/components/ui/skeleton";
import { HOME_RECENT_DECKS } from "@/lib/home-returning";

/* The section's layouts, shared with `PickUpView` so a place and what arrives in it are one shape. */

export const PICK_UP_SHEET = "flex flex-col gap-4 md:gap-6";
/** With an unsaved deck: that deck, then the saved ones; from `lg` side by side with a rule between. */
export const PICK_UP_BOTH = "flex flex-col gap-6 lg:grid lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)] lg:gap-0";
export const PICK_UP_DECKS_BESIDE = "lg:ml-8 lg:border-l lg:border-seam lg:pl-8";
/** The unsaved deck: its plate over its state and buttons, beside them on a tablet. */
export const UNSAVED_LAYOUT = "flex flex-col gap-4 md:max-lg:grid md:max-lg:grid-cols-2 md:max-lg:items-center md:max-lg:gap-6";
/** The same with no saved deck beside it: the plate and its buttons share the sheet. */
export const UNSAVED_ALONE = "flex flex-col gap-4 md:grid md:grid-cols-2 md:items-center md:gap-8";
/** The plate takes the height the decks beside it have. */
export const UNSAVED_PLATE = "lg:flex-1 lg:[&>*]:h-full";
/** The saved decks: rows on a phone, three across from `md`. */
export const DECK_LIST = "flex flex-col md:grid md:grid-cols-3 md:gap-6";
export const DECK_ITEM = "@container max-md:border-t max-md:border-seam";
/** One deck, inside its `@container`: the stack beside its words, or over them where the column is too narrow for both. */
export const DECK_ROW = "flex h-full items-center gap-4 max-md:py-4 @max-[18rem]:flex-col @max-[18rem]:items-start @max-[18rem]:gap-3";
export const DECK_ROW_STACK = "w-28 shrink-0 md:w-32 xl:@min-[22rem]:w-44 @max-[18rem]:w-full @max-[18rem]:max-w-44";
/** One height for every deck and its place: a name of two lines over its colors, state, total and date. */
export const DECK_ROW_WORDS =
  "flex min-h-32 min-w-0 flex-1 flex-col items-start justify-center gap-0.5 @max-[18rem]:min-h-38 @max-[18rem]:w-full @max-[18rem]:flex-none @max-[18rem]:justify-start";

/** Beside an unsaved deck a phone lists one deck fewer, so the homepage goes on within reach. */
const PHONE_DECKS_BESIDE = 2;
export const phoneHides = (index: number, beside: boolean) => beside && index >= PHONE_DECKS_BESIDE && "max-md:hidden";

/** Hide a place the account has no deck for, by `data-rows` on the `group/pick-up` ancestor: the second, then the third. */
const HIDDEN_PLACES = [
  "",
  "group-data-[rows=1]/pick-up:hidden",
  "group-data-[rows=1]/pick-up:hidden group-data-[rows=2]/pick-up:hidden max-md:group-data-[unsaved=1]/pick-up:hidden",
];

/**
 * The places held for the saved decks while they load. With `rows`, exactly that many (`beside` an unsaved deck or not);
 * without, as many as the script marked (CSS hides the rest), for the server's HTML.
 */
export function DeckPlaces({ rows, beside = false }: { rows?: number; beside?: boolean }) {
  return (
    <ul className={DECK_LIST}>
      {Array.from({ length: rows ?? HOME_RECENT_DECKS }, (_, i) => (
        <li key={i} className={cn(DECK_ITEM, rows === undefined ? HIDDEN_PLACES[i] : phoneHides(i, beside))}>
          <div className={DECK_ROW}>
            {/* The stack photo's own shape (`DeckStack`). */}
            <Skeleton className={cn(DECK_ROW_STACK, "aspect-[720/679]")} />
            <div className={DECK_ROW_WORDS}>
              <Skeleton className="h-6 w-4/5" />
              <Skeleton className="mt-1 h-5 w-16" />
              <Skeleton className="mt-1 h-4 w-3/5" />
            </div>
          </div>
        </li>
      ))}
    </ul>
  );
}

/**
 * The section's shape, in the server's HTML and hidden unless the page's script marks a signed-in player with a deck:
 * room for the unsaved one (`data-unsaved`) and for each saved one (`data-rows`). No words or links: it is in everyone's
 * HTML.
 */
export function PickUpPlaces() {
  return (
    <Sheet as="div" padding="feature" aria-busy="true" className={PICK_UP_SHEET}>
      <Skeleton className="h-8 w-3/4 max-w-72" />
      <div className="flex flex-col gap-6 lg:group-data-[unsaved=1]/pick-up:grid lg:group-data-[unsaved=1]/pick-up:grid-cols-[minmax(0,2fr)_minmax(0,3fr)] lg:group-data-[unsaved=1]/pick-up:gap-0 lg:group-data-[rows=0]/pick-up:block!">
        <div className="hidden group-data-[unsaved=1]/pick-up:block">
          <div
            className={cn(
              UNSAVED_LAYOUT,
              "h-full lg:group-data-[rows=0]/pick-up:grid lg:group-data-[rows=0]/pick-up:grid-cols-2 lg:group-data-[rows=0]/pick-up:gap-8",
            )}
          >
            <Skeleton className="h-33 lg:h-auto lg:min-h-33 lg:flex-1" />
            <div className="flex flex-col gap-4">
              <Skeleton className="h-6 w-1/2 max-w-xs" />
              <Skeleton className="h-13" />
            </div>
          </div>
        </div>
        <div className="group-data-[rows=0]/pick-up:hidden lg:group-data-[unsaved=1]/pick-up:ml-8 lg:group-data-[unsaved=1]/pick-up:border-l lg:group-data-[unsaved=1]/pick-up:border-seam lg:group-data-[unsaved=1]/pick-up:pl-8">
          <DeckPlaces />
        </div>
      </div>
    </Sheet>
  );
}
