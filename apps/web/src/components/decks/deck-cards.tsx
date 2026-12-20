"use client";

import { useMemo, useState, type ReactNode } from "react";
import type { CardCategory, DeckId } from "@mtg/core/contract";
import { cn } from "cn";
import { sortCards } from "@mtg/core/journey";
import {
  CardFilters,
  deckPips,
  EMPTY_CARD_FILTERS,
  hasCardFilters,
  matchesCardFilters,
  type CardFilterValue,
} from "@/components/cards/card-filters";
import { CardPlate } from "@/components/cards/card-plate";
import { CollapsibleGroup } from "@/components/cards/collapsible-group";
import { PocketGrid } from "@/components/cards/pocket-grid";
import { DeckOriginal } from "@/components/decks/deck-original";
import { useCardSort, useDeckView } from "@/components/decks/deck-view";
import { Button } from "@/components/ui/button";
import type { DeckPageData } from "@/lib/server/deck-page";
import { cardCategoryLabel } from "@/lib/labels";
import { Sheet } from "@/components/ui/sheet";

/**
 * A saved deck's cards: the 99 by type, then the changes from the original when there are any. A toolbar strip with
 * the export icons (the owner's deck switches, `settings`, in a row above them), then the shared filters (Colors and
 * Cost, with Images/List and Sort, remembered in this browser) and the shown count. The filters narrow the 99, not the
 * changes from the original. Each type folds from its heading (`CollapsibleGroup`), and stays folded while filters
 * hide it and bring it back.
 */
export function DeckCards({
  deckId,
  name,
  isOwner,
  original,
  copiedFrom,
  clonedFromDeleted,
  groups,
  exportActions,
  settings,
}: {
  deckId: DeckId;
  name: string;
  isOwner: boolean;
  /** Null when the comparison isn't shown. */
  original: DeckPageData["original"];
  /** The deck this one was copied from, linked in the Changelog. */
  copiedFrom: DeckPageData["build"]["copiedFrom"];
  /** A copy of another player's deck that has since been deleted, noted in the Changelog. */
  clonedFromDeleted: boolean;
  groups: DeckPageData["groups"];
  /** Copy and Download, icon only. */
  exportActions: ReactNode;
  /** The deck switches: the owner's Public and Built; a signed-in non-owner's locked Public; nothing signed out. */
  settings?: ReactNode;
}) {
  const [view, setView] = useDeckView();
  const [sort, setSort] = useCardSort("deck");
  const [collapsed, setCollapsed] = useState<ReadonlySet<CardCategory>>(new Set());
  const [filters, setFilters] = useState<CardFilterValue>(EMPTY_CARD_FILTERS);
  const pips = useMemo(() => deckPips(groups.flatMap((group) => group.cards.map((entry) => entry.card))), [groups]);
  const total = groups.reduce((n, group) => n + group.cards.reduce((m, c) => m + c.quantity, 0), 0);
  const sorted = useMemo(
    () =>
      groups.flatMap((group) => {
        const cards = group.cards.filter((entry) => matchesCardFilters(entry.card, "", filters));
        return cards.length > 0 ? [{ ...group, cards: sortCards(cards, sort, (entry) => entry.card) }] : [];
      }),
    [groups, sort, filters],
  );
  const shown = sorted.reduce((n, group) => n + group.cards.reduce((m, c) => m + c.quantity, 0), 0);

  return (
    <>
      {/*
        The deck switches (the owner's), and the export icons where the filter bar doesn't hold them: on phones, and on
        a deck with no cards (no filters). With neither left to show from sm up, the strip goes there.
      */}
      {(settings || groups.length === 0 || exportActions) && (
        <Sheet as="div" padding="bar" className={cn("flex flex-col", !settings && groups.length > 0 && "sm:hidden")}>
          {settings && <div className="flex flex-wrap items-center gap-x-4">{settings}</div>}
          <div className={cn("flex items-center gap-2", groups.length > 0 && "sm:hidden")}>{exportActions}</div>
        </Sheet>
      )}

      {groups.length > 0 && (
        <CardFilters
          label="Filter this deck"
          pips={pips}
          value={filters}
          onChange={setFilters}
          count={{ shown, total }}
          sort={sort}
          onSortChange={setSort}
          view={view}
          onViewChange={setView}
          tools={exportActions}
        />
      )}

      {groups.length === 0 ? (
        <Sheet as="p" className="text-muted-foreground">
          This deck has no cards yet.
        </Sheet>
      ) : sorted.length === 0 ? (
        <Sheet as="div" className="flex flex-col items-start gap-2">
          <p>No cards in this deck match those filters.</p>
          {hasCardFilters(filters) && (
            <Button type="button" variant="outline" onClick={() => setFilters(EMPTY_CARD_FILTERS)}>
              Clear filters
            </Button>
          )}
        </Sheet>
      ) : (
        sorted.map((group) => (
          <CollapsibleGroup
            key={group.category}
            id={`group-${group.category}`}
            padding="wide"
            label={cardCategoryLabel[group.category]}
            count={group.cards.reduce((n, c) => n + c.quantity, 0)}
            open={!collapsed.has(group.category)}
            onToggle={() =>
              setCollapsed((prev) => {
                const next = new Set(prev);
                if (next.has(group.category)) next.delete(group.category);
                else next.add(group.category);
                return next;
              })
            }
          >
            {view === "plates" ? (
              <ul aria-label={cardCategoryLabel[group.category]} className="grid gap-1.5 sm:grid-cols-2 lg:grid-cols-3">
                {group.cards.map(({ card, quantity }) => (
                  <CardPlate key={card.id} card={card} quantity={quantity} href={`/card/${card.slug}`} />
                ))}
              </ul>
            ) : (
              <PocketGrid
                zoomable
                label={cardCategoryLabel[group.category]}
                items={group.cards.map((entry) => ({
                  card: entry.card,
                  href: `/card/${entry.card.slug}`,
                  caption: entry.quantity > 1 ? <span className="font-mono">×{entry.quantity}</span> : undefined,
                }))}
              />
            )}
          </CollapsibleGroup>
        ))
      )}

      {original && (
        <DeckOriginal
          deckId={deckId}
          name={name}
          isOwner={isOwner}
          original={original}
          view={view}
          sort={sort}
          copiedFrom={copiedFrom}
          clonedFromDeleted={clonedFromDeleted}
        />
      )}
    </>
  );
}
