import { ILLEGAL_ISSUE, type DeckStatsReport, type ReviewIssue } from "@mtg/core/journey";
import { cn } from "cn";
import { FOCAL_TITLE } from "@/lib/constants";
import { LEGAL_LINE } from "./line-meta";
import { LineTally, OffNote } from "./range-bar";
import { issueWords } from "./review-issues";

/**
 * What the correction on screen is for: the problem first (the line's name), then why the pair on screen is part of it
 * (`correctionReason`), then where it stands and how far off it is, with what that can cost behind the count. It reads the
 * deck as it stands, so it moves as moves are made and pairs are browsed.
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
  // A legality issue's detail only says a card isn't allowed, and an under-bracket one that the deck reads below it:
  // either way the reason has said so.
  const said = reason !== null && (line === LEGAL_LINE || issue?.kind === "under-bracket");
  const detail = said ? "" : (words?.detail ?? "");
  return (
    // From lg the two parts are the caller's grid cells: the name beside the round's controls, what follows under both.
    <div className="flex flex-col gap-1 lg:contents">
      <h2 className={cn(FOCAL_TITLE, "lg:col-start-1 lg:row-start-1 lg:self-center")}>{stat?.label ?? words?.title ?? fallback}</h2>
      {/* The reason and the numbers then share a line where there is room, which keeps the cards large. */}
      <div
        aria-live="polite"
        aria-atomic
        className="flex flex-col gap-1 text-sm lg:col-span-2 lg:row-start-2 lg:flex-row lg:flex-wrap lg:gap-x-4 lg:gap-y-0 lg:text-base"
      >
        {reason !== null && <p>{reason}</p>}
        {stat ? (
          <p className="flex flex-wrap items-baseline gap-x-3">
            <span>
              <LineTally line={stat} />
            </span>
            <OffNote line={stat} />
          </p>
        ) : (
          detail && <p>{detail}</p>
        )}
      </div>
    </div>
  );
}
