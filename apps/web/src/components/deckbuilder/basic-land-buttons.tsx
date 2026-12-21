"use client";

import { useEffect, useState } from "react";
import Image from "next/image";
import type { CardSummary } from "@mtg/core/contract";
import { BASIC_LAND_NAMES } from "@mtg/core/scoring";
import { cn } from "cn";
import { MANA_SYMBOL_URL } from "@/components/deck/color-identity";
import { getApis } from "@/lib/api/client";
import { PHONE_HIT_AREA, FOCUS_RING } from "@/lib/constants";

/** The basic land each colour makes, looked up by an identity letter; a colourless commander's is Wastes. */
const BASIC_LANDS: Readonly<Record<string, string>> = BASIC_LAND_NAMES;
/** Enough results for the basic to come back beside its snow-covered and other same-named cousins. */
const LOOKUP_LIMIT = 5;
/** Intrinsic size of the mana symbol inside the button. */
const SYMBOL_PX = 20;

/** Each basic land looked up once per page, whichever deck asks: they never change. */
const lookups = new Map<string, Promise<CardSummary | null>>();

function basicLand(name: string): Promise<CardSummary | null> {
  let lookup = lookups.get(name);
  if (!lookup) {
    lookup = getApis()
      .catalog.searchCards({ q: name, cardTypes: ["land"], limit: LOOKUP_LIMIT })
      .then((r) => (r.ok ? (r.data.find((card) => card.name === name) ?? null) : null));
    // A failed lookup is forgotten, so the next deck tries again rather than going without the button.
    void lookup.then((card) => card ?? lookups.delete(name));
    lookups.set(name, lookup);
  }
  return lookup;
}

/**
 * One button per colour of the commander's identity, each adding a copy of that colour's basic land, for a player
 * typing their list in who shouldn't have to scroll to the lands for every Forest. Nothing shows before there is a
 * commander.
 */
export function BasicLandButtons({ identity, onAdd }: { identity: string | undefined; onAdd: (card: CardSummary) => void }) {
  if (identity === undefined) return null;
  return (
    <div role="group" aria-label="Add a basic land" className="ml-auto flex items-center gap-3 empty:hidden sm:gap-1">
      {[...(identity || "C")].map((color) => (
        <BasicLandButton key={color} color={color} onAdd={onAdd} />
      ))}
    </div>
  );
}

/** Keyed by colour so a commander change drops incompatible lands immediately, even during a lookup. */
function BasicLandButton({ color, onAdd }: { color: string; onAdd: (card: CardSummary) => void }) {
  const [land, setLand] = useState<CardSummary | null>(null);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    const name = BASIC_LANDS[color];
    if (!name) return;
    let current = true;
    void basicLand(name).then((card) => {
      if (current) setLand(card);
    });
    return () => {
      current = false;
    };
  }, [color]);

  if (!land) return null;
  return (
    <button
      type="button"
      aria-label={`Add ${land.name}`}
      title={`Add ${land.name}`}
      onClick={() => onAdd(land)}
      className={cn(
        PHONE_HIT_AREA,
        "flex size-8 items-center justify-center rounded-full border border-seam text-sm font-semibold text-primary",
        "transition-[border-color,transform] duration-180 ease-table hover:border-primary active:translate-y-px",
        FOCUS_RING,
      )}
    >
      {/* Keep the mana letter readable until the CDN delivers the symbol, including offline. */}
      {!loaded && color}
      <Image
        src={MANA_SYMBOL_URL(color)}
        alt=""
        width={SYMBOL_PX}
        height={SYMBOL_PX}
        unoptimized
        onLoad={(event) => setLoaded(event.currentTarget.naturalWidth > 0)}
        className={cn("size-5", !loaded && "absolute opacity-0")}
      />
    </button>
  );
}
