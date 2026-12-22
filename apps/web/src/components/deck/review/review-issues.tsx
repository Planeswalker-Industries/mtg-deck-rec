import { useId, type ReactNode } from "react";
import { limitOver, limitUseText, type BracketLimitUse } from "@mtg/core/commander";
import { issueGroups, type IssueGroup, type ReviewIssue } from "@mtg/core/journey";
import type { DeckEntry } from "@mtg/core/scoring";
import { ArrowDown, ArrowUp, CircleAlert, TriangleAlert, type LucideIcon } from "lucide-react";
import { cn } from "cn";
import { Button } from "@/components/ui/button";
import { LABEL_TITLE, SUBSECTION_TITLE } from "@/lib/constants";
import { PanelError } from "../panel-state";
import { CardStrip } from "./card-strip";
import { ReviewDisclosure } from "./disclosure";
import { FindButton, type Finder } from "./find-button";
import { findLabel, LEGAL_LINE, shortfallNote } from "./line-meta";
import { statusWords } from "./range-bar";

const GROUP_TITLES: Readonly<Record<IssueGroup, string>> = {
  rules: "Legality and bracket",
  essentials: "Mana and roles",
  optional: "Card types and optional differences",
};
/** How many lines a closed group's row names before it counts the rest: two fit beside or under its heading on a phone. */
const SUMMARY_NAMES = 2;

interface IssueWords {
  title: string;
  detail: string;
  icon: LucideIcon;
  /** Red breaks something; amber is worth a look. */
  tone: "text-destructive" | "text-warning";
}

/** Where a line's count falls against the range it should be in: "Below the target range, 6–7". */
function lineWords({ range }: ReviewIssue, side: "below" | "above"): string {
  if (!range) return statusWords(side, false);
  const minimum = range.high === null;
  return `${statusWords(side, minimum)}, ${minimum ? range.low : `${range.low}–${range.high}`}`;
}

/** "Game Changers 5 of 3, Tutors 4 of 2": the bracket limits the deck breaks; empty when only a combo or its power does. */
export const brokenLimits = (limits: readonly BracketLimitUse[]): string => limits.filter(limitOver).map(limitUseText).join(", ");

/** `limits`: the bracket's, which its issue names. */
export function issueWords(issue: ReviewIssue, limits: readonly BracketLimitUse[]): IssueWords {
  const count = issue.value ?? 0;
  switch (issue.kind) {
    case "short":
      return { title: issue.label, detail: `A Commander deck is ${issue.target} cards.`, icon: CircleAlert, tone: "text-destructive" };
    case "illegal":
      return {
        title: `${count} ${count === 1 ? "card" : "cards"} not legal here`,
        detail: "Not allowed in this deck.",
        icon: CircleAlert,
        tone: "text-destructive",
      };
    case "legality":
      // The validator's own words; no one card to trade, so it is the decklist that changes.
      return { title: issue.label, detail: "Change it in your decklist.", icon: CircleAlert, tone: "text-destructive" };
    case "over-bracket":
      return {
        title: `Above bracket ${issue.target}`,
        detail: brokenLimits(limits) || "The deck reads above the bracket you picked.",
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

/** The line an issue's row opens a correction at, and what its button says; null when there is no trade to offer. */
function issueAction(issue: ReviewIssue): { lineKey: string; label: string } | null {
  // A short deck is filled in Add, not traded for, and a rule the whole deck breaks has no card to trade.
  if (issue.kind === "under-bracket" || issue.kind === "short" || issue.kind === "legality") return null;
  if (issue.kind === "illegal") return { lineKey: LEGAL_LINE, label: "Find a replacement" };
  if (issue.kind === "curve" || issue.kind === "over-bracket") return { lineKey: issue.key, label: "Find a trade" };
  return { lineKey: issue.key, label: findLabel(issue.label, issue.kind === "above") };
}

/** "5 · Creatures, Instants and 3 more": what a closed group holds. */
function groupSummary(issues: readonly ReviewIssue[]): string {
  const names = issues.slice(0, SUMMARY_NAMES).map((issue) => issue.label);
  const more = issues.length - names.length;
  return `${issues.length} · ${names.join(", ")}${more > 0 ? ` and ${more} more` : ""}`;
}

interface IssueListProps {
  issues: readonly ReviewIssue[];
  limits: readonly BracketLimitUse[];
  /** The cards that aren't legal in the deck, shown under their issue. */
  illegalCards: readonly DeckEntry[];
  find: Finder | null;
}

/** `sayOptional` is off under a heading that already says it. */
function IssueList({ issues, limits, illegalCards, find, sayOptional }: IssueListProps & { sayOptional: boolean }) {
  return (
    <ul className="flex flex-col divide-y divide-seam">
      {issues.map((issue) => {
        const { title, detail, icon: Icon, tone } = issueWords(issue, limits);
        const action = issueAction(issue);
        const note = issue.kind === "below" ? shortfallNote(issue.key) : null;
        return (
          <li key={`${issue.kind}:${issue.key}`} className="flex flex-col gap-2 py-2">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
              <Icon aria-hidden className={cn("size-5 shrink-0", tone)} />
              <div className="flex min-w-0 flex-1 basis-48 flex-col">
                <span className="font-semibold">
                  {title}
                  {sayOptional && issue.optional && <span className="text-xs font-normal text-muted-foreground"> · Optional</span>}
                </span>
                <span className="text-sm text-muted-foreground">{detail}</span>
                {note && <span className="text-sm">{note}</span>}
              </div>
              {action && find && <FindButton find={find} lineKey={action.lineKey} label={action.label} />}
              {issue.kind === "short" && find?.addCards && (
                <Button type="button" variant="outline" size="lg" onClick={find.addCards}>
                  Add cards
                </Button>
              )}
            </div>
            {issue.kind === "illegal" && illegalCards.length > 0 && <CardStrip entries={illegalCards} label="Cards not legal here" />}
          </li>
        );
      })}
    </ul>
  );
}

/** A group that is always open: its heading, when there is another group to tell it from. */
function OpenGroup({ title, children }: { title: string | null; children: ReactNode }) {
  const heading = useId();
  if (title === null) return children;
  return (
    <section aria-labelledby={heading} className="flex flex-col gap-1">
      <h4 id={heading} className={LABEL_TITLE}>
        {title}
      </h4>
      {children}
    </section>
  );
}

/**
 * What to look at, in its groups, each line with its way to a correction. Card types and optional differences are
 * closed until asked for, unless they are all there is: a verdict with nothing under it would be a dead end.
 */
export function ReviewIssues({
  issues,
  limits,
  illegalCards,
  find,
  preview,
  error,
}: {
  issues: readonly ReviewIssue[];
  limits: readonly BracketLimitUse[];
  /** The cards that aren't legal in the deck, shown under their issue. */
  illegalCards: readonly DeckEntry[];
  find: Finder | null;
  /** "Preview fixes", every move at once; disabled while there are none to show. Null without corrections. */
  preview: { open: () => void; disabled: boolean } | null;
  /** Why the cards to trade couldn't be loaded. */
  error: string | null;
}) {
  const heading = useId();
  if (issues.length === 0) return null;
  const tradable = issues.some((issue) => issueAction(issue) !== null);
  const groups = issueGroups(issues);
  const list = { limits, illegalCards, find };
  return (
    <section data-tour="review.issues" aria-labelledby={heading} className="flex flex-col gap-2 border-t border-seam pt-4">
      {/* Every fix at once sits with the heading: under a long list it would be the last thing found. */}
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
        <h3 id={heading} className={SUBSECTION_TITLE}>
          To review
        </h3>
        {tradable && preview && (
          <Button type="button" variant="outline" size="lg" disabled={preview.disabled} onClick={preview.open}>
            Preview fixes
          </Button>
        )}
      </div>
      {error && <PanelError message={error} />}
      <div className="flex flex-col gap-4">
        {groups.map((part) =>
          part.group === "optional" ? (
            <ReviewDisclosure
              key={part.group}
              nested
              title={GROUP_TITLES[part.group]}
              summary={groupSummary(part.issues)}
              startsOpen={groups.length === 1}
            >
              <IssueList {...list} issues={part.issues} sayOptional={false} />
            </ReviewDisclosure>
          ) : (
            <OpenGroup key={part.group} title={groups.length > 1 ? GROUP_TITLES[part.group] : null}>
              <IssueList {...list} issues={part.issues} sayOptional />
            </OpenGroup>
          ),
        )}
      </div>
    </section>
  );
}
