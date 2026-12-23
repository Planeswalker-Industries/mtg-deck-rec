import type { ReactNode, Ref } from "react";
import { describePopulation, type DeckStatsReport, type ReviewVerdict, type VerdictKind } from "@mtg/core/journey";
import { CircleAlert, CircleDashed, TriangleAlert } from "lucide-react";
import { cn } from "cn";
import { Tip } from "@/components/ui/tip";
import { PHONE_HIT_AREA, TIP_TEXT, VERDICT_TITLE } from "@/lib/constants";
import { TopDeckCredit } from "../topdeck-credit";

/** The verdict's mark, as tall as the headline: an outline in the status's colour, as the icons of the rows below it. */
const MARK = "size-9 shrink-0 lg:size-11";
const VERDICT_MARK: Record<VerdictKind, ReactNode> = {
  illegal: <CircleAlert aria-hidden className={cn(MARK, "text-destructive")} />,
  "over-bracket": <CircleAlert aria-hidden className={cn(MARK, "text-destructive")} />,
  areas: <TriangleAlert aria-hidden className={cn(MARK, "text-warning")} />,
  unassessed: <CircleDashed aria-hidden className={cn(MARK, "text-muted-foreground")} />,
  balanced: (
    <span
      aria-hidden
      className={cn(
        MARK,
        "flex items-center justify-center rounded-full border-3 border-success font-sans text-sm leading-none font-bold tracking-normal text-success lg:text-base",
      )}
    >
      OK
    </span>
  ),
};

/** The headline's words, and what its mark says to a screen reader where the words don't. */
export function verdictHeadline({ kind, areas }: ReviewVerdict): { words: string; spoken?: string } {
  switch (kind) {
    case "illegal":
      return { words: "Deck legality issue" };
    case "over-bracket":
      return { words: "Above your selected bracket" };
    case "areas":
      return { words: "Deck balance", spoken: areas === 1 ? "1 area to review" : `${areas} areas to review` };
    case "unassessed":
      return { words: "Not assessed" };
    case "balanced":
      return { words: "Deck balance", spoken: "OK" };
  }
}

/**
 * "17 of 17 checks passed · 1 ignored". An ignored check is named apart, never counted as passed, and a deck that isn't
 * assessed gets no passed count at all.
 */
export function checksLine({ kind, passed, counted, ignored }: ReviewVerdict): string {
  const parts = [
    kind !== "unassessed" && counted > 0 ? `${passed} of ${counted} checks passed` : null,
    ignored > 0 ? `${ignored} ignored` : null,
  ];
  return parts.filter((p) => p !== null).join(" · ");
}

/** The app's own words for the decks the targets come from; the deck count opens the whole sample. */
function ReferenceLine({ label }: { label: string }) {
  const { short, note, counted } = describePopulation(label);
  const full = counted && `Targets calculated from ${counted.full}`;
  return (
    <p className="text-sm text-muted-foreground">
      Targets from{" "}
      {counted && full ? (
        <>
          {counted.before} (
          <Tip content={full} aria-label={full} className={cn(TIP_TEXT, PHONE_HIT_AREA, "rounded-sm text-foreground")}>
            {counted.decks}
          </Tip>
          ){counted.after}
        </>
      ) : (
        short
      )}
      {note && ` · ${note}`}
    </p>
  );
}

/** Review's headline, the checks behind it and whose decks they are measured against. */
export function ReviewVerdictHeader({
  verdict,
  report,
  headingRef,
}: {
  verdict: ReviewVerdict;
  report: DeckStatsReport | null;
  /** For moving focus back to the overview after a correction. */
  headingRef?: Ref<HTMLHeadingElement> | undefined;
}) {
  const { words, spoken } = verdictHeadline(verdict);
  const checks = checksLine(verdict);
  return (
    <div data-tour="review.verdict" className="flex min-w-0 flex-col gap-1">
      <h2 ref={headingRef} tabIndex={-1} className={cn(VERDICT_TITLE, "flex items-center gap-2.5 scroll-mt-24 outline-none")}>
        <span>
          {words}
          {spoken && <span className="sr-only"> {spoken}</span>}
        </span>
        {VERDICT_MARK[verdict.kind]}
      </h2>
      {/* One line from lg where both fit, to keep the fundamentals high on the screen. */}
      <div className="flex flex-col gap-1 lg:flex-row lg:flex-wrap lg:items-baseline lg:gap-x-4">
        {checks && <p className="text-sm lg:text-base">{checks}</p>}
        {report ? (
          <ReferenceLine label={report.label} />
        ) : (
          <p className="text-sm text-muted-foreground">There are no targets for this deck yet.</p>
        )}
      </div>
      {/* The tournament group's targets come from TopDeck.gg's decks (T143): credited beside them. */}
      {report?.tournamentTargets && <TopDeckCredit />}
    </div>
  );
}
