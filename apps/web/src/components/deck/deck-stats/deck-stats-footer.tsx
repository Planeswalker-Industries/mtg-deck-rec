"use client";

import { useRef, useState, type ComponentProps } from "react";
import { ChevronDown, ChevronUp, TriangleAlert } from "lucide-react";
import type { StatLine } from "@mtg/core/journey";
import { cn } from "cn";
import { Drawer, DrawerContent, DrawerTitle } from "@/components/ui/drawer";
import { notifyTour, useTour } from "@/components/tour/tour-provider";
import { LevelBadge, ScoreResult } from "./level";
import { DeckStatsPanel, type StatAction } from "./deck-stats-panel";
import { MoneySlot } from "./budget-row";
import type { ShoppingCart } from "@/components/decks/use-shopping-cart";
import { DeckImpact, DeckImpactLine, IMPACT_TARGET } from "../swap/deck-impact";
import type { SwapImpact } from "../swap/use-swap-impact";

/** A drag this far up the footer opens the sheet; shorter is a tap. */
const SWIPE_OPEN_PX = 24;
/** A drag this far down the sheet's handle closes it. */
const SWIPE_CLOSE_PX = 48;
/** The bar's height, which the page reserves and sticky bars sit on (globals.css holds its usual value, 3.75rem and a rule). */
const DOCK_HEIGHT_VAR = "--deck-stats-dock-height";

/**
 * Keeps that variable at the bar's real height, which large text or a long line makes more than usual. Hidden (from
 * `dock` up) or gone, the bar leaves the variable to globals.css.
 */
function reserveHeight(bar: HTMLDivElement | null) {
  if (!bar) return;
  const root = document.documentElement;
  const observer = new ResizeObserver(() => {
    if (bar.offsetHeight > 0) root.style.setProperty(DOCK_HEIGHT_VAR, `${bar.offsetHeight}px`);
    else root.style.removeProperty(DOCK_HEIGHT_VAR);
  });
  observer.observe(bar);
  return () => {
    observer.disconnect();
    root.style.removeProperty(DOCK_HEIGHT_VAR);
  };
}

/** The sheet's gilded edge: 3px, on every side that faces the page (a phone tray's sides meet the screen's edge). */
const GILDED_TRAY = "gilded data-[side=bottom]:border-t-3 data-[side=bottom]:sm:border-x-3";

/** The tour this bar opens and its element (`lib/tours.ts`). */
const DECK_STATS_TOUR = "deck-stats";
const BAR_TARGET = "deck-stats.bar";

type PanelProps = ComponentProps<typeof DeckStatsPanel>;

/** What the sheet shows: nothing (shut), Swap's Deck impact, or all of Deck stats. */
export type StatsSheetView = "closed" | "impact" | "stats";

/**
 * Phones and tablets: a docked bar at the foot of the screen with the deck's level, opening the full readout as a
 * sheet. `dock` is the width from which the host shows a rail instead: below it the page reserves the bar's height
 * (globals.css, `data-deck-stats-dock`), and the host sets --deck-stats-dock so the swipe cards and sticky bars sit
 * above it. The deck tool leaves the bar out over Review's overview, which shows the same stats itself.
 *
 * The bar has three slots (T091): "Deck stats", the money the round spent ("$23/$50", once it spends), and the score,
 * "⚠ 3/11", or the result alone ("⬇ 2/11") while a card is on screen: the score answering it would give (the panel's
 * `after`). The sheet opens on its summary (`StatsSummary`): the offer, both scores and the stats it moves, the rest
 * faded back. What the card changes also sits by the card (`StatChips`).
 *
 * The bar adds no bottom safe-area padding: the page never opts into viewport-fit=cover, so it is never drawn under
 * the system bars, yet some Android browsers still report the 3-button nav bar as an inset (48px), which doubled the
 * bar's height (owner, 2026-12-16).
 *
 * The sheet has one close control: its handle row (tap, or swipe down). DrawerContent's own corner button is off.
 *
 * The first time the player opens the sheet on their own, it stays shut and the Deck stats tour runs instead (owner,
 * 2026-11-24). The tour ends on opening it, by swipe or tap.
 *
 * On a step that compares a pair (`comparing`: Swap, a correction) the bar is Deck impact's one line while the pair is on
 * screen (`impact`), and opens the whole comparison, with all of Deck stats a button under it. The line is never cut
 * off: it takes a second line where it must, and where the bar is under 18rem (large text) it goes under the heading,
 * the full width, the chevron staying at the top right. That bar has no Deck stats
 * tour. The host may hold what the sheet shows (`view`), so the side sheet can open Deck stats from lg, where the bar
 * itself is hidden.
 *
 * Deck stats needs targets (`stats` is null when they couldn't be loaded or the deck has none). A pair on screen still
 * has its impact then (coverage, price, ownership), so the bar is that alone, with no way to Deck stats; with neither
 * there is no bar.
 */
export function DeckStatsFooter({
  className,
  dock,
  comparing = false,
  impact = null,
  view: heldView,
  onViewChange,
  stats,
  cart = null,
}: {
  /** What Deck stats reads; null for a deck with no stat targets. */
  stats: PanelProps | null;
  /** The cart's total as Buy shows it, for the money slot where Deck stats shows no money of its own (Finish, budgeted). */
  cart?: Pick<ShoppingCart, "totalUsd" | "asOf"> | null;
  className?: string;
  dock: "lg" | "xl";
  comparing?: boolean;
  impact?: SwapImpact | null;
  view?: StatsSheetView;
  onViewChange?: (view: StatsSheetView) => void;
}) {
  const [ownView, setOwnView] = useState<StatsSheetView>("closed");
  const view = heldView ?? ownView;
  const setView = onViewChange ?? setOwnView;
  const open = view !== "closed";
  const setOpen = (next: boolean) => setView(next ? (impact ? "impact" : "stats") : "closed");
  /** The pair Deck impact compares, while the sheet shows it; a pair that has gone leaves all of Deck stats. */
  const compared = view === "impact" || !stats ? impact : null;
  const title = compared ? "Deck impact" : "Deck stats";
  const closeButton = useRef<HTMLButtonElement>(null);
  // An action opens a step under the sheet, so the sheet closes first; left open it would hide what the action did.
  const closing = (action: StatAction | null | undefined): StatAction | null =>
    action
      ? {
          ...action,
          onSelect: () => {
            setOpen(false);
            action.onSelect();
          },
        }
      : null;
  const actionFor = stats?.actionFor;
  const actions = {
    actionFor: actionFor && ((stat: StatLine) => closing(actionFor(stat))),
    curveAction: closing(stats?.curveAction),
    bracketAction: closing(stats?.bracketAction),
    combosAction: closing(stats?.combosAction),
  };
  const startY = useRef<number | null>(null);
  const swiped = useRef(false);
  const { startNow } = useTour();
  const openSheet = () => {
    if (!comparing && startNow(DECK_STATS_TOUR)) return;
    setOpen(true);
    // A tap opens the sheet as a swipe does, so it answers the tour's Swipe up step too.
    notifyTour(BAR_TARGET, "swipe");
  };
  if (!stats && !impact) return null;

  return (
    <>
      <div
        ref={reserveHeight}
        data-deck-stats-dock={dock}
        className={cn("@container fixed inset-x-0 bottom-0 z-40 border-t border-seam bg-sleeve", className)}
      >
        <button
          type="button"
          data-tour={impact ? IMPACT_TARGET : comparing ? undefined : BAR_TARGET}
          aria-expanded={open}
          // The sheet is only in the document while open, so the reference is too.
          aria-controls={open ? "deck-stats-sheet" : undefined}
          className={cn(
            "page-column min-h-15 w-full cursor-pointer touch-none items-center gap-3 px-4 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary",
            impact
              ? "flex justify-between @max-[18rem]:grid @max-[18rem]:grid-cols-[minmax(0,1fr)_auto] @max-[18rem]:gap-y-1 @max-[18rem]:py-2"
              : "grid grid-cols-[1fr_auto_1fr]",
          )}
          onPointerDown={(e) => {
            // Captured, so a mouse drag that leaves the bar still ends here.
            e.currentTarget.setPointerCapture(e.pointerId);
            startY.current = e.clientY;
            swiped.current = false;
          }}
          onPointerUp={(e) => {
            if (startY.current !== null && startY.current - e.clientY > SWIPE_OPEN_PX) {
              swiped.current = true;
              openSheet();
            }
            startY.current = null;
          }}
          onClick={(e) => {
            // The click a mouse swipe ends with is skipped. A touch swipe fires none, so the flag can outlive it: a key's
            // click (detail 0) is never skipped, and clears it.
            const skip = swiped.current && e.detail > 0;
            swiped.current = false;
            if (skip) return;
            if (open) setOpen(false);
            else openSheet();
          }}
        >
          {impact ? (
            <>
              <span className="flex shrink-0 flex-col items-start leading-tight">
                <span className="text-base font-semibold text-primary">Deck impact</span>
                {/* Read out with the line itself, which says it in full. */}
                <span aria-hidden className="text-xs text-muted-foreground">
                  If you swap
                </span>
              </span>
              {/* Under 18rem its two parts take their own places in the button's grid. */}
              <span className="flex min-w-0 items-center gap-2 @max-[18rem]:contents">
                <DeckImpactLine {...impact} className="@max-[18rem]:col-span-2 @max-[18rem]:row-start-2" />
                <ChevronUp
                  aria-hidden
                  className="size-5 shrink-0 text-primary @max-[18rem]:col-start-2 @max-[18rem]:row-start-1 @max-[18rem]:self-start"
                />
              </span>
            </>
          ) : (
            stats && (
              <>
                <span className="flex items-center gap-1 justify-self-start text-base font-semibold text-primary">
                  Deck stats
                  {stats.report.bracket.state === "under" && (
                    <TriangleAlert
                      role="img"
                      aria-label={`Under bracket ${stats.report.bracket.chosen}`}
                      className="size-4 shrink-0 text-warning"
                    />
                  )}
                </span>
                {stats.money ? <MoneySlot money={stats.money} /> : cart ? <MoneySlot money={{ ...cart, budget: undefined }} /> : <span />}
                <span className="flex shrink-0 items-center gap-2 justify-self-end">
                  {stats.after ? (
                    <ScoreResult
                      okCount={stats.after.okCount}
                      total={stats.after.total}
                      now={stats.report.okCount}
                      level={stats.report.level}
                    />
                  ) : (
                    <LevelBadge level={stats.report.level} okCount={stats.report.okCount} total={stats.report.total} compact />
                  )}
                  <ChevronUp aria-hidden className="size-5 text-primary" />
                </span>
              </>
            )
          )}
        </button>
      </div>
      <Drawer closeOnBack open={open} onOpenChange={setOpen}>
        <DrawerContent
          id="deck-stats-sheet"
          side="bottom"
          showCloseButton={false}
          aria-describedby={undefined}
          // A fixed header row over a body that scrolls on its own: a sticky header let the readout show above and
          // behind it, and the body's scroll never chains to the page.
          className={cn(GILDED_TRAY, "flex max-h-[75lvh] flex-col overflow-hidden p-0")}
        >
          <button
            ref={closeButton}
            type="button"
            aria-label={`Close ${title.toLowerCase()}`}
            className="mx-auto flex min-h-12 w-full shrink-0 cursor-pointer touch-none items-center justify-between gap-3 border-b border-seam bg-sleeve px-4 pt-2 pb-1 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary"
            onPointerDown={(e) => {
              e.currentTarget.setPointerCapture(e.pointerId);
              startY.current = e.clientY;
            }}
            onPointerUp={(e) => {
              if (startY.current !== null && e.clientY - startY.current > SWIPE_CLOSE_PX) setOpen(false);
              startY.current = null;
            }}
            onClick={() => setOpen(false)}
          >
            {/* A span, not the default h2: a heading can't sit inside a button. It still names the dialog. */}
            <DrawerTitle asChild>
              <span>{title}</span>
            </DrawerTitle>
            <ChevronDown aria-hidden className="size-5 text-primary" />
          </button>
          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pt-4 pb-[calc(1.5rem+env(safe-area-inset-bottom))]">
            {/* From lg a pair's side sheet opens this across a wide screen, so the readout keeps a readable width. */}
            <div className={cn(comparing && "lg:mx-auto lg:max-w-xl")}>
              {compared ? (
                <DeckImpact
                  {...compared}
                  inSheet
                  onAllStats={
                    stats &&
                    (() => {
                      setView("stats");
                      // The button pressed goes with the comparison: focus stays in the sheet, on its handle.
                      closeButton.current?.focus();
                    })
                  }
                />
              ) : (
                stats && <DeckStatsPanel {...stats} {...actions} />
              )}
            </div>
          </div>
        </DrawerContent>
      </Drawer>
    </>
  );
}
