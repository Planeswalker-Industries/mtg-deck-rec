import type { ReactNode } from "react";
import { cn } from "cn";
import { ArtPlate } from "@/components/ui/art-plate";
import type { ArtCreditInfo } from "@/components/ui/art-credit";
import { Sheet } from "@/components/ui/sheet";

/** The plate column's width from `md` (the grid's second column), which several arts share. */
const PLATE_REM = 24;
/** Below `md` the plate spans the sheet, which several arts share. */
const FULL_VW = 100;

/** One art in the header: a card's art crop and who painted it. */
export interface PortraitArt {
  art: string | null | undefined;
  credit: ArtCreditInfo | null;
}

/** The art across the top of a book's page: as tall as `CommanderPlate`'s there. */
export const ART_ON_PAGE = "lg:order-none lg:aspect-auto lg:h-[min(15rem,26dvh)] lg:gap-0 lg:self-stretch";
/** One plate of it: no frame, its foot fading into the paper. */
export const PLATE_ON_PAGE = {
  className: "lg:border-0 lg:bg-transparent lg:shadow-none",
  imageClassName: "lg:scale-105 lg:object-[center_20%] lg:[mask-image:linear-gradient(to_bottom,black_55%,transparent)]",
};

/**
 * A page's first sheet with the copy on the paper and card art beside it in brass frames (`ArtPlate`), as the opening
 * screens frame their land vistas: a banner across the top on phones, a 4:3 plate on the right from `md`, or from `md`
 * exactly as tall as the copy beside it (`fitCopy`, the saved deck page's, owner 2026-12-03). Never wider than 24rem
 * from `md`: a Scryfall art crop is about 626 px wide, and stretched across a tablet's sheet it pixelates (owner,
 * 2026-12-10).
 * The saved deck page and its editor open on it (owner, 2026-11-21). No copy sits on the art.
 *
 * `corner` lies over the plate's top left (`ArtBackLink`); with no plate it leads the copy.
 *
 * `onPage`: from `lg` it is the head of a `BookSpread`'s left page, as `CommanderPlate`'s is: the art across the top, fading
 * into the paper, and the copy under it. The credit moves to the art's top right, since its foot fades away.
 *
 * Several arts (partners, a companion: T126) split the plate evenly, each in its own frame with its own credit in its
 * bottom right corner. An art crop carries no artist line of its own, so an art without `credit` is left out: uncredited
 * art is worse than none. With none left there is no plate. Card art crops are hotlinked from Scryfall, so they pass
 * `unoptimized`.
 */
export function ArtPortraitHeader({
  arts,
  labelledBy,
  position = "object-[center_25%]",
  fitCopy = false,
  corner,
  onPage = false,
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
  /** A link laid over the plate's top left corner, positioned by itself. */
  corner?: ReactNode;
  /** From `lg`, the head of a book's left page. */
  onPage?: boolean;
  /** Layout of the copy column. */
  className?: string;
  children: ReactNode;
}) {
  const shown = arts.flatMap(({ art, credit }) => (art && credit ? [{ art, credit }] : []));
  const plates = shown.length > 0 && (
    <div
      className={cn(
        "relative flex aspect-[16/7] gap-1 md:order-last",
        fitCopy ? "md:aspect-auto md:self-stretch" : "md:aspect-[4/3] md:self-start",
        onPage && ART_ON_PAGE,
      )}
    >
      {/* First, so a keyboard meets the way back before the credit. */}
      {corner}
      {shown.map(({ art, credit }) => (
        <ArtPlate
          key={art}
          src={art}
          credit={credit}
          sizes={`(min-width: 768px) ${Math.ceil(PLATE_REM / shown.length)}rem, ${Math.ceil(FULL_VW / shown.length)}vw`}
          position={position}
          priority
          unoptimized
          className={cn("min-w-0 flex-1", onPage && PLATE_ON_PAGE.className)}
          {...(onPage && {
            imageClassName: PLATE_ON_PAGE.imageClassName,
            // Several share the page's width, so theirs go under the way back.
            creditClassName: shown.length > 1 ? "lg:top-12 lg:bottom-auto" : "lg:top-0 lg:bottom-auto",
          })}
        />
      ))}
    </div>
  );
  const copy = (
    <div className={cn("flex min-w-0 flex-col justify-center", onPage && (plates ? "lg:-mt-6 lg:px-6 lg:pb-5" : "lg:p-6"), className)}>
      {!plates && corner && <div className="relative h-11">{corner}</div>}
      {children}
    </div>
  );
  const columns = cn("grid gap-6 lg:gap-8", plates && "md:grid-cols-[minmax(0,1fr)_minmax(0,24rem)]");
  if (onPage) {
    return (
      <Sheet padding="none" aria-labelledby={labelledBy}>
        {/* The page's art runs to its edges from `lg`; below it these are the `wide` sheet's own margins. */}
        <div className={cn(columns, "p-4 sm:p-6 lg:flex lg:flex-col lg:gap-0 lg:p-0")}>
          {plates}
          {copy}
        </div>
      </Sheet>
    );
  }
  return (
    <Sheet padding="wide" aria-labelledby={labelledBy} className={columns}>
      {plates}
      {copy}
    </Sheet>
  );
}
