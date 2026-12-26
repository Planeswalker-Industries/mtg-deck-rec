"use client";

import Image from "next/image";
import type { CardSummary } from "@mtg/core/contract";
import { cn } from "cn";
import { showPrinting, useCardPrintings } from "./card-printings";
import { plateCards } from "./plate-cards";

/** The art strip spans the whole plate on phones and the right three quarters from sm up. */
const ART_SIZES = "(min-width: 640px) 75vw, 100vw";

/**
 * The commanders' art behind a header, fading in from the right like a card plate's; partners and a companion share
 * the strip evenly (halves for a commander and a companion, thirds for a pair and one).
 * The left stays clear for the name, and the art is dimmed so light copy over it stays legible. It sits on a dark
 * ground (`CommanderPlate`, the deck bar), never on paper. Purely decorative, so hidden from assistive tech. Inside a
 * `CardPrintings` scope it shows the scope's printings (v51).
 */
export function CommanderArt({
  commanders,
  companion,
  sizes = ART_SIZES,
  priority = false,
  className,
  artClassName,
}: {
  commanders: readonly CardSummary[];
  /** The deck's companion, sharing the strip after the commanders. */
  companion?: CardSummary | null;
  sizes?: string;
  /** Eager-load the art: for page headers in the first viewport. */
  priority?: boolean;
  className?: string;
  /** For each art: a slimmer strip's own slice (`object-position`) and brightness. */
  artClassName?: string;
}) {
  const printings = useCardPrintings();
  const arts = plateCards(commanders, companion)
    .map((c) => showPrinting(c, printings.get(c.id)))
    .flatMap((c) => (c.images?.front.artCrop ? [c.images.front.artCrop] : []));
  if (arts.length === 0) return null;
  return (
    <div
      aria-hidden
      className={cn(
        "pointer-events-none absolute inset-y-0 right-0 flex w-full [mask-image:linear-gradient(to_right,transparent,black_80%)] sm:w-3/4 sm:[mask-image:linear-gradient(to_right,transparent,black_60%)]",
        className,
      )}
    >
      {arts.map((src) => (
        <span key={src} className="relative flex-1">
          <Image
            src={src}
            alt=""
            fill
            unoptimized
            priority={priority}
            sizes={sizes}
            className={cn("object-cover object-[center_30%] brightness-75", artClassName)}
          />
        </span>
      ))}
    </div>
  );
}
