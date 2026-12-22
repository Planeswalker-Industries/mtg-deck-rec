"use client";

import type { ReactNode, Ref } from "react";
import type { CardId, CardSummary } from "@mtg/core/contract";
import type { CoverageCounts, DeckStatsReport, ReviewIssue, ReviewVerdict } from "@mtg/core/journey";
import type { DeckEntry } from "@mtg/core/scoring";
import { ArrowRight } from "lucide-react";
import { SEAL_BUTTON, SEAL_OUTLINE_BUTTON } from "@/lib/constants";
import { Fundamentals, type CardsFor } from "./fundamentals";
import { HardToCast, listedHardToCast } from "./hard-to-cast";
import { ManaSources } from "./mana-sources";
import { ReviewBracket } from "./review-bracket";
import { ReviewCurve } from "./review-curve";
import { ReviewIssues } from "./review-issues";
import { ReviewVerdictHeader } from "./review-verdict";

/**
 * Review's overview in two parts, for the caller's two sheets (about 68/32 from `lg`, one column below): `ReviewMain`
 * is the verdict, the issues, the fundamentals, the curve, the card types and the bracket; `ReviewSide` the mana
 * sources, the hard-to-cast cards and the two ways on. Neither draws a sheet of its own.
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
  curveAction,
  combosAction = null,
  onFind,
  onPreviewFixes,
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
  /** Opens a correction at the curve; null when none can be opened. */
  curveAction: { onSelect: () => void } | null;
  /** "Find combos", when there are any to find. */
  combosAction?: { label: string; onSelect: () => void } | null;
  /** Opens a correction at a stat line's key or `BRACKET_LINE`; null when none can be opened. */
  onFind: ((key: string) => void) | null;
  onPreviewFixes: (() => void) | null;
  headingRef?: Ref<HTMLHeadingElement>;
}) {
  return (
    <div className="flex flex-col gap-4">
      <ReviewVerdictHeader verdict={verdict} report={report} headingRef={headingRef} />
      <ReviewIssues issues={issues} illegalCards={illegalCards} onFind={onFind} curveAction={curveAction} onPreviewFixes={onPreviewFixes} />
      {report && (
        <>
          <Fundamentals report={report} part="fundamentals" cardsFor={cardsFor} coverage={coverage} onFind={onFind} />
          <ReviewCurve curve={report.curve} curveAction={curveAction} />
          <Fundamentals report={report} part="types" cardsFor={cardsFor} coverage={coverage} onFind={onFind} />
          <ReviewBracket
            bracket={report.bracket}
            tournamentTargets={report.tournamentTargets}
            cards={cards}
            onFind={onFind}
            combosAction={combosAction}
          />
        </>
      )}
    </div>
  );
}

export function ReviewSide({
  report,
  cards,
  cardsFor,
  onFind,
  onExploreSwaps,
  onFinish,
  actionSlot,
}: {
  report: DeckStatsReport | null;
  cards: ReadonlyMap<CardId, CardSummary>;
  cardsFor: CardsFor;
  onFind: ((key: string) => void) | null;
  onExploreSwaps: () => void;
  onFinish: () => void;
  /** Anything more for the foot of the sheet, under the two actions. */
  actionSlot?: ReactNode;
}) {
  const colours = report?.stats.filter((l) => l.group === "colours") ?? [];
  const hardToCast = report?.mana.hardToCast ?? [];
  const cautions = listedHardToCast(hardToCast, cards).length > 0;
  return (
    <div className="flex flex-col gap-4">
      <ManaSources lines={colours} cardsFor={cardsFor} onFind={onFind} help={!cautions} />
      {cautions && (
        <div className={colours.length > 0 ? "border-t border-seam pt-4" : undefined}>
          <HardToCast hardToCast={hardToCast} cards={cards} />
        </div>
      )}
      <div className={colours.length > 0 || cautions ? "flex flex-col gap-2 border-t border-seam pt-4" : "flex flex-col gap-2"}>
        <button type="button" data-tour="review.explore" className={`${SEAL_BUTTON} w-full cursor-pointer`} onClick={onExploreSwaps}>
          Explore swaps
          <ArrowRight aria-hidden className="size-4" />
        </button>
        <button type="button" className={`${SEAL_OUTLINE_BUTTON} w-full cursor-pointer`} onClick={onFinish}>
          Finish deck
        </button>
        {actionSlot}
      </div>
    </div>
  );
}
