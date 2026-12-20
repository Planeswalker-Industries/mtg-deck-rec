import type { ReactNode } from "react";
import type { CardSummary } from "@mtg/core/contract";
import { cn } from "cn";
import { CardHoverPreview } from "@/components/cards/card-hover-preview";
import { ArtPlate } from "@/components/ui/art-plate";
import type { ArtCreditInfo } from "@/components/ui/art-credit";
import { Sheet } from "@/components/ui/sheet";

/** The plate column's width from `md` (the grid's second column), which several arts share. */
const PLATE_REM = 24;
/** Below `md` the plate spans the sheet, which several arts share. */
const FULL_VW = 100;

/** One art in the header: a card's art crop and who painted it, and the card it crops, which a mouse floats up. */
export interface PortraitArt {
  art: string | null | undefined;
  credit: ArtCreditInfo | null;
  card?: CardSummary | undefined;
}

/**
 * A page's first sheet with the copy on the paper and card art beside it in brass frames (`ArtPlate`), as the opening
 * screens frame their land vistas: a banner across the top on phones, a 4:3 plate on the right from `md`, or from `md`
 * exactly as tall as the copy beside it (`fitCopy`, the saved deck page's, owner 2026-12-03). Never wider than 24rem
 * from `md`: a Scryfall art crop is about 626 px wide, and stretched across a tablet's sheet it pixelates (owner,
 * 2026-12-10).
 * The saved deck page and its editor open on it (owner, 2026-11-21). No copy sits on the art.
 *
 * Several arts (partners, a companion: T126) split the plate evenly, each in its own frame with its own credit in its
 * bottom right corner. Pointing a mouse at an art floats its whole card beside it (`CardHoverPreview`), as a card plate
 * does. An art crop carries no artist line of its own, so an art without `credit` is left out: uncredited
 * art is worse than none. With none left there is no plate. Card art crops are hotlinked from Scryfall, so they pass
 * `unoptimized`.
 */
export function ArtPortraitHeader({
  arts,
  labelledBy,
  position = "object-[center_25%]",
  fitCopy = false,
  className,
  children,
}: {
  arts: readonly PortraitArt[];
  /** The id of the heading that names the section. */
  labelledBy: string;
  /** A Tailwind `object-*` class choosing which part of the art stays in frame. */
  position?: string;
  /** From `md`, the plate takes the copy column's height instead of its own 4:3. */
  fitCopy?: boolean;
  /** Layout of the copy column. */
  className?: string;
  children: ReactNode;
}) {
  const shown = arts.flatMap(({ art, credit, card }) => (art && credit ? [{ art, credit, card }] : []));
  return (
    <Sheet
      padding="wide"
      aria-labelledby={labelledBy}
      className={cn("grid gap-6 lg:gap-8", shown.length > 0 && "md:grid-cols-[minmax(0,1fr)_minmax(0,24rem)]")}
    >
      {shown.length > 0 && (
        <div
          className={cn(
            "flex aspect-[16/7] gap-1 md:order-last",
            fitCopy ? "md:aspect-auto md:self-stretch" : "md:aspect-[4/3] md:self-start",
          )}
        >
          {shown.map(({ art, credit, card }) => {
            const plate = (
              <ArtPlate
                src={art}
                credit={credit}
                sizes={`(min-width: 768px) ${Math.ceil(PLATE_REM / shown.length)}rem, ${Math.ceil(FULL_VW / shown.length)}vw`}
                position={position}
                priority
                unoptimized
                className="min-w-0 flex-1"
              />
            );
            return card ? (
              <CardHoverPreview key={art} card={card} className="flex min-w-0 flex-1">
                {plate}
              </CardHoverPreview>
            ) : (
              <div key={art} className="flex min-w-0 flex-1">
                {plate}
              </div>
            );
          })}
        </div>
      )}
      <div className={cn("flex min-w-0 flex-col justify-center", className)}>{children}</div>
    </Sheet>
  );
}
