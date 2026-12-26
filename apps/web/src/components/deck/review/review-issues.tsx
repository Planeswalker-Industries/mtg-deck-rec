import { useId, type ReactNode } from "react";
import { limitOver, limitUseText, type BracketLimitUse } from "@mtg/core/commander";
import { issueGroups, type IssueGroup, type ReviewIssue, type StatLine } from "@mtg/core/journey";
import type { DeckEntry } from "@mtg/core/scoring";
import { ArrowDown, ArrowUp, CircleAlert, LoaderCircle, TriangleAlert, type LucideIcon } from "lucide-react";
import { cn } from "cn";
import { Button } from "@/components/ui/button";
import { LABEL_TITLE, REGION_TITLE, UNDER_DECK_BAR } from "@/lib/constants";
import { PanelError } from "../panel-state";
import { CardStrip } from "./card-strip";
import { ReviewDisclosure } from "./disclosure";
import { FindButton, type Finder } from "./find-button";
import { findLabel, LEGAL_LINE } from "./line-meta";
import { lineStatus, OffNote, RangeBar } from "./range-bar";

const GROUP_TITLES: Readonly<Record<IssueGroup, string>> = {
  rules: "Legality and bracket",
  essentials: "Mana and roles",
  optional: "Card types and optional differences",
};
/** How many lines a closed group's row names before it counts the rest: two fit beside or under its heading on a phone. */
const SUMMARY_NAMES = 2;

/** "Preview fixes", every move at once. */
export interface PreviewAction {
  open: () => void;
  /** While the moves are being worked out: the button waits rather than read as nothing to fix. */
  busy: boolean;
  /** No moves that leave the deck better: the button isn't shown. */
  disabled: boolean;
}

interface IssueWords {
  title: string;
  detail: string;
  icon: LucideIcon;
  /** Red breaks something; amber is worth a look. */
  tone: "text-destructive" | "text-warning";
}

/**
 * What a line's count should be: "Target range 6–7". Empty for a minimum (a colour's sources), which the count and the
 * "6 short" beside it already give.
 */
function rangeWords({ range }: ReviewIssue): string {
  return range && range.high !== null ? `Target range ${range.low}–${range.high}` : "";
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
      return { title: `${issue.label}: ${count}`, detail: rangeWords(issue), icon: ArrowDown, tone: "text-destructive" };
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
      return { title: `${issue.label}: ${count}`, detail: rangeWords(issue), icon: ArrowUp, tone: "text-warning" };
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

/** A short or over line's bar in its row, from lg: the words give the range, so the bar has no caption. */
function IssueBar({ line }: { line: StatLine }) {
  return (
    <div className="hidden w-44 lg:block xl:w-56">
      <RangeBar value={line.value} target={line.target} status={lineStatus(line)} minimum={line.group === "colours"} caption={false} />
    </div>
  );
}

interface IssueListProps {
  /** Deck stats' lines, whose counts and ranges a short or over issue draws. */
  lines: readonly StatLine[];
  issues: readonly ReviewIssue[];
  limits: readonly BracketLimitUse[];
  /** The cards that aren't legal in the deck, shown under their issue. */
  illegalCards: readonly DeckEntry[];
  find: Finder | null;
}

/** `sayOptional` is off under a heading that already says it. */
function IssueList({ issues, lines, limits, illegalCards, find, sayOptional }: IssueListProps & { sayOptional: boolean }) {
  return (
    <ul className="flex flex-col divide-y divide-seam">
      {issues.map((issue) => {
        const { title, detail, icon: Icon, tone } = issueWords(issue, limits);
        const action = issueAction(issue);
        // Legality, bracket and curve rows keep to their own words; only a counted line has a bar to show.
        const line = issue.kind === "below" || issue.kind === "above" ? lines.find((l) => l.key === issue.key) : undefined;
        const button =
          action && find ? (
            <FindButton find={find} lineKey={action.lineKey} label={action.label} />
          ) : issue.kind === "short" && find?.addCards ? (
            <Button type="button" variant="outline" size="lg" onClick={find.addCards}>
              Add cards
            </Button>
          ) : null;
        return (
          <li key={`${issue.kind}:${issue.key}`} className="flex flex-col gap-2 py-2">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
              <Icon aria-hidden className={cn("size-5 shrink-0 lg:size-6", tone)} />
              <div className="flex min-w-0 flex-1 basis-48 flex-col">
                <span className="flex flex-wrap items-baseline gap-x-2 font-semibold lg:text-lg lg:leading-snug">
                  {title}
                  {/* The row's own icon is the arrow. */}
                  {line && <OffNote line={line} icon={false} />}
                  {sayOptional && issue.optional && <span className="text-xs font-normal text-muted-foreground">· Optional</span>}
                </span>
                {detail && <span className="text-sm text-muted-foreground">{detail}</span>}
              </div>
              {line && <IssueBar line={line} />}
              {/* From lg one column for the buttons, so the bars before them line up. */}
              {button && <div className="lg:flex lg:w-44 lg:justify-end">{button}</div>}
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
      <h4 id={heading} className={cn(LABEL_TITLE, "lg:text-base")}>
        {title}
      </h4>
      {children}
    </section>
  );
}

/**
 * What to look at, in its groups, each line with its way to a correction. Card types and optional differences are
 * always closed until asked for, even when they are all there is: the row counts and names what it holds.
 */
export function ReviewIssues({
  issues,
  lines,
  limits,
  illegalCards,
  find,
  preview,
  error,
}: {
  issues: readonly ReviewIssue[];
  lines: readonly StatLine[];
  limits: readonly BracketLimitUse[];
  /** The cards that aren't legal in the deck, shown under their issue. */
  illegalCards: readonly DeckEntry[];
  find: Finder | null;
  /** "Preview fixes", gone where no moves leave the deck better (owner, 2026-12-26). Null without corrections. */
  preview: PreviewAction | null;
  /** Why the cards to trade couldn't be loaded. */
  error: string | null;
}) {
  const heading = useId();
  // An optional difference that nothing can act on, neither a trade of its own nor Preview fixes, isn't listed. Under
  // bracket stays: the verdict's count includes it, and changing the bracket answers it.
  const noPlan = !preview || (!preview.busy && preview.disabled);
  const listed = issues.filter((issue) => {
    const action = issueAction(issue);
    const optional = issue.optional || issue.group === "optional";
    return !(optional && noPlan && action && find && !find.pending && find.blocked(action.lineKey) !== null);
  });
  if (listed.length === 0) return null;
  const tradable = listed.some((issue) => issueAction(issue) !== null);
  /** Preview fixes while there are moves to show, or while they are being worked out. */
  const fixes = tradable && preview && (preview.busy || !preview.disabled) ? preview : null;
  const groups = issueGroups(listed);
  const list = { lines, limits, illegalCards, find };
  return (
    <section
      aria-labelledby={heading}
      // The tour speaks of Find and Preview fixes, so with no trade to find it passes this over.
      data-tour={fixes ? "review.issues" : undefined}
      className={cn("flex flex-col gap-2 border-t border-seam pt-4", UNDER_DECK_BAR)}
    >
      {/* Every fix at once sits with the heading: under a long list it would be the last thing found. */}
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
        <h3 id={heading} className={REGION_TITLE}>
          To review
        </h3>
        {fixes && (
          <Button
            type="button"
            variant="outline"
            size="lg"
            className="aria-disabled:pointer-events-none aria-disabled:opacity-50"
            // aria-disabled, not disabled, while the plan is made: the button stays in the Tab order and says why it waits.
            aria-disabled={fixes.busy || undefined}
            onClick={() => {
              if (!fixes.busy) fixes.open();
            }}
          >
            {/* The spinner stands where the words are, so the button keeps its size. */}
            {fixes.busy && <LoaderCircle aria-hidden className="absolute animate-spin motion-reduce:animate-none" />}
            <span className={fixes.busy ? "invisible" : undefined}>Preview fixes</span>
            {fixes.busy && <span className="sr-only">Preview fixes: working them out</span>}
          </Button>
        )}
      </div>
      {error && <PanelError message={error} />}
      <div className="flex flex-col gap-4">
        {groups.map((part) =>
          part.group === "optional" ? (
            <ReviewDisclosure key={part.group} nested title={GROUP_TITLES[part.group]} summary={groupSummary(part.issues)}>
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
