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

/**
 * A dark plate on the sheet holding the commanders' art, with copy and controls over it: BuildView, the build start
 * (`SelectedCommander`) and the edit page open on it. Framed in brass like `ArtPlate`, but onyx underneath where the art
 * fades out, and in the `wood` scope, so text and controls on it read light like the header's. Copy over it uses fixed
 * light ink (`--wood-ink`) with `shade-on-art`. No hooks, so a server component can render it. Keep the copy on the left.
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
