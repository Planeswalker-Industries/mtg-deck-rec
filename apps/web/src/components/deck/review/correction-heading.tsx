import { ILLEGAL_ISSUE, type DeckStatsReport, type ReviewIssue } from "@mtg/core/journey";
import { ArrowDown, ArrowUp } from "lucide-react";
import { cn } from "cn";
import { FOCAL_TITLE } from "@/lib/constants";
import { LEGAL_LINE, shortfallNote } from "./line-meta";
import { lineStatus, LineTally, statusWords } from "./range-bar";
import { issueWords } from "./review-issues";

/**
 * What the correction on screen is for: the problem first (the line's name), then why the pair on screen is part of it
 * (`correctionReason`), then where it stands in the overview's words and, when it is short, what that can cost. It reads
 * the deck as it stands, so it moves as moves are made and pairs are browsed.
 */
export function CorrectionHeading({
  line,
  report,
  issues,
  fallback,
  reason,
}: {
  /** The line the correction works on: a stat line's key, `CURVE_LINE`, `BRACKET_LINE` or `LEGAL_LINE`. */
  line: string;
  report: DeckStatsReport | null;
  issues: readonly ReviewIssue[];
  /** The line's name once it has neither a stat row nor an issue, as it is about to close. */
  fallback: string;
  /** Why a card of the pair is part of the problem; null where nothing is proven. */
  reason: string | null;
}) {
  const stat = report?.stats.find((s) => s.key === line);
  const issue = issues.find((i) => i.key === (line === LEGAL_LINE ? ILLEGAL_ISSUE : line));
  const words = issue && issueWords(issue, report?.bracket.limits ?? []);
  const status = stat && lineStatus(stat);
  const off = status === "below" || status === "above" ? status : null;
  const consequence = stat && off === "below" ? shortfallNote(stat.key) : null;
  const minimum = stat?.group === "colours";
  const Arrow = off === "above" ? ArrowUp : ArrowDown;
  const arrow = <Arrow aria-hidden className={`mt-0.5 size-3.5 shrink-0 ${off === "above" ? "text-warning" : "text-destructive"}`} />;
  // A card over the line's range is told in the reason, which says "above its range": it takes the status's arrow.
  const blamesOut = off === "above" && reason !== null;
  // A legality issue's detail only says a card isn't allowed, which the reason says of this one.
  const detail = line === LEGAL_LINE && reason !== null ? "" : (words?.detail ?? "");
  return (
    // From lg the two parts are the caller's grid cells: the name beside the round's controls, what follows under both.
    <div className="flex flex-col gap-1 lg:contents">
      <h2 className={cn(FOCAL_TITLE, "lg:col-start-1 lg:row-start-1 lg:self-center")}>{stat?.label ?? words?.title ?? fallback}</h2>
      {/* The reason and the numbers then share a line where there is room, which keeps the cards large. */}
      <div
        aria-live="polite"
        aria-atomic
        // The line on what being short costs makes the heading tall: a short phone then sets its lines closer.
        className={cn(
          "flex flex-col gap-1 text-sm lg:col-span-2 lg:row-start-2 lg:flex-row lg:flex-wrap lg:gap-x-4 lg:gap-y-0 lg:text-base",
          consequence && "short-phone:gap-0",
        )}
      >
        {reason !== null && (
          <p className="flex items-start gap-1.5">
            {blamesOut && arrow}
            <span>{reason}</span>
          </p>
        )}
        {stat ? (
          // The count and what being off can cost share a line where there is room, which keeps the pair's height.
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <p>
              <LineTally line={stat} />
            </p>
            {off && !blamesOut && (
              // A phone's correction gives its cards a little less where this line makes the heading tall.
              <p data-consequence={consequence ? "" : undefined} className="flex items-start gap-1.5">
                {arrow}
                {consequence ? (
                  <span>
                    <span className="sr-only">{statusWords(off, minimum)}. </span>
                    {consequence}
                  </span>
                ) : (
                  statusWords(off, minimum)
                )}
              </p>
            )}
          </div>
        ) : (
          detail && <p>{detail}</p>
        )}
      </div>
    </div>
  );
}
