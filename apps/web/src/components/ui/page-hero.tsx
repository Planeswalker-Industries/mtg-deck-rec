import type { ReactNode, Ref } from "react";
import { cn } from "cn";
import { ArtPlate } from "@/components/ui/art-plate";
import { TOOL_VISTA, type Vista } from "@/lib/landing-art";
import { Sheet } from "@/components/ui/sheet";
import { PAGE_TITLE } from "@/lib/constants";

/**
 * A page's opening screen: one sheet holding the heading with the buddy's line under it, what the screen does, and the
 * form (or the page's one job), all on paper. The land art is a framed plate (`ArtPlate`): a banner across the top of
 * the sheet on phones and tablets, a square beside the copy from `lg` (the vistas are 4:5 portraits whose foot carries
 * the scan's own copyright line, so neither crop reaches it). No copy sits on the art.
 * Used by the deck tool's opening screens (paste a list, pick a commander), the collection's, sign-in and rating.
 */
export function PageHero({
  id,
  headingRef,
  heading,
  aside,
  intro,
  children,
  vista = TOOL_VISTA,
  slimArt = false,
  landscapeArt = false,
  noBanner = false,
  action,
}: {
  /** The heading's id, for the section's accessible name. */
  id: string;
  /** For a page that moves focus to its heading. */
  headingRef?: Ref<HTMLHeadingElement>;
  /** The title, or what became of it (an import that is done). */
  heading: ReactNode;
  /** The buddy's voice, one short line in `font-drama` under the heading. Omitted, the heading stands alone. */
  aside?: string;
  /** Notes a player needs before the form (a restored deck, how long a collection is kept). Never what the heading says. */
  intro?: ReactNode;
  /** The form, set on the paper under the intro. */
  children: ReactNode;
  /** The land art on the plate (`lib/landing-art.ts`). */
  vista?: Vista;
  /** A thinner banner on phones, for a screen whose form must fit above the fold (the build start, T102). */
  slimArt?: boolean;
  /**
   * For a short screen, whose sheet a square would stretch past its copy: from `lg` the plate is as tall as the copy, and
   * never under a landscape's height, the copy then centered beside it.
   */
  landscapeArt?: boolean;
  /**
   * No banner below `lg`, for a form that needs the phone's first screen (the build start), and no rule between its
   * heading and that form. The plate from `lg` stays, and the form may stand as tall as it (`flex-1`), its button on the
   * plate's foot.
   */
  noBanner?: boolean;
  /** A small control on the heading's line, at its right (the build start's tutorial). */
  action?: ReactNode;
}) {
  const title = (
    <h1 id={id} ref={headingRef} tabIndex={headingRef ? -1 : undefined} className={cn(PAGE_TITLE, "outline-none")}>
      {heading}
      {aside && (
        <span className="mt-1 block font-drama font-normal tracking-normal text-balance text-muted-foreground italic max-sm:text-xl">
          {aside}
        </span>
      )}
    </h1>
  );
  return (
    <Sheet padding="wide" aria-labelledby={id} className="grid gap-6 lg:grid-cols-[minmax(0,34rem)_minmax(0,1fr)] lg:gap-8">
      <ArtPlate
        src={vista.src}
        credit={vista}
        position={vista.position}
        // Hidden below lg without a banner, so a phone fetches the smallest file there is and doesn't hurry it.
        sizes={noBanner ? "(min-width: 1024px) 40vw, 1px" : "(min-width: 1024px) 40vw, 100vw"}
        priority={!noBanner}
        className={cn(
          "aspect-[16/7] lg:order-last lg:aspect-square lg:self-start",
          noBanner && "max-lg:hidden",
          slimArt && "max-sm:aspect-[16/4]",
          landscapeArt && "lg:aspect-auto lg:max-h-[34rem] lg:min-h-72 lg:self-stretch",
        )}
      />
      <div className={cn("flex min-w-0 flex-col gap-6", noBanner && "max-lg:gap-4", landscapeArt && "lg:self-center")}>
        <div className="flex flex-col gap-4">
          {action ? (
            <div className="flex items-center justify-between gap-2">
              {title}
              {action}
            </div>
          ) : (
            title
          )}
          {/* A line kept off phones (`data-wide-only`) leaves no gap there when it is the only one. */}
          {intro && (
            <div className="flex flex-col gap-3 text-muted-foreground max-sm:has-[>[data-wide-only]:only-child]:hidden">{intro}</div>
          )}
        </div>
        <div className={cn("border-t border-seam pt-6", noBanner && "max-lg:border-t-0 max-lg:pt-0 lg:flex lg:flex-1 lg:flex-col")}>
          {children}
        </div>
      </div>
    </Sheet>
  );
}
