"use client";

/**
 * How Swap and a correction show a pair: the deck's card beside the suggested one, what changes, and the two answers.
 * Each step brings its own cards, browsing and actions.
 */
import type { ReactNode } from "react";
import { ArrowLeftRight } from "lucide-react";
import { cn } from "cn";
import type { CardSummary } from "@mtg/core/contract";
import { BuyPrice } from "@/components/cards/buy-price";
import { DecisionButtons } from "@/components/cards/card-panel";
import { ManaCost } from "@/components/cards/mana-cost";
import { MOVE_PAIR_GRID_LARGE, MoveCard, PAIR_VARS, SwapMark, type MoveBrowse } from "@/components/cards/move-card";
import type { BrowseSwipeBind } from "@/components/cards/use-browse-swipe";
import { usePairVariant } from "@/components/cards/use-pair-variant";
import { bringClear } from "@/lib/bring-clear";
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
export function ComparedCard({ side, card, ...shown }: ComparedSide & { side: "out" | "in" }) {
  const variant = usePairVariant();
  return (
    <MoveCard
      {...shown}
      card={card}
      side={side}
      label={side === "out" ? IN_DECK_LABEL : SUGGESTED_LABEL}
      large
      variant={variant}
      meta={
        <span className="flex flex-wrap items-center justify-center gap-x-2 text-sm text-foreground">
          <ManaCost cost={card.manaCost} />
          <BuyPrice price={card.price} cardId={card.id} />
        </span>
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
    <div data-tour={tradeTour} className={cn("flex flex-col gap-3 short-phone:gap-1.5 long-correction:gap-1 lg:gap-1.5", PAIR_VARS)}>
      {/* On a phone the cards and their prices scroll clear of the two answers stuck below when a keyboard reaches them. */}
      <div
        aria-live="polite"
        data-tour={`${tour}.pair`}
        className={cn(MOVE_PAIR_GRID_LARGE, "max-sm:[&_:is(button,[role=button])]:scroll-mb-24")}
        onFocus={bringClear}
      >
        <ComparedCard side="out" {...outgoing} />
        <SwapMark large />
        <ComparedCard side="in" {...incoming} />
      </div>
      {comparison}
      {/*
        On a phone, stuck above the docked bar where the pair and its sentences run past the screen, so both answers stay
        in reach. From sm they follow the sentences and cover nothing: a window too short for it all scrolls, so no swap is
        pressed before what it changes has been on screen.
      */}
      <div className="max-sm:paper-ground max-sm:sticky max-sm:bottom-[var(--deck-stats-dock,0px)] max-sm:z-20 max-sm:-my-2 max-sm:py-2 short-phone:-my-1 short-phone:py-1 long-correction:-my-1 long-correction:py-1">
        {/* From lg the two answers are about as wide as the pair they answer for, under it. */}
        <div className="lg:mx-auto lg:w-full lg:max-w-[max(calc(var(--pair-card)*2+10rem),36rem)]">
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
    </div>
  );
}
