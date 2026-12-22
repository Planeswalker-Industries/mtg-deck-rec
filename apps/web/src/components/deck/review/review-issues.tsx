import { useId } from "react";
import type { ReviewIssue } from "@mtg/core/journey";
import type { DeckEntry } from "@mtg/core/scoring";
import { ArrowDown, ArrowUp, CircleAlert, TriangleAlert, type LucideIcon } from "lucide-react";
import { cn } from "cn";
import { Button } from "@/components/ui/button";
import { SUBSECTION_TITLE } from "@/lib/constants";
import { CardStrip } from "./card-strip";
import { findLabel } from "./line-meta";
import { statusWords } from "./range-bar";

interface IssueWords {
  title: string;
  detail: string;
  icon: LucideIcon;
  /** Red breaks something; amber is worth a look. */
  tone: "text-destructive" | "text-warning";
}

/** A line's issue: its count, where that falls and the range it should be in. */
function lineWords(issue: ReviewIssue, side: "below" | "above"): string {
  const { range } = issue;
  if (!range) return statusWords(side, false);
  const minimum = range.high === null;
  return `${statusWords(side, minimum)} · ${minimum ? `needs ${range.low}` : `Target range ${range.low}–${range.high}`}`;
}

export function issueWords(issue: ReviewIssue): IssueWords {
  const count = issue.value ?? 0;
  switch (issue.kind) {
    case "illegal":
      return {
        title: `${count} ${count === 1 ? "card" : "cards"} not legal here`,
        detail: "Not allowed in this deck.",
        icon: CircleAlert,
        tone: "text-destructive",
      };
    case "over-bracket":
      return {
        title: `Above bracket ${issue.target}`,
        detail: "The bracket section shows the limits.",
        icon: CircleAlert,
        tone: "text-destructive",
      };
    case "below":
      return { title: `${issue.label}: ${count}`, detail: lineWords(issue, "below"), icon: ArrowDown, tone: "text-destructive" };
    case "curve":
      return {
        title: issue.label,
        detail: `${count} ${count === 1 ? "card" : "cards"} out of place`,
        icon: TriangleAlert,
        tone: "text-warning",
      };
    case "under-bracket":
      return {
        title: `Under bracket ${issue.target}`,
        detail: "The deck reads below the bracket you picked.",
        icon: TriangleAlert,
        tone: "text-warning",
      };
    case "above":
      return { title: `${issue.label}: ${count}`, detail: lineWords(issue, "above"), icon: ArrowUp, tone: "text-warning" };
  }
}

/** What an issue's row offers, when a correction can be opened for it. */
function issueAction(issue: ReviewIssue, onFind: ((key: string) => void) | null, curveAction: { onSelect: () => void } | null) {
  if (issue.kind === "illegal" || issue.kind === "under-bracket") return null;
  if (issue.kind === "curve") return curveAction && { label: "Find a trade", onSelect: curveAction.onSelect };
  if (!onFind) return null;
  const label = issue.kind === "over-bracket" ? "Find a trade" : findLabel(issue.label, issue.kind === "above");
  return { label, onSelect: () => onFind(issue.key) };
}

/** What to look at, in Review's order, each with its way to a correction. */
export function ReviewIssues({
  issues,
  illegalCards,
  onFind,
  curveAction,
  onPreviewFixes,
}: {
  issues: readonly ReviewIssue[];
  /** The cards that aren't legal in the deck, shown under their issue. */
  illegalCards: readonly DeckEntry[];
  onFind: ((key: string) => void) | null;
  curveAction: { onSelect: () => void } | null;
  onPreviewFixes: (() => void) | null;
}) {
  const heading = useId();
  if (issues.length === 0) return null;
  return (
    <section data-tour="review.issues" aria-labelledby={heading} className="flex flex-col gap-2 border-t border-seam pt-4">
      <h3 id={heading} className={SUBSECTION_TITLE}>
        To review
      </h3>
      <ul className="flex flex-col divide-y divide-seam">
        {issues.map((issue) => {
          const { title, detail, icon: Icon, tone } = issueWords(issue);
          const action = issueAction(issue, onFind, curveAction);
          return (
            <li key={`${issue.kind}:${issue.key}`} className="flex flex-col gap-2 py-2">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                <Icon aria-hidden className={cn("size-5 shrink-0", tone)} />
                <div className="flex min-w-0 flex-1 basis-48 flex-col">
                  <span className="font-semibold">
                    {title}
                    {issue.optional && <span className="text-xs font-normal text-muted-foreground"> · Optional</span>}
                  </span>
                  <span className="text-sm text-muted-foreground">{detail}</span>
                </div>
                {action && (
                  <Button type="button" variant="outline" size="lg" onClick={action.onSelect}>
                    {action.label}
                  </Button>
                )}
              </div>
              {issue.kind === "illegal" && illegalCards.length > 0 && <CardStrip entries={illegalCards} label="Cards not legal here" />}
            </li>
          );
        })}
      </ul>
      {onPreviewFixes && (
        <Button type="button" variant="outline" size="lg" className="self-start" onClick={onPreviewFixes}>
          Preview fixes
        </Button>
      )}
    </section>
  );
}
