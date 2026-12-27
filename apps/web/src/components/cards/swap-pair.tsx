import type { CardSummary, CorpusEvidence } from "@mtg/core/contract";
import { popularityText } from "@mtg/core/journey";
import { cn } from "cn";
import { CardBack } from "@/components/deck/card-back";
import { Skeleton } from "@/components/ui/skeleton";
import { displayName } from "@/lib/cards";
import { CARD_CORNERS } from "@/lib/constants";
import { ZoomableCard } from "./card-zoom";
import { DealtCard } from "./dealt-card";
import { SwapMark } from "./move-card";

/** A pair's card at its widest: about two fifths of a phone, 13rem from `sm`. */
const PAIR_CARD_SIZES = "(max-width: 640px) 40vw, 208px";

/**
 * Each card over its own words, the swap mark between the two. Names share a row, and so do counts, whatever wraps. In a
 * tile as wide as a page (a `@container/swap` of 34rem) the pair opens out: the cards meet in the middle and each one's
 * words stand on its outer side.
 */
const GRID = cn(
  "grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] grid-rows-[auto_auto_auto] gap-x-2 gap-y-1",
  "@min-[34rem]/swap:grid-cols-[minmax(0,1fr)_9rem_auto_9rem_minmax(0,1fr)] @min-[34rem]/swap:grid-rows-[1fr_auto_auto_1fr] @min-[34rem]/swap:gap-x-4",
);
/** The mark's place, level with the middle of the cards. It turns over as its swap is picked. */
const MARK =
  "col-start-2 row-start-1 flex items-center @min-[34rem]/swap:col-start-3 @min-[34rem]/swap:row-span-4 transition-transform duration-200 ease-table motion-safe:group-has-checked/swap:rotate-180 sm:[&>svg]:size-6";

type Side = "out" | "in";
const CARD_PLACE: Record<Side, string> = {
  out: "col-start-1 @min-[34rem]/swap:col-start-2 @min-[34rem]/swap:row-span-4",
  in: "col-start-3 @min-[34rem]/swap:col-start-4 @min-[34rem]/swap:row-span-4",
};
const WORDS_PLACE: Record<Side, string> = {
  out: "col-start-1 @min-[34rem]/swap:items-end @min-[34rem]/swap:text-right",
  in: "col-start-3 @min-[34rem]/swap:col-start-5 @min-[34rem]/swap:items-start @min-[34rem]/swap:text-left",
};

export interface PairedCard {
  card: CardSummary;
  /** Null when its play rate is no longer at hand: no count is shown. */
  evidence: CorpusEvidence | null;
}

/** "170 of 232 decks", the count leading. Whose decks they are is said over the list where the page does not already (the new-card check). */
function DeckCount({ evidence }: { evidence: CorpusEvidence | null }) {
  if (!evidence) return null;
  // A pooled or thin count has no deck numbers to show.
  if (evidence.scope !== "commander" || evidence.pooled || evidence.limited || evidence.commanderDeckCount <= 0) {
    return popularityText(evidence, null);
  }
  return (
    <>
      <span className="font-mono text-lg text-foreground lg:text-base @min-[34rem]/swap:text-xl">
        {evidence.decksWith.toLocaleString("en-US")}
      </span>{" "}
      {/* Under its count where a wide tile's sides are still narrow. */}
      <span className="@min-[34rem]/swap:block @min-[34rem]/swap:whitespace-nowrap @min-[44rem]/swap:inline">
        of {evidence.commanderDeckCount.toLocaleString("en-US")} {evidence.commanderDeckCount === 1 ? "deck" : "decks"}
      </span>
    </>
  );
}

function PairSide({ side, card, evidence }: PairedCard & { side: Side }) {
  const out = side === "out";
  return (
    <>
      <span
        className={cn(
          CARD_PLACE[side],
          // Never wider than the image is meant for: in a tile half a page wide the cards keep their size.
          "row-start-1 mx-auto block w-full max-w-44 transition-[opacity,translate] duration-200 ease-table",
          out
            ? "group-has-checked/swap:opacity-75 motion-safe:group-has-checked/swap:translate-y-1"
            : "motion-safe:group-has-checked/swap:-translate-y-2",
        )}
      >
        <ZoomableCard card={card} trigger="icon" overArt>
          <span className={cn("block shadow-card-rest", CARD_CORNERS, !out && "group-has-checked/swap:shadow-lift")}>
            <DealtCard card={card} variant="normal" alt="" sizes={PAIR_CARD_SIZES} />
          </span>
        </ZoomableCard>
      </span>
      <span className={cn("row-start-2 mt-1 flex min-w-0 flex-col items-center gap-0.5 text-center", WORDS_PLACE[side])}>
        <span className={cn("text-xs font-semibold", out ? "text-cut" : "text-add")}>{out ? "Out" : "In"}</span>
        {/* Room for two lines whatever the name where narrow pairs lie side by side, so the counts line up between them. */}
        <span className="max-w-full text-base leading-tight font-semibold text-balance wrap-break-word sm:min-h-10 lg:text-sm lg:leading-tight @min-[24rem]/swap:min-h-0 @min-[34rem]/swap:text-lg @min-[34rem]/swap:leading-tight">
          {displayName(card)}
        </span>
      </span>
      <span className={cn("row-start-3 text-center text-sm text-muted-foreground lg:text-xs @min-[34rem]/swap:text-sm", WORDS_PLACE[side])}>
        <DeckCount evidence={evidence} />
      </span>
    </>
  );
}

/**
 * One swap among several, to be weighed at a glance: the deck's card and the one that could take its place, large enough
 * to know by their art, with how many of the commander's decks play each. Inside a `group/swap` that holds a checked
 * box, the swap is played out: the card out dims and settles, the card in lifts, the mark between them turns. A
 * magnifier on each card enlarges it, so the pair itself can be a control's label. For the one pair a step is about, use
 * `PairView`.
 */
export function SwapPair({ outgoing, incoming, className }: { outgoing: PairedCard; incoming: PairedCard; className?: string }) {
  return (
    <span className={cn(GRID, className)}>
      <PairSide side="out" {...outgoing} />
      <span className={MARK}>
        <SwapMark />
      </span>
      <PairSide side="in" {...incoming} />
    </span>
  );
}

/** A pair still being looked for: its two cards face down, and room for the words under them. */
export function SwapPairLoading() {
  return (
    <span className={GRID}>
      {(["out", "in"] as const).map((side) => (
        <span
          key={side}
          className={cn(
            side === "out" ? "col-start-1" : "col-start-3",
            "row-span-3 row-start-1 grid grid-rows-subgrid justify-items-center gap-y-1",
          )}
        >
          <CardBack sizes={PAIR_CARD_SIZES} eager />
          <Skeleton className="mt-6 mb-5 h-5 w-4/5" />
          <Skeleton className="my-1.5 h-4 w-3/5" />
        </span>
      ))}
      <span className={MARK}>
        <SwapMark />
      </span>
    </span>
  );
}
