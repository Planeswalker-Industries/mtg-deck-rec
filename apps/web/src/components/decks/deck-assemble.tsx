"use client";

import { useDeferredValue, useMemo, useState } from "react";
import type { Route } from "next";
import Link from "next/link";
import { ChevronLeft } from "lucide-react";
import type { CardCategory, CardSummary } from "@mtg/core/contract";
import { sortCards, type ChecklistLine } from "@mtg/core/journey";
import { cn } from "cn";
import { CardFilters, EMPTY_CARD_FILTERS, hasCardFilters, matchesCardFilters, type CardFilterValue } from "@/components/cards/card-filters";
import { CardPlate } from "@/components/cards/card-plate";
import { CommanderPlate } from "@/components/cards/commander-plate";
import { CollapsibleGroup } from "@/components/cards/collapsible-group";
import { PocketGrid } from "@/components/cards/pocket-grid";
import { useCardSort, useDeckView } from "@/components/decks/deck-view";
import { Button, buttonVariants } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { ProgressBar } from "@/components/ui/progress-bar";
import { Switch } from "@/components/ui/switch";
import { displayName } from "@/lib/cards";
import { PAGE_SHEET, PHONE_HIT_AREA } from "@/lib/constants";
import type { DeckPageData } from "@/lib/server/deck-page";
import { cardCategoryLabel } from "@/lib/labels";
import { useAssembleChecklist } from "./use-assemble-checklist";

/** Percent of the progress bar a fully found deck fills. */
const FULL_PERCENT = 100;

type GroupKey = "commander" | CardCategory;

interface Entry {
  card: CardSummary;
  quantity: number;
}

interface Group {
  key: GroupKey;
  label: string;
  entries: Entry[];
}

/**
 * What the search box reads besides the name: the type line and the rules keywords. The deck page has no Tagger tags,
 * so "what it does" is as far as its keywords go.
 */
const searchTerms = (card: CardSummary) => [card.typeLine, ...card.keywords];

/**
 * A saved deck as a checklist: the commander and the 99 by type, each group its own collapsible sheet under the shared
 * filters. Tapping a card marks every copy of it found (it dims); the marks stay in this browser per deck.
 */
export function DeckAssemble({
  code,
  commanderSlug,
  name,
  commanders,
  groups: deckGroups,
}: {
  code: string;
  commanderSlug: string;
  name: string;
  commanders: CardSummary[];
  groups: DeckPageData["groups"];
}) {
  const allGroups = useMemo<Group[]>(
    () => [
      ...(commanders.length > 0
        ? [
            {
              key: "commander" as const,
              label: commanders.length > 1 ? "Commanders" : "Commander",
              entries: commanders.map((card) => ({ card, quantity: 1 })),
            },
          ]
        : []),
      ...deckGroups.map((g) => ({ key: g.category, label: cardCategoryLabel[g.category], entries: g.cards })),
    ],
    [commanders, deckGroups],
  );
  const lines = useMemo<ChecklistLine[]>(
    () => allGroups.flatMap((g) => g.entries.map((e) => ({ id: e.card.id, quantity: e.quantity }))),
    [allGroups],
  );
  const checklist = useAssembleChecklist(code, lines);
  const { found } = checklist;

  const [filters, setFilters] = useState<CardFilterValue>(EMPTY_CARD_FILTERS);
  const deferredQuery = useDeferredValue(filters.query);
  const [hideFound, setHideFound] = useState(false);
  const [collapsed, setCollapsed] = useState<ReadonlySet<GroupKey>>(new Set());
  const [view, setView] = useDeckView("assemble");
  const [sort, setSort] = useCardSort("assemble");
  const [confirmingReset, setConfirmingReset] = useState(false);

  const shownGroups = useMemo(() => {
    const matching = { ...filters, query: deferredQuery };
    return allGroups.flatMap((group) => {
      const entries = group.entries.filter(
        (e) => !(hideFound && found.has(e.card.id)) && matchesCardFilters(e.card, displayName(e.card), searchTerms(e.card), matching),
      );
      return entries.length > 0 ? [{ ...group, entries: sortCards(entries, sort, (e) => e.card) }] : [];
    });
  }, [allGroups, filters, deferredQuery, hideFound, found, sort]);

  function clearFilters() {
    setFilters(EMPTY_CARD_FILTERS);
    setHideFound(false);
  }

  function toggleGroup(key: GroupKey) {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  const percent = checklist.total === 0 ? 0 : Math.round((checklist.foundCount / checklist.total) * FULL_PERCENT);

  return (
    <div className="flex flex-col gap-5">
      {/* The commander plate, as the deck tool opens on: the page's name, the deck's, and the count over the art. */}
      <CommanderPlate commanders={commanders} priority className="max-sm:-mx-4">
        <div className="flex flex-col gap-3 p-4 sm:p-5">
          <div className="min-w-0">
            <h1 className="font-heading text-2xl leading-tight font-semibold tracking-tight text-(--wood-ink) text-on-art">
              Assemble Deck
            </h1>
            <p className="max-w-xl truncate font-semibold text-(--wood-ink)/85 text-on-art">{name}</p>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
            <Link
              href={`/decks/${commanderSlug}/${code}` as Route}
              className={cn(buttonVariants({ size: "sm", variant: "outline" }), "bg-background/70", PHONE_HIT_AREA)}
            >
              <ChevronLeft aria-hidden />
              Deck
            </Link>
            {confirmingReset ? (
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-sm text-(--wood-ink) text-on-art">Unmark every card?</span>
                <Button
                  type="button"
                  size="sm"
                  variant="destructive"
                  className={PHONE_HIT_AREA}
                  onClick={() => {
                    checklist.reset();
                    setConfirmingReset(false);
                  }}
                >
                  Reset
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className={cn("bg-background/70", PHONE_HIT_AREA)}
                  onClick={() => setConfirmingReset(false)}
                >
                  Keep
                </Button>
              </div>
            ) : (
              <div className="flex items-center gap-3">
                <p className="text-sm text-(--wood-ink) tabular-nums text-on-art" aria-live="polite">
                  <span className="font-mono">{checklist.foundCount}</span> of <span className="font-mono">{checklist.total}</span> found
                </p>
                {checklist.foundCount > 0 && (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className={cn("bg-background/70", PHONE_HIT_AREA)}
                    onClick={() => setConfirmingReset(true)}
                  >
                    Reset
                  </Button>
                )}
              </div>
            )}
          </div>
        </div>
        {/* Along the plate's foot, edge to edge: a light fill over a faint track, the wood's ink. */}
        <ProgressBar value={percent} label="Cards found" className="h-1 rounded-none bg-(--wood-ink)/20" />
      </CommanderPlate>

      <CardFilters
        label="Filter this deck"
        searchLabel="Search this deck by card name, type or keyword"
        placeholder="Search by name, type or keyword"
        value={filters}
        onChange={setFilters}
        sort={sort}
        onSortChange={setSort}
        view={view}
        onViewChange={setView}
        leading={
          <div className="flex items-center gap-3">
            <Switch id="assemble-hide-found" className="after:-inset-y-3.5" checked={hideFound} onCheckedChange={setHideFound} />
            <Label htmlFor="assemble-hide-found" className="min-h-11 text-sm font-normal">
              Hide found
            </Label>
          </div>
        }
      />

      {shownGroups.length === 0 ? (
        <div className={cn(PAGE_SHEET, "items-start gap-2")}>
          <p>{hideFound && checklist.allFound && !hasCardFilters(filters) ? "Every card is found." : "No cards match those filters."}</p>
          <Button type="button" variant="outline" onClick={clearFilters}>
            {hideFound && !hasCardFilters(filters) ? "Show found cards" : "Clear filters"}
          </Button>
        </div>
      ) : (
        shownGroups.map((group) => (
          <CollapsibleGroup
            key={group.key}
            id={`assemble-${group.key}`}
            label={group.label}
            open={!collapsed.has(group.key)}
            onToggle={() => toggleGroup(group.key)}
          >
            {view === "plates" ? (
              <ul aria-label={group.label} className="grid gap-1.5 sm:grid-cols-2 lg:grid-cols-3">
                {group.entries.map(({ card, quantity }) => (
                  <CardPlate
                    key={card.id}
                    card={card}
                    quantity={quantity}
                    commander={group.key === "commander"}
                    found={found.has(card.id)}
                    onSelect={() => checklist.toggle(card.id)}
                  />
                ))}
              </ul>
            ) : (
              <PocketGrid
                zoomable
                label={group.label}
                onSelect={(card) => checklist.toggle(card.id)}
                items={group.entries.map(({ card, quantity }) => ({
                  card,
                  found: found.has(card.id),
                  caption: quantity > 1 ? <span className="font-mono">×{quantity}</span> : undefined,
                }))}
              />
            )}
          </CollapsibleGroup>
        ))
      )}
    </div>
  );
}
