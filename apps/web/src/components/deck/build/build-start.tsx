import type { ReactNode } from "react";
import { cn } from "cn";
import { TourHelp } from "@/components/tour/tour-help";
import { ArtPlate } from "@/components/ui/art-plate";
import { ART_ON_PAGE, PLATE_ON_PAGE } from "@/components/ui/art-portrait-header";
import { BookSpread } from "@/components/ui/book-spread";
import { Sheet } from "@/components/ui/sheet";
import { PAGE_TITLE } from "@/lib/constants";
import { TOOL_VISTA } from "@/lib/landing-art";

const HEADING_ID = "deck-build-heading";

/**
 * The start of a build. From `lg` an open book, the one the built deck opens in: on the left page the form under the
 * land art, on the right the popular commanders. Both stay as they are when a commander is picked (owner, 2026-12-27):
 * the pick stands in the form, on its own plate (`SelectedCommander`). Below `lg` it is the form's sheet, then the popular
 * commanders until one is picked.
 */
export function BuildStart({
  popular,
  children,
}: {
  /** The popular commanders' sheet. */
  popular: ReactNode;
  /** The form. */
  children: ReactNode;
}) {
  return (
    <BookSpread
      left={
        <Sheet padding="none" aria-labelledby={HEADING_ID}>
          <div className="flex flex-col gap-4 p-4 sm:p-6 lg:gap-0 lg:p-0">
            {/* The land art's banner on phones and tablets, as on every opening screen (`PageHero`). */}
            <ArtPlate
              src={TOOL_VISTA.src}
              credit={TOOL_VISTA}
              sizes="(min-width: 1024px) 1px, 100vw"
              position={TOOL_VISTA.position}
              className="aspect-[16/7] max-sm:aspect-[16/4] lg:hidden"
            />
            <div className={cn("relative flex max-lg:hidden", ART_ON_PAGE)}>
              <ArtPlate
                src={TOOL_VISTA.src}
                credit={TOOL_VISTA}
                // Hidden below lg, so a phone fetches the smallest file there is.
                sizes="(min-width: 1024px) 20rem, 1px"
                position={TOOL_VISTA.position}
                className={cn("min-w-0 flex-1", PLATE_ON_PAGE.className)}
                imageClassName={PLATE_ON_PAGE.imageClassName}
                creditClassName="lg:top-0 lg:bottom-auto"
              />
            </div>
            <div className="flex items-center justify-between gap-2 lg:relative lg:-mt-6 lg:px-6">
              <h1 id={HEADING_ID} className={cn(PAGE_TITLE, "lg:text-2xl")}>
                Build a deck
              </h1>
              <TourHelp id="build-start" />
            </div>
            <div className="flex flex-col gap-4 lg:px-6 lg:pt-3 lg:pb-4">{children}</div>
          </div>
        </Sheet>
      }
      right={popular}
    />
  );
}
