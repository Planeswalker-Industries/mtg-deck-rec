import { cn } from "cn";
import { Button } from "@/components/ui/button";

/** How Review offers a correction; null when the deck can't have one (no targets, or its cards couldn't be loaded). */
export interface Finder {
  open: (key: string) => void;
  /** The cards to trade aren't in yet: the buttons show, disabled, so nothing jumps when they arrive. */
  pending: boolean;
  /**
   * Null while a line may have a card to trade. Otherwise there is no button: the words say what to do instead, or are
   * empty where there is nothing to do.
   */
  blocked: (key: string) => string | null;
  /** Opens Add, for a deck short of its size; absent in a round with no way there. */
  addCards?: (() => void) | undefined;
}

/** The way to a line's correction: a button, or what to do instead, in the button's place. */
export function FindButton({ find, lineKey, label, className }: { find: Finder; lineKey: string; label: string; className?: string }) {
  const why = find.pending ? null : find.blocked(lineKey);
  if (why !== null) return why ? <p className={cn("text-sm text-muted-foreground", className)}>{why}</p> : null;
  return (
    <Button type="button" variant="outline" size="lg" className={className} disabled={find.pending} onClick={() => find.open(lineKey)}>
      {label}
    </Button>
  );
}
