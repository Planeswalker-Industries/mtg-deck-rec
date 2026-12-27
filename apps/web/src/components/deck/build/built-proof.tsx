"use client";

import { useId, useState } from "react";
import {
  describePopulation,
  reviewVerdict,
  shownCardsOff,
  type DeckStatsReport,
  type ReviewVerdict,
  type StatLine,
} from "@mtg/core/journey";
import { ArrowDown, ArrowUp, Check, ChevronDown, ChevronRight, ChevronUp, CircleAlert, CircleCheck, TriangleAlert } from "lucide-react";
import { cn } from "cn";
import { Skeleton } from "@/components/ui/skeleton";
import { Tip } from "@/components/ui/tip";
import { BOOK_LEAD_TITLE, FOCUS_RING, PHONE_HIT_AREA, TIP_TEXT } from "@/lib/constants";
import { asOfSuffix, formatUsd } from "@/lib/format";
import { HEADLINE_LINES, LineIcon, lineName } from "../review/line-meta";
import { lineStatus, offWords, RangeBar, StatusNote } from "../review/range-bar";
import { checksLine } from "../review/review-verdict";

/** The deck's money against the player's limit, in TCGplayer's estimates, as the build and Review keep it. */
export interface ProofBudget {
  totalUsd: number;
  spendUsd: number;
  asOf: string | null;
}

/** The four counts; the third's name is the longest, and keeps to one line in the book. */
const COUNTS = "grid grid-cols-4 divide-x divide-seam lg:grid-cols-[1fr_1fr_1.6fr_1.1fr]";

const DISCLOSE = `flex min-h-11 lg:min-h-8 cursor-pointer items-center gap-1 rounded-md text-sm font-semibold text-primary ${FOCUS_RING}`;

/** The verdict's mark: the site's status icon, outlined in the status's colour, by the verdict Review would give. */
function Mark({ verdict }: { verdict: ReviewVerdict }) {
  const size = "size-9 shrink-0 lg:size-8";
  if (verdict.kind === "over-bracket") return <CircleAlert aria-hidden className={cn(size, "text-destructive")} />;
  if (verdict.kind === "balanced" || (verdict.kind === "unassessed" && verdict.areas === 0))
    return <CircleCheck aria-hidden className={cn(size, "text-success")} />;
  return <TriangleAlert aria-hidden className={cn(size, "text-warning")} />;
}

/** "Targets from 204 Krenko decks at bracket 3": the decks behind the targets, the whole sample in its tip. */
function TargetsLine({ label }: { label: string }) {
  const { short, note, counted } = describePopulation(label);
  const full = counted && `Targets calculated from ${counted.full}`;
  return (
    <p className="text-sm text-muted-foreground">
      Targets from{" "}
      {counted && full ? (
        <Tip content={full} aria-label={full} className={cn(TIP_TEXT, PHONE_HIT_AREA, "rounded-sm")}>
          {counted.decks} {counted.before}
          {counted.after}
        </Tip>
      ) : (
        short
      )}
      {note && ` · ${note}`}
    </p>
  );
}

/** One of the four counts. Off its range it takes the status's colour, with the arrow and the words for how far. */
function Count({ line }: { line: StatLine }) {
  const status = lineStatus(line);
  const off = status === "below" || status === "above";
  const Arrow = status === "above" ? ArrowUp : ArrowDown;
  return (
    <li className="flex flex-col items-center gap-0.5 px-1 text-center">
      <span
        className={cn("flex items-center gap-0.5 font-mono text-2xl", off && (status === "above" ? "text-warning" : "text-destructive"))}
      >
        {off && <Arrow aria-hidden className="size-4 shrink-0" />}
        {line.value}
      </span>
      <span className="text-xs leading-tight text-muted-foreground">{lineName(line)}</span>
      {off && <span className="sr-only">{offWords(line.value, line.target, status === "above")}</span>}
    </li>
  );
}

/** One line's target range, as Review draws it. */
function Range({ line }: { line: StatLine }) {
  const status = lineStatus(line);
  return (
    <li className="flex flex-col gap-0.5 py-2">
      <div className="flex items-center gap-2">
        <LineIcon line={line} />
        <span className="min-w-0 flex-1 font-semibold">{lineName(line)}</span>
        <StatusNote line={line} />
        <span className="font-mono text-2xl">{line.value}</span>
      </div>
      <div className="pl-7">
        <RangeBar value={line.value} target={line.target} status={status} minimum={line.group === "colours"} />
      </div>
    </li>
  );
}

/** Where the deck stands against the bracket asked, in Review's terms: estimated, never "plays like". */
function BracketRow({ bracket }: { bracket: DeckStatsReport["bracket"] }) {
  const Icon = bracket.state === "ok" ? Check : bracket.state === "over" ? CircleAlert : TriangleAlert;
  const words = bracket.state === "ok" ? "Fits" : bracket.state === "over" ? "Over" : "Under";
  return (
    <li className="flex flex-wrap items-center justify-between gap-x-3 py-2">
      <span className="font-semibold">Bracket</span>
      <span
        className={cn(
          "flex items-center gap-1 text-sm",
          bracket.state === "ok" ? "text-success" : bracket.state === "over" ? "text-destructive" : "text-warning",
        )}
      >
        <Icon aria-hidden className="size-4 shrink-0" />
        {words} bracket {bracket.chosen}, estimated
      </span>
    </li>
  );
}

function BudgetRow({ budget }: { budget: ProofBudget }) {
  const over = budget.totalUsd > budget.spendUsd;
  return (
    <li className="flex flex-wrap items-center justify-between gap-x-3 py-2">
      <span className="font-semibold">Budget</span>
      <span className="flex flex-wrap items-center justify-end gap-x-1 text-right text-sm">
        {over && <TriangleAlert aria-hidden className="size-4 shrink-0 text-warning" />}
        <span>
          <span className="font-mono">{formatUsd(budget.totalUsd)}</span> of <span className="font-mono">{formatUsd(budget.spendUsd)}</span>
          , TCGplayer estimate{asOfSuffix(budget.asOf)}
          {over && ", over budget"}
        </span>
      </span>
    </li>
  );
}

/**
 * Why the deck is good, above the price (the built page without a collection): the checks Review and Deck stats run on
 * this deck, from the same report, with the four counts every deck needs and each target range on asking. A failing deck
 * is said by the same line with its status icon; Tune deck, below, is the way on.
 */
export function BuiltProof({
  report,
  missingCards,
  budget,
  onAll,
  disabled,
}: {
  report: DeckStatsReport;
  /** Slots the build left open. */
  missingCards: number;
  /** Null without a spending limit. */
  budget: ProofBudget | null;
  /** Opens Review, which lists every check. */
  onAll: () => void;
  disabled: boolean;
}) {
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const verdict = reviewVerdict(report, 0, missingCards);
  const headline = HEADLINE_LINES.flatMap((key) => report.stats.find((line) => line.key === key) ?? []);
  // The other lines that are off are shown with them, so a failed check is never only a number.
  const others = report.stats.filter((line) => line.state === "off" && !HEADLINE_LINES.includes(line.key));
  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-start gap-3">
        <Mark verdict={verdict} />
        <div className="flex min-w-0 flex-col gap-1">
          <h2 className={BOOK_LEAD_TITLE}>{checksLine(verdict)}</h2>
          <TargetsLine label={report.label} />
        </div>
      </div>
      {open ? (
        <ul id={panelId} aria-label="Checks" className="flex flex-col divide-y divide-seam border-t border-seam">
          {[...headline, ...others].map((line) => (
            <Range key={line.key} line={line} />
          ))}
          {report.curve.state === "off" && (
            <li className="flex flex-wrap items-center justify-between gap-x-3 py-2">
              <span className="font-semibold">Mana curve</span>
              <span className="text-sm text-warning">{shownCardsOff(report.curve)} cards out of place</span>
            </li>
          )}
          <BracketRow bracket={report.bracket} />
          {budget && <BudgetRow budget={budget} />}
        </ul>
      ) : (
        <ul aria-label="Counts" className={COUNTS}>
          {headline.map((line) => (
            <Count key={line.key} line={line} />
          ))}
        </ul>
      )}
      <div className="flex items-center justify-between gap-3">
        {open ? (
          <>
            <button type="button" className={DISCLOSE} onClick={onAll} disabled={disabled}>
              All {verdict.counted} checks
              <ChevronRight aria-hidden className="size-4" />
            </button>
            <button type="button" className={DISCLOSE} aria-expanded onClick={() => setOpen(false)}>
              Hide
              <ChevronUp aria-hidden className="size-4" />
            </button>
          </>
        ) : (
          <button type="button" className={DISCLOSE} aria-expanded={false} onClick={() => setOpen(true)}>
            See the checks
            <ChevronDown aria-hidden className="size-4" />
          </button>
        )}
      </div>
    </div>
  );
}

/**
 * The block's room while the deck is analyzed: the same lines at the same sizes, the target line's words in place but
 * unseen so it wraps as it will, so nothing below moves when the checks arrive.
 */
export function BuiltProofLoading({ commanderName, bracket }: { commanderName: string; bracket: number }) {
  return (
    <div role="status" aria-label="Checking the deck" className="flex flex-col gap-3">
      <div aria-hidden className="flex items-start gap-3">
        <Skeleton className="size-9 shrink-0 lg:size-8 rounded-full" />
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <div className={BOOK_LEAD_TITLE}>
            <Skeleton className="inline-block h-4 w-48 max-w-full align-middle" />
          </div>
          <div className="relative text-sm">
            <span className="invisible">
              Targets from 000 {commanderName} decks at bracket {bracket}
            </span>
            <Skeleton className="absolute inset-y-0.5 left-0 w-4/5" />
          </div>
        </div>
      </div>
      <ul aria-hidden className={COUNTS}>
        {HEADLINE_LINES.map((key) => (
          <li key={key} className="flex flex-col items-center gap-0.5 px-1">
            <div className="text-2xl">
              <Skeleton className="inline-block h-5 w-7 align-middle" />
            </div>
            <div className="text-xs leading-tight">
              <Skeleton className="inline-block h-3 w-12 align-middle" />
            </div>
          </li>
        ))}
      </ul>
      <div aria-hidden className="flex min-h-11 items-center lg:min-h-8">
        <Skeleton className="h-4 w-28" />
      </div>
    </div>
  );
}
