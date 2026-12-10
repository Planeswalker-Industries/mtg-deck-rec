import type { ReactNode } from "react";
import Image from "next/image";
import type { CardSummary } from "@mtg/core/contract";
import { cn } from "cn";
import { displayName } from "@/lib/cards";

/** The art strip spans the whole plate on phones and the right three quarters from sm up. */
const ART_SIZES = "(min-width: 640px) 75vw, 100vw";

/** The commander(s), then the companion beside them (T126): the cards that share a deck's plate, in order. */
export const plateCards = (commanders: readonly CardSummary[], companion?: CardSummary | null): readonly CardSummary[] =>
  companion ? [...commanders, companion] : commanders;

/**
 * The companion's name in a name line, after the commanders', with a small "Companion" label in the body face (a heading
 * face never goes below text-lg). It inherits the line's ink, so over art it reads light like the names beside it.
 */
export function CompanionName({ companion, className }: { companion: CardSummary; className?: string }) {
  return (
    <span className={className}>
      {displayName(companion)} <span className="font-sans text-xs font-semibold tracking-wide whitespace-nowrap uppercase">Companion</span>
    </span>
  );
}

/**
 * The commanders' art behind a header, fading in from the right like a card plate's; partners and a companion share
 * the strip evenly (halves for a commander and a companion, thirds for a pair and one).
 * The left stays clear for the name, and the art is dimmed so light copy over it stays legible. It sits on a dark
 * ground (`CommanderPlate`, the deck bar), never on paper. Purely decorative, so hidden from assistive tech.
 */
export function CommanderArt({
  commanders,
  companion,
  sizes = ART_SIZES,
  priority = false,
  className,
}: {
  commanders: readonly CardSummary[];
  /** The deck's companion, sharing the strip after the commanders. */
  companion?: CardSummary | null;
  sizes?: string;
  /** Eager-load the art: for page headers in the first viewport. */
  priority?: boolean;
  className?: string;
}) {
  const arts = plateCards(commanders, companion).flatMap((c) => (c.images?.front.artCrop ? [c.images.front.artCrop] : []));
  if (arts.length === 0) return null;
  return (
    <div
      aria-hidden
      className={cn(
        "pointer-events-none absolute inset-y-0 right-0 flex w-full [mask-image:linear-gradient(to_right,transparent,black_60%)] sm:w-3/4",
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
            className="object-cover object-[center_30%] brightness-75"
          />
        </span>
      ))}
    </div>
  );
}

/**
 * A dark plate on the sheet holding the commanders' art, with copy and controls over it: BuildView, the build start
 * (`SelectedCommander`) and the edit page open on it. Framed in brass like `ArtPlate`, but onyx underneath where the art
 * fades out, and in the `wood` scope, so text and controls on it read light like the header's. Copy over it uses fixed
 * light ink (`--wood-ink`) with `text-on-art`. No hooks, so a server component can render it. Keep the copy on the left.
 */
export function CommanderPlate({
  commanders,
  companion,
  as: Tag = "header",
  priority = false,
  className,
  children,
}: {
  commanders: readonly CardSummary[];
  /** The deck's companion, sharing the art after the commanders. */
  companion?: CardSummary | null;
  as?: "header" | "div";
  /** Eager-load the art (page headers). */
  priority?: boolean;
  className?: string;
  children: ReactNode;
}) {
  return (
    <Tag className={cn("wood relative isolate overflow-hidden border-2 border-brass bg-(--wood-bar)", className)}>
      <CommanderArt commanders={commanders} companion={companion} priority={priority} />
      <div className="relative">{children}</div>
    </Tag>
  );
}
