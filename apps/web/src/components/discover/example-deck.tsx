"use client";

import { useState } from "react";
import type { Route } from "next";
import type { BuildResult, CardCategory } from "@mtg/core/contract";
import { CollapsibleGroup } from "@/components/cards/collapsible-group";
import { PocketGrid, type PocketItem } from "@/components/cards/pocket-grid";
import { cardCategoryLabel } from "@/lib/labels";

interface Group {
  category: CardCategory;
  count: number;
  items: PocketItem[];
}

const pocket = (card: BuildResult["groups"][number]["cards"][number]["card"], copies = 1): PocketItem => ({
  card,
  href: `/card/${card.slug}` as Route,
  ...(copies > 1 ? { caption: <span className="font-mono">{copies}×</span> } : {}),
});

/** The build's cards by type, its basic lands among the lands. */
function groupsOf(build: BuildResult): Group[] {
  const groups: Group[] = build.groups.map((group) => ({
    category: group.category,
    count: group.cards.length,
    items: group.cards.map((c) => pocket(c.card)),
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
 * The example page's built deck, to look at only: a sheet per card type, the first one open. A closed group mounts
 * nothing, so a phone asks for one type's images at a time.
 */
export function ExampleDeck({ build }: { build: BuildResult }) {
  const groups = groupsOf(build);
  const [open, setOpen] = useState<ReadonlySet<CardCategory>>(new Set(groups.slice(0, 1).map((g) => g.category)));
  const toggle = (category: CardCategory) =>
    setOpen((was) => {
      const next = new Set(was);
      if (!next.delete(category)) next.add(category);
      return next;
    });
  return (
    <>
      {groups.map((group) => (
        <CollapsibleGroup
          key={group.category}
          id={`example-${group.category}`}
          label={cardCategoryLabel[group.category]}
          count={group.count}
          open={open.has(group.category)}
          onToggle={() => toggle(group.category)}
          padding="wide"
        >
          <PocketGrid items={group.items} label={cardCategoryLabel[group.category]} zoomable />
        </CollapsibleGroup>
      ))}
    </>
  );
}
