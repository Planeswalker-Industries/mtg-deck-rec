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
  const [single] = commanders;
  const identity = commandersIdentity(commanders);
  return (
    <CommanderPlate as="div" commanders={commanders} inPage priority>
      <div className="flex min-h-28 flex-col justify-between gap-3 p-4 sm:max-lg:min-h-32 sm:max-lg:p-6">
        <div className="flex flex-col gap-1">
          <p className={`${SECTION_TITLE} max-w-xl text-(--wood-ink) shade-on-art`}>{commanders.map(displayName).join(" and ")}</p>
          {/* Two type lines would crowd the plate; the pair's names say enough. */}
          {commanders.length === 1 && single && <p className="max-w-xs text-sm text-(--wood-ink)/85 shade-on-art">{single.typeLine}</p>}
        </div>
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
