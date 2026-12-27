"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import type { CardId, CardSummary } from "@mtg/core/contract";
import type { CoverageCounts, DeckStatsReport, ReviewIssue } from "@mtg/core/journey";
import type { DeckEntry } from "@mtg/core/scoring";
import { ChevronRight, LoaderCircle } from "lucide-react";
import { cn } from "cn";
import { bringClear } from "@/lib/bring-clear";
import { SEAL_BUTTON, SEAL_OUTLINE_BUTTON } from "@/lib/constants";
import type { SwapOffer } from "../journey/use-deck-journey";
import type { Finder } from "./find-button";
import { Fundamentals, type CardsFor } from "./fundamentals";
import { HardToCast, listedHardToCast } from "./hard-to-cast";
import { ManaSources } from "./mana-sources";
import { ReviewBracket } from "./review-bracket";
import { ReviewCurve } from "./review-curve";
import { ReviewIssues, type PreviewAction } from "./review-issues";

/**
 * Review's overview in two parts, for the caller's two sheets (about 68/32 from `lg`, one column below): `ReviewMain`
 * is what follows the verdict (the issues, the fundamentals, the curve and, closed, the card types and the bracket);
 * `ReviewSide` the mana sources, the hard-to-cast cards and, from `lg`, the two ways on. Neither draws a sheet of its
 * own, and the caller lays the verdict (`ReviewVerdictHeader`) beside the round's controls. Below `lg`
 * `ReviewActionBar` holds the two ways on at the foot of the window.
 */
export { ReviewVerdictHeader } from "./review-verdict";
export type { CardsFor };

/**
 * From `lg` the two ways on stick over the foot of the side sheet: what a keyboard moves to above them scrolls clear of
 * them (their height and a little over).
 */
const CLEAR_OF_ACTIONS = "lg:[&_:is(a,button,[role=button])]:scroll-mb-36";

/**
 * Whether a box that sticks to the foot of the window is held there, over what runs on under it: it then touches the
 * window's edge, which the observer counts as a pixel short of wholly on screen. At rest it paints no paper of its own,
 * so the sheet's wash and rim show as they are.
 */
function useHeldAtFoot() {
  const ref = useRef<HTMLDivElement>(null);
  const [held, setHeld] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const observer = new IntersectionObserver(([entry]) => setHeld((entry?.intersectionRatio ?? 1) < 1), {
      rootMargin: "0px 0px -1px 0px",
      threshold: 1,
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  return [ref, held] as const;
}

export function ReviewMain({
  report,
  issues,
  cards,
  cardsFor,
  coverage,
  illegalCards = [],
  combosAction = null,
  find,
  preview,
  error,
}: {
  /** Null for a deck with no targets. */
  report: DeckStatsReport | null;
  issues: readonly ReviewIssue[];
  /** Names for combo pieces. */
  cards: ReadonlyMap<CardId, CardSummary>;
  cardsFor: CardsFor;
  coverage: CoverageCounts | null;
  illegalCards?: readonly DeckEntry[];
  /** "Find combos", when there are any to find. */
  combosAction?: { label: string; onSelect: () => void } | null;
  /** Opens a correction at a stat line's key, `CURVE_LINE`, `BRACKET_LINE` or the legal line; null without corrections. */
  find: Finder | null;
  preview: PreviewAction | null;
  /** Why the cards to trade couldn't be loaded. */
  error: string | null;
}) {
  return (
    // The verdict's rule sits above the first part, which needs no seam of its own.
    <div className="flex flex-col gap-4 [&>:first-child]:border-t-0 [&>:first-child]:pt-0">
      <ReviewIssues
        lines={report?.stats ?? []}
        limits={report?.bracket.limits ?? []}
        issues={issues}
        illegalCards={illegalCards}
        find={find}
        preview={preview}
        error={error}
      />
      {report && (
        <>
          <Fundamentals report={report} part="fundamentals" cardsFor={cardsFor} coverage={coverage} find={find} />
          <ReviewCurve curve={report.curve} find={find} />
          {/* What is secondary, one closed row each. */}
          <div className="flex flex-col divide-y divide-seam border-t border-seam">
            <Fundamentals report={report} part="types" cardsFor={cardsFor} coverage={coverage} find={find} />
            <ReviewBracket
              bracket={report.bracket}
              tournamentTargets={report.tournamentTargets}
              cards={cards}
              find={find}
              combosAction={combosAction}
            />
          </div>
        </>
      )}
    </div>
  );
}

interface ActionProps {
  onExploreSwaps: () => void;
  onFinish: () => void;
  /** Whether there is anything to swap: still being looked up, nothing, or some. */
  swaps: SwapOffer;
}

/**
 * The ways on from Review, stacked in the side sheet or in one row in the bar. One of the two shows at a width. Explore
 * swaps is busy while the pairs are looked up, at the size it keeps; with nothing to swap, Finish deck is the one way on.
 */
function ReviewActions({ onExploreSwaps, onFinish, swaps, row = false, className }: ActionProps & { row?: boolean; className?: string }) {
  const main = cn("cursor-pointer", row ? "flex-1" : "lg:min-h-14");
  return (
    <div className={cn("flex gap-2", !row && "flex-col", className)}>
      {swaps !== "none" && (
        <button
          type="button"
          className={cn(SEAL_BUTTON, main, "disabled:cursor-default disabled:opacity-60")}
          disabled={swaps === "busy"}
          aria-busy={swaps === "busy"}
          onClick={onExploreSwaps}
        >
          Explore swaps
          {swaps === "busy" ? (
            <LoaderCircle aria-hidden className="size-4 animate-spin motion-reduce:animate-none" />
          ) : (
            <ChevronRight aria-hidden className="size-4" />
          )}
        </button>
      )}
      <button
        type="button"
        className={swaps === "none" ? cn(SEAL_BUTTON, main) : cn(SEAL_OUTLINE_BUTTON, "cursor-pointer")}
        onClick={onFinish}
      >
        Finish deck
      </button>
    </div>
  );
}

/**
 * The ways on below `lg`, stuck to the foot of the window while the overview scrolls. It sits in the flow as the
 * last part of Review, so at the end of the overview it rests under the sheets and covers nothing. No safe-area inset, for
 * the docked bar's reason (`DeckStatsFooter`).
 */
export function ReviewActionBar(actions: ActionProps) {
  return (
    <div className="paper-ground sticky bottom-[var(--deck-stats-dock,0px)] z-20 -mt-4 border-t border-seam px-4 py-3 lg:hidden">
      <ReviewActions {...actions} row />
    </div>
  );
}

const colourLines = (report: DeckStatsReport | null) => report?.stats.filter((l) => l.group === "colours") ?? [];

/** Whether the side sheet has anything to show besides the two actions, which leave it below `lg`. */
export const sideHasStats = (report: DeckStatsReport | null, cards: ReadonlyMap<CardId, CardSummary>): boolean =>
  colourLines(report).length > 0 || listedHardToCast(report?.mana.hardToCast ?? [], cards).length > 0;

export function ReviewSide({
  report,
  cards,
  cardsFor,
  find,
  onExploreSwaps,
  onFinish,
  swaps,
  actionSlot,
}: ActionProps & {
  report: DeckStatsReport | null;
  cards: ReadonlyMap<CardId, CardSummary>;
  cardsFor: CardsFor;
  find: Finder | null;
  /** Anything more for the foot of the sheet, under the two actions; it stays there at every width. */
  actionSlot?: ReactNode;
}) {
  const [actionsRef, held] = useHeldAtFoot();
  const colours = colourLines(report);
  const hardToCast = report?.mana.hardToCast ?? [];
  const cautions = listedHardToCast(hardToCast, cards).length > 0;
  const stats = colours.length > 0 || cautions;
  return (
    <div className="flex flex-col">
      {stats && (
        <div className={cn("flex flex-col gap-4", CLEAR_OF_ACTIONS)} onFocus={bringClear}>
          <ManaSources lines={colours} cardsFor={cardsFor} find={find} help={!cautions} />
          {cautions && (
            <div className={colours.length > 0 ? "border-t border-seam pt-4" : undefined}>
              <HardToCast hardToCast={hardToCast} cards={cards} />
            </div>
          )}
        </div>
      )}
      {/*
        Stuck to the foot of the window while the sheet runs past it, as Swap's two answers are. A direct child of this
        column, which is as tall as the sheet: inside a shorter box it would have nowhere to stick.
      */}
      <div
        ref={actionsRef}
        className={cn(
          "sticky bottom-[var(--deck-stats-dock,0px)] z-20 -mx-2 px-2 pb-3 max-lg:hidden",
          stats && "mt-4",
          held && "paper-ground",
        )}
      >
        <ReviewActions
          onExploreSwaps={onExploreSwaps}
          onFinish={onFinish}
          swaps={swaps}
          className={stats ? "border-t border-seam pt-4" : undefined}
        />
      </div>
      {actionSlot && <div className={cn(stats && "max-lg:mt-4 max-lg:border-t max-lg:border-seam max-lg:pt-4")}>{actionSlot}</div>}
    </div>
  );
}
