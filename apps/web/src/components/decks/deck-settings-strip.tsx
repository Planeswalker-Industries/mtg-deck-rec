import type { ReactNode } from "react";
import { cn } from "cn";
import { Sheet } from "@/components/ui/sheet";

/**
 * The saved deck page's last part before the cards: the deck switches (the owner's Public and Built; a signed-in
 * visitor's locked Public) and, on a phone, Copy and Export, which the filter bar holds from `sm`. In the book it closes
 * the left page. `lead`: the page's own actions (Edit, Upgrade) on the same sheet, on the page a save lands on, where
 * buying comes before them.
 */
export function DeckSettingsStrip({
  lead,
  settings,
  exportActions,
  hasCards,
}: {
  lead?: ReactNode;
  settings?: ReactNode;
  exportActions: ReactNode;
  /** With no cards there is no filter bar, so Copy and Export stay here at every width. */
  hasCards: boolean;
}) {
  return (
    <Sheet
      as="div"
      padding="bar"
      className={cn("flex flex-col lg:border-t lg:border-seam", lead ? "gap-2 lg:gap-0" : !settings && hasCards && "sm:hidden")}
    >
      {lead && <div className="pt-1 lg:pt-4 lg:pb-2">{lead}</div>}
      <div className={cn("flex flex-wrap items-center gap-x-4", lead && "max-lg:border-t max-lg:border-seam max-lg:pt-1")}>
        {settings}
        <div className={cn("flex items-center gap-2", hasCards && "sm:hidden")}>{exportActions}</div>
      </div>
    </Sheet>
  );
}
