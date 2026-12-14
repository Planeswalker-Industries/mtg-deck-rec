"use client";

import { useRef, useState, type ComponentProps } from "react";
import { ChevronDown, ChevronUp, TriangleAlert } from "lucide-react";
import type { StatLine } from "@mtg/core/journey";
import { cn } from "cn";
import { Drawer, DrawerContent, DrawerTitle } from "@/components/ui/drawer";
import { notifyTour, useTour } from "@/components/tour/tour-provider";
import { LevelBadge, ScoreAfter, ScoreResult } from "./level";
import { DeckStatsPanel, type StatAction } from "./deck-stats-panel";
import { MoneySlot } from "./budget-row";

/** A drag this far up the footer opens the sheet; shorter is a tap. */
const SWIPE_OPEN_PX = 24;
/** A drag this far down the sheet's handle closes it. */
const SWIPE_CLOSE_PX = 48;
/** The tour this bar opens and its element (`lib/tours.ts`). */
const DECK_STATS_TOUR = "deck-stats";
const BAR_TARGET = "deck-stats.bar";

type PanelProps = ComponentProps<typeof DeckStatsPanel>;

/**
 * Phones and tablets: a docked bar at the foot of the screen with the deck's level, opening the full readout as a
 * sheet. `dock` is the width from which the host shows a rail instead: below it the page reserves the bar's height
 * (globals.css, `data-deck-stats-dock`), and the host sets --deck-stats-dock so the swipe cards and sticky bars sit
 * above it.
 *
 * The bar has three slots (T091): "Deck stats", the money the round spent ("$23/$50", once it spends), and the score,
 * "⚠ 3/11", or the result alone ("⬇ 2/11") while a card is on screen: the score answering it would give (the panel's
 * `after`). The sheet's header shows both scores, and the sheet marks each line the card moves or flips. What the card
 * changes also sits by the card (`StatChips`).
 *
 * The sheet has one close control: its handle row (tap, or swipe down). DrawerContent's own corner button is off.
 *
 * The first time the player opens the sheet on their own, it stays shut and the Deck stats tour runs instead (owner,
 * 2026-11-24). The tour ends on opening it, by swipe or tap.
 */
export function DeckStatsFooter({ className, dock, ...panel }: PanelProps & { className?: string; dock: "lg" | "xl" }) {
  const { report, after } = panel;
  const scoreAfter = after ? <ScoreAfter okCount={after.okCount} total={after.total} now={report.okCount} /> : null;
  const [open, setOpen] = useState(false);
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
  const { actionFor } = panel;
  const actions = {
    actionFor: actionFor && ((stat: StatLine) => closing(actionFor(stat))),
    bracketAction: closing(panel.bracketAction),
    combosAction: closing(panel.combosAction),
  };
  const startY = useRef<number | null>(null);
  const swiped = useRef(false);
  const { startNow } = useTour();
  const openSheet = () => {
    if (startNow(DECK_STATS_TOUR)) return;
    setOpen(true);
    // A tap opens the sheet as a swipe does, so it answers the tour's Swipe up step too.
    notifyTour(BAR_TARGET, "swipe");
  };

  return (
    <>
      <div
        data-deck-stats-dock={dock}
        className={cn("fixed inset-x-0 bottom-0 z-40 border-t border-seam bg-sleeve pb-[env(safe-area-inset-bottom)]", className)}
      >
        <button
          type="button"
          data-tour={BAR_TARGET}
          aria-expanded={open}
          // The sheet is only in the document while open, so the reference is too.
          aria-controls={open ? "deck-stats-sheet" : undefined}
          className="page-column grid min-h-12 w-full cursor-pointer touch-none grid-cols-[1fr_auto_1fr] items-center gap-3 px-4 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary"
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
          <span className="flex items-center gap-1 justify-self-start text-base font-semibold text-primary">
            Deck stats
            {report.bracket.state === "under" && (
              <TriangleAlert role="img" aria-label={`Under bracket ${report.bracket.chosen}`} className="size-4 shrink-0 text-warning" />
            )}
          </span>
          {panel.money ? <MoneySlot money={panel.money} /> : <span />}
          <span data-tour="deck-stats.score" className="flex shrink-0 items-center gap-2 justify-self-end">
            {after ? (
              <ScoreResult okCount={after.okCount} total={after.total} now={report.okCount} level={report.level} />
            ) : (
              <LevelBadge level={report.level} okCount={report.okCount} total={report.total} compact />
            )}
            <ChevronUp aria-hidden className="size-5 text-primary" />
          </span>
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
          className="flex max-h-[75lvh] flex-col overflow-hidden p-0"
        >
          <button
            type="button"
            aria-label="Close deck stats"
            className="mx-auto flex min-h-11 w-full shrink-0 cursor-pointer touch-none items-center justify-between gap-3 bg-sleeve px-4 pt-2 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary"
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
            <DrawerTitle asChild className="font-sans text-base font-semibold tracking-normal">
              <span>Deck stats</span>
            </DrawerTitle>
            <span className="flex items-center gap-3">
              <LevelBadge level={report.level} okCount={report.okCount} total={report.total} />
              {scoreAfter}
              <ChevronDown aria-hidden className="size-5 text-primary" />
            </span>
          </button>
          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pt-2 pb-[calc(1.5rem+env(safe-area-inset-bottom))]">
            <DeckStatsPanel {...panel} {...actions} />
          </div>
        </DrawerContent>
      </Drawer>
    </>
  );
}
