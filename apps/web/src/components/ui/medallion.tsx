import type { LucideIcon } from "lucide-react";
import { cn } from "cn";
import { ICON_STROKE_HEAVY } from "@/lib/constants";

/** Each status as a solid disc with its icon cut out of it in paper; `none` is for a status that couldn't be judged. */
const TONES = {
  "text-success": "bg-success text-(--paper-raised)",
  "text-warning": "bg-warning text-(--paper-raised)",
  "text-destructive": "bg-destructive text-(--paper-raised)",
  none: "border-2 border-dashed border-input text-muted-foreground",
} as const;

const SIZES = {
  /** Beside a line of text (Deck impact's bracket). */
  sm: "size-8 [&_svg]:size-4.5",
  /** Beside a sheet's focal heading (Review's verdict). */
  lg: "size-11 [&_svg]:size-6 lg:size-16 lg:[&_svg]:size-9",
} as const;

/**
 * A status as a seal-sized disc: the verdict's mark, and where the deck stands against its bracket. The words beside it
 * say what it shows, so it is hidden from screen readers. A status inside a line of text is a plain icon, not this.
 */
export function Medallion({ icon: Icon, tone, size }: { icon: LucideIcon; tone: keyof typeof TONES; size: keyof typeof SIZES }) {
  return (
    <span aria-hidden className={cn("flex shrink-0 items-center justify-center rounded-full shadow-card-edge", SIZES[size], TONES[tone])}>
      <Icon strokeWidth={ICON_STROKE_HEAVY} />
    </span>
  );
}
