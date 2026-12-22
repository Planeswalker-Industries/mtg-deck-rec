"use client";

import type { ReactNode, Ref } from "react";
import type { CardId, CardSummary } from "@mtg/core/contract";
import type { CoverageCounts, DeckStatsReport, ReviewIssue, ReviewVerdict } from "@mtg/core/journey";
import type { DeckEntry } from "@mtg/core/scoring";
import { ArrowRight } from "lucide-react";
import { cn } from "cn";
import { SEAL_BUTTON, SEAL_OUTLINE_BUTTON } from "@/lib/constants";
import type { Finder } from "./find-button";
import { Fundamentals, type CardsFor } from "./fundamentals";
import { HardToCast, listedHardToCast } from "./hard-to-cast";
import { ManaSources } from "./mana-sources";
import { ReviewBracket } from "./review-bracket";
import { ReviewCurve } from "./review-curve";
import { ReviewIssues } from "./review-issues";
import { ReviewVerdictHeader } from "./review-verdict";

/**
 * Review's overview in two parts, for the caller's two sheets (about 68/32 from `lg`, one column below): `ReviewMain`
 * is the verdict, the issues, the fundamentals, the curve and, closed, the card types and the bracket; `ReviewSide` the
 * mana sources, the hard-to-cast cards and, from `lg`, the two ways on. Neither draws a sheet of its own. Below `lg`
 * `ReviewActionBar` holds the two ways on at the foot of the window.
 */
export { CompactOverview } from "./compact-overview";
export type { CardsFor };

export function ReviewMain({
  report,
  verdict,
  issues,
  cards,
  cardsFor,
  coverage,
  illegalCards = [],
  combosAction = null,
  find,
  preview,
  error,
  headingRef,
}: {
  /** Null for a deck with no targets. */
  report: DeckStatsReport | null;
  verdict: ReviewVerdict;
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
  preview: { open: () => void; disabled: boolean } | null;
  /** Why the cards to trade couldn't be loaded. */
  error: string | null;
  headingRef?: Ref<HTMLHeadingElement>;
}) {
  return (
    <div className="flex flex-col gap-4">
      <ReviewVerdictHeader verdict={verdict} report={report} headingRef={headingRef} />
      <ReviewIssues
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
}

/** The two ways on from Review, stacked in the side sheet or in one row in the bar. One of the two shows at a width. */
function ReviewActions({ onExploreSwaps, onFinish, row = false, className }: ActionProps & { row?: boolean; className?: string }) {
  return (
    <div className={cn("flex gap-2", !row && "flex-col", className)}>
      <button
        type="button"
        data-tour="review.explore"
        className={cn(SEAL_BUTTON, "cursor-pointer", row && "flex-1")}
        onClick={onExploreSwaps}
      >
        Explore swaps
        <ArrowRight aria-hidden className="size-4" />
      </button>
      <button type="button" className={cn(SEAL_OUTLINE_BUTTON, "cursor-pointer")} onClick={onFinish}>
        Finish deck
      </button>
    </div>
  );
}

/**
 * The two ways on below `lg`, stuck to the foot of the window while the overview scrolls. It sits in the flow as the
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
  actionSlot,
}: ActionProps & {
  report: DeckStatsReport | null;
  cards: ReadonlyMap<CardId, CardSummary>;
  cardsFor: CardsFor;
  find: Finder | null;
  /** Anything more for the foot of the sheet, under the two actions; it stays there at every width. */
  actionSlot?: ReactNode;
}) {
  const colours = colourLines(report);
  const hardToCast = report?.mana.hardToCast ?? [];
  const cautions = listedHardToCast(hardToCast, cards).length > 0;
  return (
    <div className="flex flex-col gap-4">
      <ManaSources lines={colours} cardsFor={cardsFor} find={find} help={!cautions} />
      {cautions && (
        <div className={colours.length > 0 ? "border-t border-seam pt-4" : undefined}>
          <HardToCast hardToCast={hardToCast} cards={cards} />
        </div>
      )}
      <div
        className={cn(
          "flex flex-col gap-2",
          (colours.length > 0 || cautions) && "border-t border-seam pt-4",
          !actionSlot && "max-lg:hidden",
        )}
      >
        <ReviewActions onExploreSwaps={onExploreSwaps} onFinish={onFinish} className="max-lg:hidden" />
        {actionSlot}
      </div>
    </div>
  );
}
