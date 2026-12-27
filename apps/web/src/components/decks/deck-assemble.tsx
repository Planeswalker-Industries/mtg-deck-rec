"use client";

import { useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import type { Route } from "next";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ChevronLeft } from "lucide-react";
import type { CardCategory, CardId, CardSummary, DeckId } from "@mtg/core/contract";
import { sortCards, type ChecklistLine } from "@mtg/core/journey";
import { cn } from "cn";
import {
  CardFilters,
  deckPips,
  EMPTY_CARD_FILTERS,
  hasCardFilters,
  matchesCardFilters,
  type CardFilterValue,
} from "@/components/cards/card-filters";
import { CardPlate } from "@/components/cards/card-plate";
import { PlateScope } from "@/components/cards/plate-scope";
import { usePlatePresence } from "@/components/cards/use-plate-presence";
import { useKeyedCallback } from "@/components/cards/use-keyed-callback";
import { CommanderPlate } from "@/components/cards/commander-plate";
import { CollapsibleGroup } from "@/components/cards/collapsible-group";
import { PocketGrid } from "@/components/cards/pocket-grid";
import { PageTour } from "@/components/tour/page-tour";
import { useCardSort, useDeckView } from "@/components/decks/deck-view";
import { Button, buttonVariants } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { ErrorText } from "@/components/ui/error-text";
import { Label } from "@/components/ui/label";
import { ProgressBar } from "@/components/ui/progress-bar";
import { Switch } from "@/components/ui/switch";
import { getApis } from "@/lib/api/client";
import {
  ASSEMBLE_BUILT_PARAM,
  ASSEMBLE_BUILT_VALUE,
  DECK_BUILT_COPY_PARAM,
  DECK_BUILT_COPY_VALUE,
  PHONE_HIT_AREA,
  SEAL_BUTTON,
  PAGE_TITLE,
  PLATE_COLUMNS,
} from "@/lib/constants";
import type { DeckPageData } from "@/lib/server/deck-page";
import { cardCategoryLabel } from "@/lib/labels";
import { stashPendingCopy, takePendingCopy } from "@/lib/pending-copy";
import { useAssembleChecklist } from "./use-assemble-checklist";
import { Sheet, SHEET_STACK } from "@/components/ui/sheet";
import { useResetWhenHidden } from "@/lib/use-reset-when-hidden";
import { usePricedCards } from "@/lib/shown-prices";

/** Percent of the progress bar a fully found deck fills. */
const FULL_PERCENT = 100;

/** Mark as built once every card is found: the ask, saving, then the outcome. */
type MarkState = { kind: "ask" } | { kind: "saving" } | { kind: "done" } | { kind: "failed"; message: string };

type GroupKey = "commander" | "companion" | CardCategory;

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
 * A saved deck as a checklist: the commander and the 99 by type, each group its own collapsible sheet under the shared
 * filters. Tapping a card marks every copy of it found (it dims); the marks stay in this browser per deck.
 */
export function DeckAssemble({
  code,
  commanderSlug,
  name,
  commanders,
  companion,
  groups: deckGroups,
  deckId,
  isOwner,
  alreadyBuilt,
  signedIn,
  resumeBuilt,
}: {
  code: string;
  commanderSlug: string;
  name: string;
  commanders: CardSummary[];
  /** The card beside the 100 (T126): gathered with the rest. */
  companion: CardSummary | null;
  groups: DeckPageData["groups"];
  deckId: DeckId;
  /** The owner's BUILT! turns the deck's Built switch on; anyone else's makes their own built copy and opens it. */
  isOwner: boolean;
  /** The owner's Built switch; always false for anyone else (their BUILT! makes a new copy each time). */
  alreadyBuilt: boolean;
  signedIn: boolean;
  /** Back from sign-in with `?built=1`: BUILT! once if this browser asked for it, then drop the param. */
  resumeBuilt: boolean;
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
      ...(companion ? [{ key: "companion" as const, label: "Companion", entries: [{ card: companion, quantity: 1 }] }] : []),
      ...deckGroups.map((g) => ({ key: g.category, label: cardCategoryLabel[g.category], entries: g.cards })),
    ],
    [commanders, companion, deckGroups],
  );
  const lines = useMemo<ChecklistLine[]>(
    () => allGroups.flatMap((g) => g.entries.map((e) => ({ id: e.card.id, quantity: e.quantity }))),
    [allGroups],
  );
  const checklist = useAssembleChecklist(code, lines);
  const { found } = checklist;
  const pips = useMemo(() => deckPips(allGroups.flatMap((g) => g.entries.map((e) => e.card))), [allGroups]);
  const quantities = useMemo(() => new Map(lines.map((line) => [line.id, line.quantity])), [lines]);

  const router = useRouter();
  const assemblePath = `/decks/${commanderSlug}/${code}/assemble`;
  const [built, setBuilt] = useState(alreadyBuilt);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [mark, setMark] = useState<MarkState>({ kind: "ask" });
  // Back from the copy BUILT! made: the page is shown again as it was left, so the dialog's "Copying…" goes.
  useResetWhenHidden(() => {
    if (mark.kind !== "saving") return;
    setMark({ kind: "ask" });
    setDialogOpen(false);
  });

  /**
   * The owner's BUILT! turns the deck's Built switch on and says so. Anyone else's makes their own copy, already built
   * and linked to this deck, and opens it: success keeps "Copying…" until the copy's page loads.
   */
  const saveBuilt = (): Promise<void> =>
    isOwner
      ? getApis()
          .actions.setDeckBuilt({ deckId, isBuilt: true })
          .then((result) => {
            if (result.ok) {
              setBuilt(true);
              setMark({ kind: "done" });
            } else setMark({ kind: "failed", message: result.error.message });
          })
      : getApis()
          .actions.copyDeck({ deckId, built: true })
          .then((result) => {
            if (result.ok) {
              const copyPath = `/decks/${result.data.commanderSlug}/${result.data.code}`;
              router.push(`${copyPath}?${DECK_BUILT_COPY_PARAM}=${DECK_BUILT_COPY_VALUE}` as Route);
            } else setMark({ kind: "failed", message: result.error.message });
          });

  function markBuilt() {
    setMark({ kind: "saving" });
    void saveBuilt();
  }

  function resumeBuild() {
    setDialogOpen(true);
    if (!alreadyBuilt) markBuilt();
  }

  function openDialog() {
    if (mark.kind !== "saving") setMark({ kind: "ask" });
    setDialogOpen(true);
  }

  /** Finding the last card asks once; a reload that restores a complete list doesn't (owner, 2026-12-01: no header button). */
  function toggleCard(id: CardId) {
    const completes = !found.has(id) && checklist.foundCount + (quantities.get(id) ?? 0) === checklist.total;
    checklist.toggle(id);
    if (completes) openDialog();
  }

  // Back from sign-in with ?built=1: clear the param, and only when this browser pressed BUILT! before signing in, open
  // the dialog on the outcome (saving at once unless it's built already). A shared link with the param does nothing.
  const resumed = useRef(false);
  useEffect(() => {
    if (!resumeBuilt || resumed.current) return;
    resumed.current = true;
    router.replace(assemblePath as Route, { scroll: false });
    if (!signedIn || !takePendingCopy(deckId, "built")) return;
    // The request lives in localStorage, readable only after hydration, so the dialog opens from here.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    resumeBuild();
    // resumeBuild reads only props, the router and state setters; the ref keeps this to one run per return from sign-in.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resumeBuilt, signedIn, deckId, alreadyBuilt, assemblePath, router]);

  const [filters, setFilters] = useState<CardFilterValue>(EMPTY_CARD_FILTERS);
  const [hideFound, setHideFound] = useState(false);
  const [collapsed, setCollapsed] = useState<ReadonlySet<GroupKey>>(new Set());
  const [view, setView] = useDeckView("assemble");
  const [sort, setSort] = useCardSort("assemble");
  // The filter bar answers at once; the list follows at a lower priority, rendered between frames.
  const listFilters = useDeferredValue(filters);
  const listSort = useDeferredValue(sort);
  const listHideFound = useDeferredValue(hideFound);
  // A change the list hasn't rendered yet: its groups' headings wait for it, as they do for the motion it brings.
  const listPending = listFilters !== filters || listSort !== sort || listHideFound !== hideFound;
  const [confirmingReset, setConfirmingReset] = useState(false);

  const listed = useMemo(() => allGroups.flatMap((group) => group.entries.map((e) => e.card)), [allGroups]);
  const { priceOf } = usePricedCards(listed);
  const shownGroups = useMemo(
    () =>
      allGroups.flatMap((group) => {
        const entries = group.entries.filter(
          // Assemble has no search box, so there is no search text to match.
          (e) => !(listHideFound && found.has(e.card.id)) && matchesCardFilters(e.card, "", listFilters),
        );
        // A price sort goes by the price shown.
        return entries.length > 0 ? [{ ...group, entries: sortCards(entries, listSort, (e) => priceOf(e.card)) }] : [];
      }),
    [allGroups, listFilters, listHideFound, found, listSort, priceOf],
  );

  // As plates, the cards a filter (or Hide found) hides erase before the groups take their new shape.
  const present = usePlatePresence(
    shownGroups,
    (g) => g.key,
    (g) => g.entries,
    (e) => e.card.id,
    (g) => view === "plates" && !collapsed.has(g.key),
  );
  const visibleGroups =
    view === "plates"
      ? present
      : shownGroups.map((group) => ({ group, entries: group.entries.map((entry) => ({ entry, leaving: false, gone: () => {} })) }));

  // One stable select per card, so toggling one card re-renders that plate alone.
  const selectFor = useKeyedCallback(toggleCard);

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
    <div className={SHEET_STACK}>
      <PageTour id="assemble" />
      {/* The commander plate, as the deck tool opens on: the page's name and the deck's over the art, progress along its foot. */}
      <CommanderPlate commanders={commanders} companion={companion} priority className="max-sm:-mx-4">
        <div className="flex flex-col gap-3 p-4 sm:p-6">
          <div className="min-w-0">
            <h1 className={`${PAGE_TITLE} text-(--wood-ink) shade-on-art`}>Assemble</h1>
            <p className="max-w-xl truncate font-semibold text-(--wood-ink)/85 shade-on-art">{name}</p>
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
                <span className="text-sm text-(--wood-ink) shade-on-art">Unmark every card?</span>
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
              <div className="flex flex-wrap items-center justify-end gap-x-3 gap-y-2">
                {/* No count on the plate (the bar shows progress); screen readers still hear it. */}
                <p className="sr-only" aria-live="polite">
                  {checklist.foundCount} of {checklist.total} found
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
        pips={pips}
        phoneTourTarget="assemble.filters"
        value={filters}
        onChange={setFilters}
        sort={sort}
        onSortChange={setSort}
        view={view}
        onViewChange={setView}
        leading={
          // Wrapped, not tied by id: the filters render this twice (the bar from sm up, the phone overlay).
          <Label data-tour="assemble.hide-found" className="flex min-h-11 items-center gap-3 text-sm font-normal">
            <Switch className="after:-inset-y-3.5" checked={hideFound} onCheckedChange={setHideFound} />
            Hide found
          </Label>
        }
      />

      <PlateScope active={view === "plates"}>
        {visibleGroups.length === 0 ? (
          <Sheet as="div" className="flex flex-col items-start gap-2">
            <p>{hideFound && checklist.allFound && !hasCardFilters(filters) ? "Every card is found." : "No cards match those filters."}</p>
            <Button type="button" variant="outline" className={PHONE_HIT_AREA} onClick={clearFilters}>
              {hideFound && !hasCardFilters(filters) ? "Show found cards" : "Clear filters"}
            </Button>
          </Sheet>
        ) : (
          visibleGroups.map(({ group, entries }, i) => (
            <CollapsibleGroup
              pending={listPending}
              key={group.key}
              id={`assemble-${group.key}`}
              label={group.label}
              open={!collapsed.has(group.key)}
              tourTarget={i === 0 ? "assemble.group" : undefined}
              onToggle={() => toggleGroup(group.key)}
            >
              {view === "plates" ? (
                <ul aria-label={group.label} className={PLATE_COLUMNS}>
                  {entries.map(({ entry: { card, quantity }, leaving, gone }) => (
                    <CardPlate
                      key={card.id}
                      leaving={leaving}
                      onGone={gone}
                      card={card}
                      quantity={quantity}
                      commander={group.key === "commander"}
                      found={found.has(card.id)}
                      onSelect={selectFor(card.id)}
                    />
                  ))}
                </ul>
              ) : (
                <PocketGrid
                  zoomable
                  label={group.label}
                  onSelect={(card) => toggleCard(card.id)}
                  items={entries.map(({ entry: { card, quantity } }) => ({
                    card,
                    found: found.has(card.id),
                    caption: quantity > 1 ? <span className="font-mono">×{quantity}</span> : undefined,
                  }))}
                />
              )}
            </CollapsibleGroup>
          ))
        )}
      </PlateScope>

      <Dialog open={dialogOpen} onOpenChange={(open) => mark.kind !== "saving" && setDialogOpen(open)}>
        <DialogContent showCloseButton={false}>
          <DialogHeader>
            <DialogTitle>Nice Deck!</DialogTitle>
            <DialogDescription>
              {mark.kind === "done"
                ? `${name} is marked built.`
                : built
                  ? "This deck is marked built."
                  : isOwner
                    ? "Mark this deck BUILT and you won't see its cards recommended in the deck tool when you build from your collection unless you have duplicates available."
                    : "BUILT! adds a built copy of this deck to My Decks. You won't see its cards recommended in the deck tool when you build from your collection unless you have duplicates available."}
            </DialogDescription>
          </DialogHeader>
          {mark.kind === "failed" && <ErrorText>{mark.message}</ErrorText>}
          <DialogFooter>
            {built ? (
              <Button type="button" variant="outline" className={PHONE_HIT_AREA} onClick={() => setDialogOpen(false)}>
                Done
              </Button>
            ) : (
              <>
                <Button
                  type="button"
                  variant="outline"
                  className={PHONE_HIT_AREA}
                  disabled={mark.kind === "saving"}
                  onClick={() => setDialogOpen(false)}
                >
                  Not now
                </Button>
                {signedIn ? (
                  <button
                    type="button"
                    className={cn(SEAL_BUTTON, "disabled:pointer-events-none disabled:opacity-50")}
                    disabled={mark.kind === "saving"}
                    onClick={markBuilt}
                  >
                    {mark.kind === "saving" ? (isOwner ? "Marking…" : "Copying…") : "BUILT!"}
                  </button>
                ) : (
                  <Link
                    href={`/sign-in?next=${encodeURIComponent(`${assemblePath}?${ASSEMBLE_BUILT_PARAM}=${ASSEMBLE_BUILT_VALUE}`)}` as Route}
                    className={SEAL_BUTTON}
                    onClick={() => stashPendingCopy(deckId, "built")}
                  >
                    BUILT!
                  </Link>
                )}
              </>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
