"use client";

import type { CardSummary } from "@mtg/core/contract";
import { cn } from "cn";
import { CommanderPlate } from "@/components/cards/commander-plate";
import { Button } from "@/components/ui/button";
import { commandersIdentity, displayName } from "@/lib/cards";
import { PHONE_HIT_AREA, SECTION_TITLE } from "@/lib/constants";
import { ColorIdentity } from "./color-identity";

/** Between the type lines of a card with two faces. */
const FACE_SEPARATOR = " // ";

/**
 * The commander (or partner pair) picked on the build start, in its gilded frame until the player builds: two lines, no
 * taller than the land art's banner on a phone (owner, 2026-12-27). Change clears the pick and brings the picker back.
 */
export function SelectedCommander({ commanders, onChange }: { commanders: CardSummary[]; onChange: () => void }) {
  const [single] = commanders;
  return (
    <CommanderPlate as="div" commanders={commanders} gilt priority>
      <div className="flex flex-col gap-0.5 px-3 py-2">
        <div className="flex items-center justify-between gap-2">
          <p className={cn(SECTION_TITLE, "min-w-0 leading-tight text-(--wood-ink) shade-on-art lg:text-lg lg:leading-tight")}>
            {commanders.map(displayName).join(" and ")}
          </p>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className={cn("-mr-1 h-7 shrink-0 bg-background/70 px-2", PHONE_HIT_AREA)}
            onClick={onChange}
          >
            Change
          </Button>
        </div>
        <div className="flex items-center justify-between gap-2">
          {/* The face named above, not both; for a pair the names say enough. */}
          <p className="min-w-0 text-xs text-(--wood-ink)/85 shade-on-art">
            {commanders.length === 1 && single?.typeLine.split(FACE_SEPARATOR)[0]}
          </p>
          <ColorIdentity identity={commandersIdentity(commanders)} className="shrink-0" />
        </div>
      </div>
    </CommanderPlate>
  );
}
