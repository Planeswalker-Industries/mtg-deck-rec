import type { Ref } from "react";
import { describePopulation, type DeckStatsReport, type ReviewVerdict, type VerdictKind } from "@mtg/core/journey";
import { Check, CircleAlert, CircleDashed, TriangleAlert, type LucideIcon } from "lucide-react";
import { cn } from "cn";
import { Tip } from "@/components/ui/tip";
import { PHONE_HIT_AREA, SCORE_WORD, TIP_TEXT } from "@/lib/constants";
import { TopDeckCredit } from "../topdeck-credit";

const VERDICT_LOOK: Record<VerdictKind, { icon: LucideIcon; tone: string }> = {
  illegal: { icon: CircleAlert, tone: "border-destructive/40 bg-destructive/10 text-destructive" },
  "over-bracket": { icon: CircleAlert, tone: "border-destructive/40 bg-destructive/10 text-destructive" },
  areas: { icon: TriangleAlert, tone: "border-warning/40 bg-warning/10 text-warning" },
  unassessed: { icon: CircleDashed, tone: "border-seam text-muted-foreground" },
  balanced: { icon: Check, tone: "border-success/40 bg-success/10 text-success" },
};

export function verdictHeadline({ kind, areas }: ReviewVerdict): string {
  switch (kind) {
    case "illegal":
      return "Deck legality issue";
    case "over-bracket":
      return "Above your selected bracket";
    case "areas":
      return areas === 1 ? "1 area to review" : `${areas} areas to review`;
    case "unassessed":
      return "Not assessed";
    case "balanced":
      return "Your deck looks balanced";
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

/** The app's own words for the decks the targets come from: short in the line, whole behind a tip. */
function ReferenceLine({ label }: { label: string }) {
  const { short, note } = describePopulation(label);
  return (
    <p className="text-sm text-muted-foreground">
      Targets from{" "}
      <Tip content={label} aria-label={label} className={cn(TIP_TEXT, PHONE_HIT_AREA, "rounded-sm text-left text-foreground")}>
        {short}
      </Tip>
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
  const { icon: Icon, tone } = VERDICT_LOOK[verdict.kind];
  const checks = checksLine(verdict);
  return (
    <div data-tour="review.verdict" className="flex items-start gap-3">
      <span aria-hidden className={cn("flex size-11 shrink-0 items-center justify-center rounded-full border", tone)}>
        <Icon className="size-5" strokeWidth={2.5} />
      </span>
      <div className="flex min-w-0 flex-col gap-1">
        <h2 ref={headingRef} tabIndex={-1} className={cn(SCORE_WORD, "scroll-mt-24 outline-none")}>
          {verdictHeadline(verdict)}
        </h2>
        {/* One line from lg where both fit, to keep the fundamentals high on the screen. */}
        <div className="flex flex-col gap-1 lg:flex-row lg:flex-wrap lg:items-baseline lg:gap-x-4">
          {checks && <p className="text-sm">{checks}</p>}
          {report ? (
            <ReferenceLine label={report.label} />
          ) : (
            <p className="text-sm text-muted-foreground">There are no targets for this deck yet.</p>
          )}
        </div>
        {/* The tournament group's targets come from TopDeck.gg's decks (T143): credited beside them. */}
        {report?.tournamentTargets && <TopDeckCredit />}
      </div>
    </div>
  );
}
