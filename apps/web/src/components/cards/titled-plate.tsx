import type { ReactNode } from "react";
import type { CardSummary } from "@mtg/core/contract";
import { cn } from "cn";
import { ColorIdentity } from "@/components/deck/color-identity";
import { commandersIdentity, displayName } from "@/lib/cards";
import { SECTION_TITLE } from "@/lib/constants";
import { CommanderPlate } from "./commander-plate";

/**
 * A commander plate with its name and colors on it, the art bright: Discover's matches and examples, Home's unsaved
 * deck. The name keeps to the left of the art and breaks a word too long for it; the plate has room for two lines, so
 * plates side by side stay level. For a plate with controls on it, use `CommanderPlate`.
 */
export function TitledPlate({
  commanders,
  title,
  heading: Heading = "h3",
  priority = false,
  className,
  copyClassName,
}: {
  commanders: readonly CardSummary[];
  /** The words on the plate; by default the commanders' names. */
  title?: ReactNode;
  heading?: "h2" | "h3";
  priority?: boolean;
  className?: string;
  /** A taller copy box (`lg:min-h-36`) where the plate is wide. */
  copyClassName?: string;
}) {
  return (
    <CommanderPlate as="div" commanders={commanders} bright priority={priority} {...(className !== undefined && { className })}>
      <div className={cn("flex min-h-32 flex-col justify-between gap-3 p-4", copyClassName)}>
        <Heading className={cn(SECTION_TITLE, "max-w-[75%] text-(--wood-ink) shade-on-bright-art")}>
          {title ?? commanders.map(displayName).join(" and ")}
        </Heading>
        <ColorIdentity identity={commandersIdentity(commanders)} />
      </div>
    </CommanderPlate>
  );
}
