import type { ReactNode } from "react";
import type { CardSummary } from "@mtg/core/contract";
import { cn } from "cn";
import { CommanderPlate } from "@/components/cards/commander-plate";
import { TourHelp } from "@/components/tour/tour-help";
import { ArtPlate } from "@/components/ui/art-plate";
import { ART_ON_PAGE, PLATE_ON_PAGE } from "@/components/ui/art-portrait-header";
import { BookSpread } from "@/components/ui/book-spread";
import { Button } from "@/components/ui/button";
import { Sheet } from "@/components/ui/sheet";
import { commandersIdentity, displayName } from "@/lib/cards";
import { PAGE_TITLE, PHONE_HIT_AREA, SECTION_TITLE } from "@/lib/constants";
import { TOOL_VISTA } from "@/lib/landing-art";
import { ColorIdentity } from "../color-identity";

const HEADING_ID = "deck-build-heading";

/**
 * The commander (or partner pair) picked on the build start, on its art plate until the player builds; Change clears the
 * pick. From `lg` it stands where the built deck's commander does (`BuildView`): art across the page, the name under it.
 */
function Picked({ commanders, onChange }: { commanders: CardSummary[]; onChange: () => void }) {
  return (
    <CommanderPlate as="div" commanders={commanders} onPage priority>
      <div className="flex min-h-28 flex-col justify-between gap-3 p-4 sm:min-h-32 sm:p-6 lg:-mt-6 lg:min-h-0 lg:px-6 lg:py-0">
        <p className={cn(SECTION_TITLE, "max-w-xl max-lg:text-(--wood-ink) max-lg:shade-on-art lg:text-2xl lg:text-balance")}>
          {commanders.map(displayName).join(" and ")}
        </p>
        <div className="flex items-center justify-between gap-3">
          <ColorIdentity identity={commandersIdentity(commanders)} />
          <Button type="button" size="sm" variant="ghost" className={cn("max-lg:bg-background/70", PHONE_HIT_AREA)} onClick={onChange}>
            Change
          </Button>
        </div>
      </div>
    </CommanderPlate>
  );
}

/**
 * The start of a build. From `lg` an open book, the one the built deck opens in: on the left page the form, under the
 * land art or the picked commander's; on the right the popular commanders, the same before and after a pick (owner,
 * 2026-12-26). Below `lg` it is the form's sheet, then the popular commanders until one is picked.
 */
export function BuildStart({
  commanders,
  onChange,
  popular,
  children,
}: {
  commanders: CardSummary[] | null;
  onChange: () => void;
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
            {!commanders && (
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
            )}
            <div
              className={cn("flex items-center justify-between gap-2 lg:px-6", commanders ? "lg:order-1 lg:pt-4" : "lg:relative lg:-mt-6")}
            >
              <h1 id={HEADING_ID} className={cn(PAGE_TITLE, commanders ? "lg:text-xl" : "lg:text-2xl")}>
                Build a deck
              </h1>
              <TourHelp id="build-start" />
            </div>
            {commanders && <Picked commanders={commanders} onChange={onChange} />}
            <div className="flex flex-col gap-4 lg:order-2 lg:px-6 lg:pt-4 lg:pb-6">{children}</div>
          </div>
        </Sheet>
      }
      right={popular}
    />
  );
}
