"use client";

import type { CardSummary } from "@mtg/core/contract";
import { cn } from "cn";
import { CommanderPlate } from "@/components/cards/commander-plate";
import { Button } from "@/components/ui/button";
import { commandersIdentity, displayName } from "@/lib/cards";
import { PHONE_HIT_AREA, SECTION_TITLE } from "@/lib/constants";
import { ColorIdentity } from "./color-identity";

/**
 * The commander (or partner pair) picked on the build start, shown on its art plate until the player builds. Change
 * clears the pick and brings the picker back.
 */
export function SelectedCommander({ commanders, onChange }: { commanders: CardSummary[]; onChange: () => void }) {
  const identity = commandersIdentity(commanders);
  return (
    <CommanderPlate as="div" commanders={commanders} priority>
      <div className="flex min-h-28 flex-col justify-between gap-3 p-4 sm:min-h-32 sm:p-6">
        <p className={`${SECTION_TITLE} max-w-xl text-(--wood-ink) shade-on-art`}>{commanders.map(displayName).join(" and ")}</p>
        <div className="flex items-center justify-between gap-3">
          <ColorIdentity identity={identity} />
          <Button type="button" size="sm" variant="ghost" className={cn("bg-background/70", PHONE_HIT_AREA)} onClick={onChange}>
            Change
          </Button>
        </div>
      </div>
    </CommanderPlate>
  );
}
