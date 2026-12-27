"use client";

import { useDeferredValue, useMemo, useState, type ReactNode } from "react";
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
import { PlateScope } from "@/components/cards/plate-scope";
import { usePlatePresence, type PresentGroup } from "@/components/cards/use-plate-presence";
import { PocketGrid } from "@/components/cards/pocket-grid";
import { DeckOriginal } from "@/components/decks/deck-original";
import { useCardSort, useDeckView } from "@/components/decks/deck-view";
import { Button } from "@/components/ui/button";
import type { DeckPageData } from "@/lib/server/deck-page";
import { cardCategoryLabel } from "@/lib/labels";
import { FOCAL_TITLE, PLATE_COLUMNS } from "@/lib/constants";
import { Sheet } from "@/components/ui/sheet";

type DeckGroup = DeckPageData["groups"][number];
type DeckEntry = DeckGroup["cards"][number];
const groupKeyOf = (group: DeckGroup) => group.category;
const cardsOf = (group: DeckGroup) => group.cards;
const cardKeyOf = (entry: DeckEntry) => entry.card.id;
/** The image view shows the filter's result at once: nothing there erases. */
const atOnce = (group: DeckGroup): PresentGroup<DeckGroup, DeckEntry> => ({
  group,
  entries: group.cards.map((entry) => ({ entry, leaving: false, gone: () => {} })),
});

/**
 * A saved deck's cards: the 99 by type, then the changes from the original when there are any. A toolbar strip with
 * the export icons (the owner's deck switches, `settings`, in a row above them), then the shared filters (Colors and
 * Cost, with Images/List and Sort, remembered in this browser) and the shown count. The filters narrow the 99, not the
 * changes from the original. Each type folds from its heading (`CollapsibleGroup`), and stays folded while filters
 * hide it and bring it back.
 *
 * `lead`: the page's own actions (Edit, Upgrade) on that first sheet, with the switches (and on a phone the export
 * icons), so a page that has no room for them in its header gets one sheet of actions rather than a strip for each.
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
  lead,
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
  /** Copy and the Export menu. */
  exportActions: ReactNode;
  /** The deck switches: the owner's Public and Built; a signed-in non-owner's locked Public; nothing signed out. */
  settings?: ReactNode;
  lead?: ReactNode;
}) {
  const [view, setView] = useDeckView();
  const [sort, setSort] = useCardSort("deck");
  const [collapsed, setCollapsed] = useState<ReadonlySet<CardCategory>>(new Set());
  const [filters, setFilters] = useState<CardFilterValue>(EMPTY_CARD_FILTERS);
  // The filter bar answers at once; the list follows at a lower priority, rendered between frames.
  const listFilters = useDeferredValue(filters);
  const listSort = useDeferredValue(sort);
  // A change the list hasn't rendered yet: its groups' headings wait for it, as they do for the motion it brings.
  const listPending = listFilters !== filters || listSort !== sort;
  const pips = useMemo(() => deckPips(groups.flatMap((group) => group.cards.map((entry) => entry.card))), [groups]);
  const total = groups.reduce((n, group) => n + group.cards.reduce((m, c) => m + c.quantity, 0), 0);
  const sorted = useMemo(
    () =>
      groups.flatMap((group) => {
        const cards = group.cards.filter((entry) => matchesCardFilters(entry.card, "", listFilters));
        return cards.length > 0 ? [{ ...group, cards: sortCards(cards, listSort, (entry) => entry.card) }] : [];
      }),
    [groups, listSort, listFilters],
  );
  const shown = sorted.reduce((n, group) => n + group.cards.reduce((m, c) => m + c.quantity, 0), 0);
  // As plates, the cards a filter hides erase before the groups take their new shape.
  const present = usePlatePresence(sorted, groupKeyOf, cardsOf, cardKeyOf, (group) => view === "plates" && !collapsed.has(group.category));
  const shownGroups = view === "plates" ? present : sorted.map(atOnce);

  return (
    <>
      {/*
        The deck switches (the owner's), and the export icons where the filter bar doesn't hold them: on phones, and on
        a deck with no cards (no filters). With neither left to show from sm up, the strip goes there.
      */}
      {(lead || settings || groups.length === 0 || exportActions) && (
        <Sheet as="div" padding="bar" className={cn("flex flex-col lg:hidden", !lead && !settings && groups.length > 0 && "sm:hidden")}>
          {lead ? (
            // One sheet: the actions, then the switches, on one row where there is room. From `sm` the export icons are
            // in the filter bar below, as on every saved deck.
            <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2 py-1">
              {lead}
              <div className={cn("flex items-center gap-2", groups.length > 0 && "sm:hidden")}>{exportActions}</div>
              {settings && (
                <div className="flex w-full flex-wrap items-center gap-x-4 border-t border-seam pt-1 sm:w-auto sm:border-t-0 sm:pt-0">
                  {settings}
                </div>
              )}
            </div>
          ) : (
            <>
              {settings && <div className="flex flex-wrap items-center gap-x-4">{settings}</div>}
              <div className={cn("flex items-center gap-2", groups.length > 0 && "sm:hidden")}>{exportActions}</div>
            </>
          )}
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
          tools={
            <>
              {/* The book's right page opens with its name, as the built deck's does. */}
              <h2 className={cn(FOCAL_TITLE, "mr-2 max-lg:hidden")}>Decklist</h2>
              {exportActions}
            </>
          }
        />
      )}

      <PlateScope active={view === "plates"}>
        {groups.length === 0 ? (
          <Sheet as="p" className="text-muted-foreground">
            This deck has no cards yet.
          </Sheet>
        ) : shownGroups.length === 0 ? (
          <Sheet as="div" className="flex flex-col items-start gap-2">
            <p>No cards in this deck match those filters.</p>
            {hasCardFilters(filters) && (
              <Button type="button" variant="outline" onClick={() => setFilters(EMPTY_CARD_FILTERS)}>
                Clear filters
              </Button>
            )}
          </Sheet>
        ) : (
          shownGroups.map(({ group, entries }) => (
            <CollapsibleGroup
              pending={listPending}
              key={group.category}
              id={`group-${group.category}`}
              padding="wide"
              label={cardCategoryLabel[group.category]}
              count={entries.reduce((n, e) => n + (e.leaving ? 0 : e.entry.quantity), 0)}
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
                <ul aria-label={cardCategoryLabel[group.category]} className={PLATE_COLUMNS}>
                  {entries.map(({ entry: { card, quantity }, leaving, gone }) => (
                    <CardPlate key={card.id} card={card} quantity={quantity} href={`/card/${card.slug}`} leaving={leaving} onGone={gone} />
                  ))}
                </ul>
              ) : (
                <PocketGrid
                  zoomable
                  label={cardCategoryLabel[group.category]}
                  items={entries.map(({ entry }) => ({
                    card: entry.card,
                    href: `/card/${entry.card.slug}`,
                    caption: entry.quantity > 1 ? <span className="font-mono">×{entry.quantity}</span> : undefined,
                  }))}
                />
              )}
            </CollapsibleGroup>
          ))
        )}
      </PlateScope>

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
