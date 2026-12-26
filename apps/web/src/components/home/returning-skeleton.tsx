import { Sheet, SHEET_STACK } from "@/components/ui/sheet";
import { Skeleton } from "@/components/ui/skeleton";

/** A deck row's height while it loads, matching `HomeDeckRow`, one place per deck the account had. */
const ROW_PLACE = "h-38 border-t border-seam py-3";

/**
 * The returning Home's shape, in the server's HTML and hidden unless the page's script marks the visitor as returning:
 * room is held for the unsaved deck and for each saved one (`data-unsaved`, `data-rows` on the `group/home` ancestor),
 * so nothing moves under a thumb as they arrive. No words or links: this is in everyone's HTML.
 */
export function ReturningSkeleton() {
  return (
    <div className={`${SHEET_STACK} pt-2 md:pt-4`}>
      <Sheet as="div" padding="wide" aria-busy="true" className="flex flex-col gap-4">
        <Skeleton className="h-8 w-3/4 max-w-sm" />
        <div className="hidden flex-col gap-4 group-data-[unsaved=1]/home:flex">
          <Skeleton className="h-29 max-w-2xl" />
          <Skeleton className="h-6 w-1/2 max-w-xs" />
          <Skeleton className="h-14 max-w-md" />
        </div>
      </Sheet>
      <Sheet as="div" padding="wide" aria-busy="true" className="flex flex-col gap-2 group-data-[rows=0]/home:hidden">
        <Skeleton className="h-11 w-1/2 max-w-48" />
        <div>
          <div className={ROW_PLACE}>
            <Skeleton className="h-full" />
          </div>
          <div className={`${ROW_PLACE} group-data-[rows=1]/home:hidden`}>
            <Skeleton className="h-full" />
          </div>
          <div className={`${ROW_PLACE} group-data-[rows=1]/home:hidden group-data-[rows=2]/home:hidden`}>
            <Skeleton className="h-full" />
          </div>
        </div>
      </Sheet>
      {/* "Start another deck" and its three ways. */}
      <Sheet as="div" padding="wide" className="flex flex-col gap-3">
        <Skeleton className="h-8 w-1/2 max-w-64" />
        <div className="grid gap-3 md:grid-cols-3">
          <Skeleton className="h-14" />
          <Skeleton className="h-14" />
          <Skeleton className="h-14" />
        </div>
      </Sheet>
    </div>
  );
}
