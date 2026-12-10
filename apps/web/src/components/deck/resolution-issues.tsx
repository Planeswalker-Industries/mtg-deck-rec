"use client";

import type { DeckIssue, DeckIssueCode, ResolvedLine } from "@mtg/core/contract";
import { CircleAlert } from "lucide-react";
import { cn } from "cn";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { ErrorText } from "@/components/ui/error-text";
import { Sheet } from "@/components/ui/sheet";

const issueCount = (n: number) => `${n} deck issue${n === 1 ? "" : "s"}`;
const companionIssueCount = (n: number) => `${n} companion issue${n === 1 ? "" : "s"}`;

/** A companion that doesn't qualify, or a card that breaks its condition (T126): errors, shown in red with an icon. */
const COMPANION_CODES: ReadonlySet<DeckIssueCode> = new Set(["INVALID_COMPANION", "COMPANION_CONDITION"]);

/**
 * One deck issue in a list. A companion issue is an error, red with its icon (`ErrorText`); its message names the card
 * that breaks the condition. The rest stay plain list items.
 */
export function DeckIssueItem({ issue }: { issue: DeckIssue }) {
  return COMPANION_CODES.has(issue.code) ? (
    <ErrorText as="li" alert={false} className="list-none">
      {issue.message}
    </ErrorText>
  ) : (
    <li>{issue.message}</li>
  );
}

/**
 * `hideIssues`: the deck tool shows no deck issues once a deck is analysed (owner, 2026-11-24: the deck bar's issues
 * chip is retired), so the collapsed list here is only for pages without the bar. A companion's issues (T126) are the
 * exception, in a collapsed list of their own.
 */
export function ResolutionIssues({
  unresolved,
  issues,
  hideIssues = false,
}: {
  unresolved: ResolvedLine[];
  issues: DeckIssue[];
  hideIssues?: boolean;
}) {
  const listIssues = issues.length > 0 && !hideIssues;
  // The companion's issues outlast the analysis: nothing else on the tool says the companion can't be played.
  const companionIssues = hideIssues ? issues.filter((issue) => COMPANION_CODES.has(issue.code)) : [];
  if (unresolved.length === 0 && !listIssues && companionIssues.length === 0) return null;

  return (
    <div className="flex flex-col gap-3">
      {/* Unmatched lines block recommendations, so they stay expanded. */}
      {unresolved.length > 0 && (
        <Alert variant="destructive">
          <AlertTitle>
            {unresolved.length} line{unresolved.length === 1 ? "" : "s"} didn&apos;t match a card
          </AlertTitle>
          <AlertDescription>
            <ul className="list-disc pl-4">
              {unresolved.map(({ line }) => (
                <li key={line.lineNo}>
                  Line {line.lineNo}: {line.raw.trim()}
                </li>
              ))}
            </ul>
            <p>Fix these lines and analyze again. Recommendations need every card matched.</p>
          </AlertDescription>
        </Alert>
      )}
      {/* Deck issues are informational; collapsed so cards stay near the top. Each list is its own sheet on the table. */}
      {listIssues && (
        <Sheet as="details" padding="bar" className="text-sm">
          <summary className="flex min-h-11 cursor-pointer items-center font-semibold text-primary">{issueCount(issues.length)}</summary>
          <IssueList issues={issues} className="mt-2" />
        </Sheet>
      )}
      {/* Collapsed too, so the swipe view below keeps its place on a phone. */}
      {companionIssues.length > 0 && (
        <Sheet as="details" padding="bar" className="text-sm">
          <summary className="flex min-h-11 cursor-pointer items-center gap-2 font-semibold text-primary">
            <CircleAlert aria-hidden className="size-4 shrink-0 text-destructive" />
            {companionIssueCount(companionIssues.length)}
          </summary>
          <IssueList issues={companionIssues} className="mt-2" />
        </Sheet>
      )}
    </div>
  );
}

function IssueList({ issues, className }: { issues: DeckIssue[]; className?: string }) {
  return (
    <ul className={cn("list-disc pl-5 text-muted-foreground", className)}>
      {issues.map((issue, i) => (
        <DeckIssueItem key={`${issue.code}:${issue.cardId ?? i}`} issue={issue} />
      ))}
    </ul>
  );
}
