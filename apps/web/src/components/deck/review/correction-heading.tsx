import { BRACKET_LINE, ILLEGAL_ISSUE, type DeckStatsReport, type ReviewIssue } from "@mtg/core/journey";
import { limitOver, limitUseText } from "@mtg/core/commander";
import { ArrowDown, ArrowUp } from "lucide-react";
import { SECTION_TITLE } from "@/lib/constants";
import { LEGAL_LINE, shortfallNote } from "./line-meta";
import { lineStatus, LineTally, statusWords } from "./range-bar";
import { issueWords } from "./review-issues";

/**
 * What the correction on screen is for: the line's name, where it stands in the overview's words and, when it is short,
 * what that can cost. It reads the deck as it stands, so it moves as moves are made.
 */
export function CorrectionHeading({
  line,
  report,
  issues,
  fallback,
}: {
  /** The line the correction works on: a stat line's key, `CURVE_LINE`, `BRACKET_LINE` or `LEGAL_LINE`. */
  line: string;
  report: DeckStatsReport | null;
  issues: readonly ReviewIssue[];
  /** The line's name once it has neither a stat row nor an issue, as it is about to close. */
  fallback: string;
}) {
  const stat = report?.stats.find((s) => s.key === line);
  const issue = issues.find((i) => i.key === (line === LEGAL_LINE ? ILLEGAL_ISSUE : line));
  const words = issue && issueWords(issue);
  const status = stat && lineStatus(stat);
  const off = status === "below" || status === "above" ? status : null;
  const consequence = stat && off === "below" ? shortfallNote(stat.key) : null;
  const minimum = stat?.group === "colours";
  const Arrow = off === "above" ? ArrowUp : ArrowDown;
  // The issue list points at the bracket section, which a correction doesn't show: the limits broken stand in for it.
  const detail =
    line === BRACKET_LINE ? (report?.bracket.limits ?? []).filter(limitOver).map(limitUseText).join(", ") : (words?.detail ?? "");
  return (
    <div className="flex flex-col gap-1">
      <h2 className={SECTION_TITLE}>{stat?.label ?? words?.title ?? fallback}</h2>
      <div aria-live="polite" aria-atomic className="flex flex-col gap-1 text-sm">
        {stat ? (
          <p>
            <LineTally line={stat} />
          </p>
        ) : (
          detail && <p>{detail}</p>
        )}
        {off && (
          <p className="flex items-start gap-1.5">
            <Arrow aria-hidden className={`mt-0.5 size-3.5 shrink-0 ${off === "above" ? "text-warning" : "text-destructive"}`} />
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
    </div>
  );
}
