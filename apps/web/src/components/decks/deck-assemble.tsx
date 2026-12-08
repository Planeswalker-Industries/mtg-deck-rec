"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import type { Route } from "next";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ChevronLeft } from "lucide-react";
import type { CardCategory, CardId, CardSummary, DeckId } from "@mtg/core/contract";
import { sortCards, type ChecklistLine } from "@mtg/core/journey";
import { cn } from "cn";
import { MANA_COLORS } from "@mtg/core/collection";
import {
  CardFilters,
  EMPTY_CARD_FILTERS,
  hasCardFilters,
  matchesCardFilters,
  type CardFilterPips,
  type CardFilterValue,
} from "@/components/cards/card-filters";
import { CardPlate } from "@/components/cards/card-plate";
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
  PAGE_SHEET,
  PHONE_HIT_AREA,
  SEAL_BUTTON,
} from "@/lib/constants";
import type { DeckPageData } from "@/lib/server/deck-page";
import { cardCategoryLabel } from "@/lib/labels";
import { stashPendingCopy, takePendingCopy } from "@/lib/pending-copy";
import { useAssembleChecklist } from "./use-assemble-checklist";

/** Percent of the progress bar a fully found deck fills. */
const FULL_PERCENT = 100;

/** Mark as built once every card is found: the ask, saving, then the outcome. */
type MarkState = { kind: "ask" } | { kind: "saving" } | { kind: "done" } | { kind: "failed"; message: string };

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

/** The tour's last step lights the first card shown, wherever the filters leave it. */
const CARD_TOUR_TARGET = "assemble.card";

/** A card needs at least this many colours for the Multicolor pip to find it. */
const MULTICOLOR_MIN_COLORS = 2;

/** Only the colour pips this deck's cards use: its colours, Colorless if it has colourless cards, Multicolor if any. */
function deckPips(cards: readonly CardSummary[]): CardFilterPips {
  return {
    colors: MANA_COLORS.filter((color) => cards.some((card) => card.colorIdentity.includes(color))),
    colorless: cards.some((card) => card.colorIdentity === ""),
    multicolor: cards.some((card) => card.colorIdentity.length >= MULTICOLOR_MIN_COLORS),
  };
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
  const pips = useMemo(() => deckPips(allGroups.flatMap((g) => g.entries.map((e) => e.card))), [allGroups]);
  const quantities = useMemo(() => new Map(lines.map((line) => [line.id, line.quantity])), [lines]);

  const router = useRouter();
  const assemblePath = `/decks/${commanderSlug}/${code}/assemble`;
  const [built, setBuilt] = useState(alreadyBuilt);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [mark, setMark] = useState<MarkState>({ kind: "ask" });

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
  const [confirmingReset, setConfirmingReset] = useState(false);

  const shownGroups = useMemo(
    () =>
      allGroups.flatMap((group) => {
        const entries = group.entries.filter(
          // Assemble has no search box, so there is no search text to match.
          (e) => !(hideFound && found.has(e.card.id)) && matchesCardFilters(e.card, "", filters),
        );
        return entries.length > 0 ? [{ ...group, entries: sortCards(entries, sort, (e) => e.card) }] : [];
      }),
    [allGroups, filters, hideFound, found, sort],
  );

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

  // The first card on the page, for the tour's last step.
  const firstCardId = shownGroups[0]?.entries[0]?.card.id;

  return (
    <div data-tour="assemble.page" className="flex flex-col gap-5">
      <PageTour id="assemble" />
      {/* The commander plate, as the deck tool opens on: the page's name and the deck's over the art, progress along its foot. */}
      <CommanderPlate commanders={commanders} priority className="max-sm:-mx-4">
        <div className="flex flex-col gap-3 p-4 sm:p-5">
          <div className="min-w-0">
            <h1 className="font-heading text-2xl leading-tight font-semibold tracking-tight text-(--wood-ink) text-on-art">Assemble</h1>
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
        pipsTourTarget="assemble.pips"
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

      {shownGroups.length === 0 ? (
        <div className={cn(PAGE_SHEET, "items-start gap-2")}>
          <p>{hideFound && checklist.allFound && !hasCardFilters(filters) ? "Every card is found." : "No cards match those filters."}</p>
          <Button type="button" variant="outline" className={PHONE_HIT_AREA} onClick={clearFilters}>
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
                    onSelect={() => toggleCard(card.id)}
                    tourTarget={card.id === firstCardId ? CARD_TOUR_TARGET : undefined}
                  />
                ))}
              </ul>
            ) : (
              <PocketGrid
                zoomable
                label={group.label}
                onSelect={(card) => toggleCard(card.id)}
                items={group.entries.map(({ card, quantity }) => ({
                  card,
                  found: found.has(card.id),
                  ...(card.id === firstCardId && { tourTarget: CARD_TOUR_TARGET }),
                  caption: quantity > 1 ? <span className="font-mono">×{quantity}</span> : undefined,
                }))}
              />
            )}
          </CollapsibleGroup>
        ))
      )}

      <Dialog open={dialogOpen} onOpenChange={(open) => mark.kind !== "saving" && setDialogOpen(open)}>
        <DialogContent showCloseButton={false}>
          <DialogHeader>
            <DialogTitle className="font-heading text-xl font-semibold tracking-tight">Nice Deck!</DialogTitle>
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
