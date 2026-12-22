"use client";

/**
 * How Swap and a correction show a pair: the deck's card beside the suggested one, what changes, and the two answers.
 * Each step brings its own cards, browsing and actions.
 */
import type { ReactNode } from "react";
import { ArrowLeftRight } from "lucide-react";
import type { CardSummary } from "@mtg/core/contract";
import { BuyPrice } from "@/components/cards/buy-price";
import { DecisionButtons } from "@/components/cards/card-panel";
import { ManaCost } from "@/components/cards/mana-cost";
import { MOVE_PAIR_GRID, MoveCard, SwapMark, type MoveBrowse } from "@/components/cards/move-card";
import type { BrowseSwipeBind } from "@/components/cards/use-browse-swipe";
import { displayName } from "@/lib/cards";

/** The words over the two cards. */
const IN_DECK_LABEL = "In your deck";
const SUGGESTED_LABEL = "Suggested";

export interface ComparedSide {
  card: CardSummary;
  /** ‹ › either side of the word; absent where there is nothing to browse to. */
  browse?: MoveBrowse;
  swipe: BrowseSwipeBind;
  tourTarget: string;
  /** Marks the card as owned. */
  owned?: boolean;
  /** Under the cost and price. */
  note?: ReactNode;
}

/** One of the pair: large, to be read, with its printed cost and its price under its name. */
export function ComparedCard({ side, card, note, ...shown }: ComparedSide & { side: "out" | "in" }) {
  return (
    <MoveCard
      {...shown}
      card={card}
      side={side}
      label={side === "out" ? IN_DECK_LABEL : SUGGESTED_LABEL}
      large
      note={
        <>
          <div className="flex flex-wrap items-center justify-center gap-x-2 text-sm text-foreground">
            <ManaCost cost={card.manaCost} />
            <BuyPrice price={card.price} cardId={card.id} />
          </div>
          {note}
        </>
      }
    />
  );
}

export function PairView({
  tour,
  tradeTour,
  outgoing,
  incoming,
  comparison,
  pass,
  onSwap,
}: {
  /** The step's tour id: the cards carry `<tour>.pair`, the two buttons `<tour>.decide`. */
  tour: "swap" | "fix";
  /** A tour target around all of it: the pair, what changes and the buttons. */
  tradeTour?: string;
  outgoing: ComparedSide;
  incoming: ComparedSide;
  /** What changes (`Comparison`). */
  comparison: ReactNode;
  /** The answer that leaves the deck as it is. */
  pass: { word: string; label: string; onClick: () => void };
  onSwap: () => void;
}) {
  return (
    <div data-tour={tradeTour} className="flex flex-col gap-3">
      <div aria-live="polite" data-tour={`${tour}.pair`} className={MOVE_PAIR_GRID}>
        <ComparedCard side="out" {...outgoing} />
        <SwapMark />
        <ComparedCard side="in" {...incoming} />
      </div>
      {comparison}
      {/* Stuck above the docked bar where the pair and its sentences run past the screen, so both answers stay in
          reach. */}
      <div className="paper-ground sticky bottom-[var(--deck-stats-dock,0px)] z-20 -my-2 py-2">
        <DecisionButtons
          tone="primary"
          tour={tour}
          pass={{ ...pass, icon: null }}
          accept={{
            word: "Swap cards",
            label: `Swap cards: ${displayName(incoming.card)} in, ${displayName(outgoing.card)} out`,
            icon: ArrowLeftRight,
            onClick: onSwap,
          }}
        />
      </div>
    </div>
  );
}
