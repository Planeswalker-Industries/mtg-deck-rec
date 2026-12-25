"use client";

import { useState } from "react";
import type { Route } from "next";
import { cn } from "cn";
import type { CardCategory, CardSummary } from "@mtg/core/contract";
import { PocketGrid, type PocketItem } from "@/components/cards/pocket-grid";
import { Button } from "@/components/ui/button";
import { Sheet } from "@/components/ui/sheet";
import { SECTION_TITLE, SUBSECTION_TITLE } from "@/lib/constants";
import { EXAMPLE_DECK_PREVIEW_CARDS, previewCards } from "@/lib/discover-example";
import { cardCategoryLabel } from "@/lib/labels";
import type { ExampleBuild } from "@/lib/server/discover-example";

/** The parts of a build its list needs. */
export type ListedBuild = Pick<ExampleBuild, "groups" | "basics">;

interface Group {
  category: CardCategory;
  count: number;
  items: PocketItem[];
}

const pocket = (card: CardSummary, copies = 1): PocketItem => ({
  card,
  href: `/card/${card.slug}` as Route,
  ...(copies > 1 ? { caption: <span className="font-mono">{copies}×</span> } : {}),
});

/** The build's cards by type, its basic lands among the lands. */
function groupsOf(build: ListedBuild): Group[] {
  const groups: Group[] = build.groups.map((group) => ({
    category: group.category,
    count: group.cards.length,
    items: group.cards.map((card) => pocket(card)),
  }));
  if (build.basics.length === 0) return groups;
  let lands = groups.find((group) => group.category === "land");
  if (!lands) groups.push((lands = { category: "land", count: 0, items: [] }));
  for (const basic of build.basics) {
    lands.count += basic.quantity;
    lands.items.push(pocket(basic.card, basic.quantity));
  }
  return groups;
}

/**
 * A built deck to look at only (the example page's, and Game Night's before it is saved): a few cards of each kind, and the whole list by type once asked for.
 * The folded cards aren't mounted, so their images aren't asked for.
 */
export function ExampleDeck({ build, heading = "The decklist" }: { build: ListedBuild; heading?: string }) {
  const [all, setAll] = useState(false);
  const groups = groupsOf(build);
  const preview = previewCards(
    groups.filter((group) => group.category !== "land").map((group) => group.items),
    EXAMPLE_DECK_PREVIEW_CARDS,
  );
  return (
    <Sheet padding="wide" aria-labelledby="deck-heading" className="flex flex-col gap-4">
      {/* The toggle leads the cards, so opening the list never carries it away. */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="deck-heading" className={SECTION_TITLE}>
          {heading}
        </h2>
        <Button type="button" size="lg" variant="outline" aria-expanded={all} onClick={() => setAll(!all)}>
          {all ? "Show fewer" : "Show the whole deck"}
        </Button>
      </div>
      {/* A pocket's own 4 px edge hangs outside the sheet's margin, so the cards line up with the heading. */}
      <div className="-mx-1 flex flex-col gap-4">
        {all ? (
          groups.map((group) => (
            <div key={group.category} className="flex flex-col gap-2">
              <h3 className={cn(SUBSECTION_TITLE, "px-1")}>
                {cardCategoryLabel[group.category]}{" "}
                <span className="font-mono text-base font-normal text-muted-foreground">{group.count}</span>
              </h3>
              <PocketGrid items={group.items} label={cardCategoryLabel[group.category]} zoomable />
            </div>
          ))
        ) : (
          <PocketGrid items={preview} label="Some of the deck's cards" zoomable />
        )}
      </div>
    </Sheet>
  );
}
