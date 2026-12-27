import { CircleCheck, CircleDashed, TriangleAlert, type LucideIcon } from "lucide-react";
import { cn } from "cn";

/** The mark of changes that aren't saved, wherever a deck says so: Home, the deck bar, the leave dialog. */
export const UNSAVED_ICON = TriangleAlert;

/** A deck's state: built, every card owned, cards still to get, or not saved yet. */
export type DeckStateKind = { is: "built" } | { is: "ready" } | { is: "missing"; count: number } | { is: "unsaved" };

const LOOK: Record<DeckStateKind["is"], { icon: LucideIcon; tone: "text-success" | "text-warning" }> = {
  built: { icon: CircleCheck, tone: "text-success" },
  ready: { icon: CircleCheck, tone: "text-success" },
  missing: { icon: CircleDashed, tone: "text-warning" },
  unsaved: { icon: UNSAVED_ICON, tone: "text-warning" },
};

const words = (state: DeckStateKind): string => {
  if (state.is === "built") return "Built";
  if (state.is === "ready") return "Ready to assemble";
  if (state.is === "unsaved") return "Not saved";
  return `Missing ${state.count} ${state.count === 1 ? "card" : "cards"}`;
};

/**
 * A deck's state in words with its icon (style guide, "A deck's state"). In a list it is small and takes the status's
 * colour; `lead`, the line under a deck's own plate, is body size in ink with the icon alone coloured.
 */
export function DeckState({ state, lead = false, className }: { state: DeckStateKind; lead?: boolean; className?: string }) {
  const { icon: Icon, tone } = LOOK[state.is];
  return (
    <span className={cn("flex items-center font-semibold", lead ? "gap-2" : cn("gap-1.5 text-sm", tone), className)}>
      <Icon aria-hidden className={cn("shrink-0", lead ? cn("size-5", tone) : "size-4")} />
      {words(state)}
    </span>
  );
}
