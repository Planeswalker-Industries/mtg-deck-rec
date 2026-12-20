import { cn } from "cn";
import { Tip } from "@/components/ui/tip";
import { formatPercent } from "@/lib/format";
import { TIP_TEXT } from "@/lib/constants";

/** The site's word for a card's play rate with a commander (owner, 2026-12-19): short enough for a tile's caption. */
const RUN_RATE_LABEL = "RunRate";

/**
 * What RunRate means. Worded so it reads right both ways round: under a card on a commander's page, and under a
 * commander on a card's page. The deck count behind it is `eligible_decks`: the commander's decks updated since the
 * card's first printing.
 */
const RUN_RATE_TIP =
  "RunRate: the share of this commander's decks that run this card. A deck counts only if it was updated after the card was first printed, so a new card isn't marked down for decks built before it existed. Deck data comes from public decklists, credited at the foot of the page.";

/**
 * "90% RunRate" under a card or a commander in a pocket grid: the share in DM Mono, then the term, which opens what it
 * means (`Tip`: tap, click, Enter or a resting mouse). The tip's trigger keeps its tap, so a tile around it neither
 * enlarges the card nor follows its link.
 */
export function RunRate({ rate }: { rate: number }) {
  return (
    <span className="text-muted-foreground">
      <span className="font-mono">{formatPercent(rate)}</span>{" "}
      {/*
        No phone hit area: it would cover the card name's link just above, the tile's one-tap way to its page. Positioned,
        so the word sits over the name link's own hit area where the two meet.
      */}
      <Tip content={RUN_RATE_TIP} className={cn(TIP_TEXT, "relative rounded-sm")}>
        {RUN_RATE_LABEL}
      </Tip>
    </span>
  );
}
