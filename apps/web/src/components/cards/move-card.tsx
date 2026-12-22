import type { ReactNode } from "react";
import { ArrowLeftRight, ChevronLeft, ChevronRight } from "lucide-react";
import type { CardSummary } from "@mtg/core/contract";
import { cn } from "cn";
import { Button } from "@/components/ui/button";
import { displayName } from "@/lib/cards";
import { CardImage } from "./card-image";
import { ZoomableCard } from "./card-zoom";
import { DealtCard } from "./dealt-card";
import { OwnedCorner } from "./owned-corner";
import type { BrowseSwipeBind } from "./use-browse-swipe";

/**
 * The ‹ › look 28 px but take a 44 px tap: an invisible ring of 8 px around each (the row is 44 px tall, and the word
 * beside them takes no taps).
 */
const BROWSE_BUTTON = "relative after:absolute after:-inset-2 aria-disabled:cursor-default aria-disabled:opacity-50";

/** The ‹ › on the card going in: its options, as a swipe on the card goes through them. */
/** The ‹ › names on each side: the options for the card going in, the deck's cards on the one going out. */
const BROWSE_IN = { group: "Replacement options", previous: "Previous option", next: "Next option" };
const BROWSE_OUT = { group: "Cards to take out", previous: "Previous card to take out", next: "Next card to take out" };

/**
 * The card's width, and its image's `sizes`: the usual one, and the compared pair's (Swap, a correction). From `lg` the
 * pair's narrows with a shorter window, so three comparison sentences and "Why this suggestion?" still sit above the
 * buttons on a 900 px tall one: 38rem is about what the screen holds beside the card, 0.72 a card's width to its height.
 */
const MOVE_CARD = "max-w-28 sm:max-w-52";
const CARD_SIZES = "(max-width: 640px) 40vw, 208px";
export const MOVE_CARD_LARGE = "max-w-28 sm:max-w-56 lg:max-w-[clamp(12rem,calc((100dvh-38rem)*0.72),14rem)]";
export const LARGE_CARD_SIZES = "(max-width: 640px) 40vw, 224px";

export interface MoveBrowse {
  canPrevious: boolean;
  canNext: boolean;
  onPrevious: () => void;
  onNext: () => void;
}

/**
 * One side of a swap: a word over the card, the card, its name, and a note under it. Without a `label` (the card rater)
 * the word is OUT or IN in its job's colour (the word alone, owner 2026-11-24) and the card going out reads quieter than
 * the one coming in. How many options there are isn't shown (owner, 2026-11-24): it doesn't help the choice.
 *
 * Swap and a correction are comparisons (`PairView`), so they pass their own `label` ("In your deck", "Suggested"): the
 * words are in plain ink, since neither card is a good or bad result, and both cards are shown at full colour to be read
 * against each other. `large` gives the card more room from `sm` up, for reading its text.
 *
 * `browse` puts ‹ › either side of the word, to go through the options (on the card going in) or the cards to take
 * out (on the card going out). `nav` adds a row between the word and the card
 * (the rater's counts); pass it on both sides, `null` where there is nothing to show, so the two cards stay level.
 *
 * `swipe` makes the card swipeable to browse (Swap and a correction: the cards to take out on the card going out, the options
 * on the one going in); `tourTarget` names it for the tours. `deal` lays the card face down until its image has loaded
 * (`DealtCard`): the journey's cards; the rater's stay as they are.
 */
export function MoveCard({
  card,
  side,
  owned,
  browse,
  nav,
  note,
  swipe,
  tourTarget,
  deal = true,
  label,
  large = false,
}: {
  card: CardSummary;
  side: "out" | "in";
  owned?: boolean;
  browse?: MoveBrowse;
  nav?: ReactNode;
  note?: ReactNode;
  swipe?: BrowseSwipeBind;
  tourTarget?: string;
  deal?: boolean;
  label?: string;
  large?: boolean;
}) {
  const word = label ?? (side === "out" ? "Out" : "In");
  const face = {
    card,
    variant: "normal",
    alt: `${word}: ${card.name}`,
    sizes: large ? LARGE_CARD_SIZES : CARD_SIZES,
    eager: true,
    className: side === "out" && label === undefined ? "opacity-80 saturate-50" : undefined,
  } as const;
  const names = side === "out" ? BROWSE_OUT : BROWSE_IN;
  return (
    <div className="flex min-w-0 flex-col items-center gap-1.5">
      {/* As tall as the ‹ › on both sides, so the two cards stay level; the word sits in the middle column, centred
          over its card whether or not ‹ › flank it. */}
      <div
        role={browse ? "group" : undefined}
        aria-label={browse ? names.group : undefined}
        // A label of its own is longer than "Out": on a phone the ‹ › sit closer to it.
        className={cn("grid min-h-11 w-full grid-cols-[1fr_auto_1fr] items-center", label === undefined ? "gap-2" : "gap-1 sm:gap-2")}
      >
        {browse && (
          <Button
            type="button"
            size="icon-sm"
            aria-label={names.previous}
            // aria-disabled rather than disabled, so the button keeps focus as it reaches the first option.
            aria-disabled={!browse.canPrevious}
            onClick={browse.onPrevious}
            className={cn("justify-self-end", BROWSE_BUTTON)}
          >
            <ChevronLeft aria-hidden className="size-4" />
          </Button>
        )}
        <span
          className={cn(
            "col-start-2 text-sm font-semibold",
            // A label of its own wraps rather than push its column wider on the narrowest phones.
            label === undefined ? cn("tracking-wide uppercase", side === "out" ? "text-cut" : "text-add") : "text-center leading-tight",
          )}
        >
          {word}
        </span>
        {browse && (
          // Solid primary, so the other options are seen (owner, 2026-11-24: testers missed them until swap 9 of 10).
          <Button
            type="button"
            size="icon-sm"
            aria-label={names.next}
            aria-disabled={!browse.canNext}
            onClick={browse.onNext}
            className={cn("justify-self-start", BROWSE_BUTTON)}
          >
            <ChevronRight aria-hidden className="size-4" />
          </Button>
        )}
      </div>
      {nav !== undefined && <div className="-my-1.5 flex min-h-11 items-center justify-center">{nav}</div>}
      {/* The width is capped so both cards, the chips and the buttons fit a phone above the Deck stats footer. */}
      <div data-tour={tourTarget} {...swipe} className={cn("relative w-full", large ? MOVE_CARD_LARGE : MOVE_CARD, swipe?.className)}>
        <ZoomableCard card={card}>
          {/* The journey's cards turn over on every browse, a cached face included (owner, 2026-12-10). */}
          {deal ? <DealtCard {...face} alwaysTurn /> : <CardImage {...face} />}
        </ZoomableCard>
        {owned && <OwnedCorner />}
      </div>
      <p className="w-full text-center text-sm leading-tight font-semibold text-balance">{displayName(card)}</p>
      {note && <div className="flex flex-col items-center gap-0.5 text-center text-xs text-muted-foreground">{note}</div>}
    </div>
  );
}

/** Which card of a list this is, for the rater ("3 of 14"). The word is read out, not shown (owner, 2026-11-18). */
export function BrowseCount({ word, index, count }: { word: string; index: number; count: number }) {
  return (
    <span className="font-mono text-xs text-muted-foreground">
      <span className="sr-only">{word} </span>
      {index + 1} of {count}
    </span>
  );
}

/** The row that holds a swap: the card going out, the swap mark, the card coming in. */
export const MOVE_PAIR_GRID = "grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-start gap-2 sm:gap-3";

/**
 * The swap mark between the two cards (the Swap button's icon): brass, as decoration on paper, since it does nothing
 * when pressed. Centred on the row's height, which puts it about level with the middle of the cards.
 */
export function SwapMark() {
  return <ArrowLeftRight aria-hidden className="size-5 self-center text-brass" strokeWidth={2.25} />;
}
