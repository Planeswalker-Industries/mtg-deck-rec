import type { ReactNode } from "react";
import type { CardSummary } from "@mtg/core/contract";
import { cn } from "cn";
import { displayName } from "@/lib/cards";
import { CommanderArt } from "./commander-art";

export { plateCards } from "./plate-cards";
export { CommanderArt } from "./commander-art";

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

/** The art across the top of a book's page: lower in a short window, so the page's actions stay in view. */
const ART_ON_PAGE = "lg:relative lg:h-[min(15rem,26dvh)] lg:w-full lg:[mask-image:linear-gradient(to_bottom,black_55%,transparent)]";

/** On a book's left page, no wider than a phone: the art spans the plate, as it does there. */
const ART_IN_FORM = "lg:w-full lg:[mask-image:linear-gradient(to_right,transparent,black_80%)]";

/** Art that shows sooner and brighter, for a plate with only a name over it (Discover's matches). */
const BRIGHT_ART = {
  className: "[mask-image:linear-gradient(to_right,transparent,black_40%)] sm:[mask-image:linear-gradient(to_right,transparent,black_30%)]",
  artClassName: "brightness-95",
};

/**
 * A dark plate on the sheet holding the commanders' art, with copy and controls over it: BuildView, the build start
 * (`SelectedCommander`) and the edit page open on it. Framed in brass like `ArtPlate`, but onyx underneath where the art
 * fades out, and in the `wood` scope, so text and controls on it read light like the header's. Copy over it uses fixed
 * light ink (`--wood-ink`) with `shade-on-art`. No hooks, so a server component can render it. Keep the copy on the left.
 *
 * `onPage`: from `lg` it opens the left page of a `BookSpread`: the art across its top, fading into the paper, and the copy
 * in ink under it. The copy sets both inks (`max-lg:text-(--wood-ink)`).
 */
export function CommanderPlate({
  commanders,
  companion,
  as: Tag = "header",
  priority = false,
  onPage = false,
  gilt = false,
  bright = false,
  className,
  children,
}: {
  commanders: readonly CardSummary[];
  /** The deck's companion, sharing the art after the commanders. */
  companion?: CardSummary | null;
  as?: "header" | "div";
  /** Eager-load the art (page headers). */
  priority?: boolean;
  /** From `lg`, art over ink on a book's page. */
  onPage?: boolean;
  /** A slim picture in a broad gilded frame (`gilt-frame`): the build form's picked commander, in a book from `lg`. */
  gilt?: boolean;
  /** The art fades in over a shorter stretch and is barely dimmed; copy over it uses `shade-on-bright-art`. */
  bright?: boolean;
  className?: string;
  children: ReactNode;
}) {
  return (
    <Tag
      className={cn(
        "relative isolate overflow-hidden",
        onPage && "max-lg:wood max-lg:border-2 max-lg:border-brass max-lg:bg-(--wood-bar)",
        gilt && "wood gilt-frame",
        !onPage && !gilt && "wood border-2 border-brass bg-(--wood-bar)",
        className,
      )}
    >
      <CommanderArt
        commanders={commanders}
        companion={companion}
        priority={priority}
        {...(bright && BRIGHT_ART)}
        {...(gilt && { className: ART_IN_FORM })}
        {...(onPage && { className: ART_ON_PAGE, artClassName: "lg:scale-105 lg:object-[center_20%] lg:brightness-100" })}
      />
      {/* A word too long for the plate (a name, on a narrow phone) breaks rather than running under its edge. */}
      <div className="relative wrap-break-word">{children}</div>
    </Tag>
  );
}
