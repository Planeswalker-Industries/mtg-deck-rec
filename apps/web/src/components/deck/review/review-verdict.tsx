import type { ComponentProps, Ref } from "react";
import { describePopulation, type DeckStatsReport, type ReviewVerdict, type VerdictKind } from "@mtg/core/journey";
import { Check, CircleAlert, CircleDashed, TriangleAlert, type LucideIcon } from "lucide-react";
import { cn } from "cn";
import { Medallion } from "@/components/ui/medallion";
import { Tip } from "@/components/ui/tip";
import { PHONE_HIT_AREA, TIP_TEXT, VERDICT_TITLE } from "@/lib/constants";
import { TopDeckCredit } from "../topdeck-credit";

/** A disc already rings its mark, so a violation is a plain "!" inside it. */
const VERDICT_LOOK: Record<VerdictKind, { icon: LucideIcon; tone: ComponentProps<typeof Medallion>["tone"] }> = {
  illegal: { icon: CircleAlert, tone: "text-destructive" },
  "over-bracket": { icon: CircleAlert, tone: "text-destructive" },
  areas: { icon: TriangleAlert, tone: "text-warning" },
  unassessed: { icon: CircleDashed, tone: "none" },
  balanced: { icon: Check, tone: "text-success" },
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
    <div data-tour="review.verdict" className="flex items-start gap-3 lg:gap-4">
      <Medallion icon={Icon} tone={tone} size="lg" />
      <div className="flex min-w-0 flex-col gap-1">
        <h2 ref={headingRef} tabIndex={-1} className={cn(VERDICT_TITLE, "scroll-mt-24 outline-none")}>
          {verdictHeadline(verdict)}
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
    </div>
  );
}
