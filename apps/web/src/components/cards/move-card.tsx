import type { ReactNode } from "react";
import { ArrowLeftRight, ChevronLeft, ChevronRight } from "lucide-react";
import type { CardSummary } from "@mtg/core/contract";
import { cn } from "cn";
import { Button } from "@/components/ui/button";
import { CARD_CORNERS } from "@/lib/constants";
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
 * The card's width, and its image's `sizes`: the usual one, and the compared pair's (Swap, a correction). The pair's
 * gets smaller on a short phone, so both answers stay on screen under its sentences, and from `sm` follows the window's
 * height (`--pair-card`, set by `PAIR_VARS`).
 */
const MOVE_CARD = "max-w-28 sm:max-w-52";
const CARD_SIZES = "(max-width: 640px) 40vw, 208px";
export const MOVE_CARD_LARGE = "max-w-28 short-phone:max-w-24 crowded-correction:max-w-20 sm:max-w-(--pair-card)";
export const LARGE_CARD_SIZES = "(max-width: 640px) 40vw, 320px";
/**
 * The compared pair's card width from `sm`: the window's height less what the screen holds besides the card, times a
 * card's width to its height (488 / 680), so the sentences, "Why this suggestion?" and the buttons after them fit where
 * the window allows. What else is on screen is 41rem below `lg`, and `--pair-chrome` from `lg` (more on a correction,
 * whose heading is taller). 10rem is the least a card still reads at (a tap or hover enlarges it); the most is 14rem
 * below `lg` and 20rem from it, before the pair outgrows its sheet.
 */
export const PAIR_VARS = cn(
  "sm:[--pair-card:clamp(10rem,calc((100dvh-41rem)*0.7176),14rem)]",
  "lg:[--pair-card:clamp(10rem,calc((100dvh-var(--pair-chrome,34.5rem))*0.7176),20rem)]",
);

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
  meta,
  variant = "normal",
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
  /** `large`: the card's cost and price, on one line with its name where they fit. */
  meta?: ReactNode;
  /** The image to load: `large` where the card is shown bigger than 244 px (`usePairVariant`). */
  variant?: "normal" | "large";
}) {
  const word = label ?? (side === "out" ? "Out" : "In");
  const face = {
    card,
    variant,
    alt: `${word}: ${card.name}`,
    sizes: large ? LARGE_CARD_SIZES : CARD_SIZES,
    eager: true,
    className: side === "out" && label === undefined ? "opacity-80 saturate-50" : undefined,
  } as const;
  const names = side === "out" ? BROWSE_OUT : BROWSE_IN;
  return (
    <div className={cn("flex min-w-0 flex-col items-center gap-1.5", large && "short-phone:gap-0.5 long-correction:gap-0.5 lg:gap-1")}>
      {/* As tall as the ‹ › on both sides, so the two cards stay level; the word sits in the middle column, centred
          over its card whether or not ‹ › flank it. */}
      <div
        role={browse ? "group" : undefined}
        aria-label={browse ? names.group : undefined}
        // A label of its own is longer than "Out": on a phone the ‹ › sit closer to it.
        className={cn(
          "grid min-h-11 w-full grid-cols-[1fr_auto_1fr] items-center",
          label === undefined ? "gap-2" : "gap-1 sm:gap-2",
          // The pair's label sits on a strip as wide as its card, ‹ › at the strip's ends.
          // From lg the strip is 36 px, to leave the card the height; ‹ › still take their 44 px tap. The label takes what
          // the ‹ › leave and wraps there, so at large text sizes it never pushes the strip past its column.
          large &&
            "well grid-cols-[auto_minmax(0,1fr)_auto] rounded-lg px-1 short-phone:min-h-9 long-correction:min-h-9 sm:max-w-(--pair-card) lg:min-h-9",
        )}
      >
        {browse && (
          <Button
            type="button"
            size="icon-sm"
            aria-label={names.previous}
            // aria-disabled rather than disabled, so the button keeps focus as it reaches the first option.
            aria-disabled={!browse.canPrevious}
            onClick={browse.onPrevious}
            className={cn(large ? "justify-self-start" : "justify-self-end", BROWSE_BUTTON)}
          >
            <ChevronLeft aria-hidden className="size-4" />
          </Button>
        )}
        <span
          className={cn(
            "col-start-2 text-sm font-semibold",
            large && "min-w-0 wrap-anywhere sm:text-base",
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
            className={cn(large ? "justify-self-end" : "justify-self-start", BROWSE_BUTTON)}
          >
            <ChevronRight aria-hidden className="size-4" />
          </Button>
        )}
      </div>
      {nav !== undefined && <div className="-my-1.5 flex min-h-11 items-center justify-center">{nav}</div>}
      {/* The width is capped so both cards, the chips and the buttons fit a phone above the Deck stats footer. */}
      <div
        data-tour={tourTarget}
        {...swipe}
        className={cn("relative w-full", large ? cn(MOVE_CARD_LARGE, CARD_CORNERS, "shadow-card-rest") : MOVE_CARD, swipe?.className)}
      >
        <ZoomableCard card={card}>
          {/* The journey's cards turn over on every browse, a cached face included (owner, 2026-12-10). */}
          {deal ? <DealtCard {...face} alwaysTurn /> : <CardImage {...face} />}
        </ZoomableCard>
        {owned && <OwnedCorner />}
      </div>
      {large ? (
        // Phones keep the name over its cost and price on both cards, so the two stay level.
        <div className="flex w-full flex-col items-center gap-0.5 sm:flex-row sm:flex-wrap sm:justify-center sm:gap-x-2.5">
          <p className="text-center text-sm leading-tight font-semibold text-balance lg:text-base">{displayName(card)}</p>
          {meta}
        </div>
      ) : (
        <p className="w-full text-center text-sm leading-tight font-semibold text-balance">{displayName(card)}</p>
      )}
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
 * The compared pair's row: from `lg` one centred composition, each column a little wider than its card, and never under
 * 16rem (for the name's line), with the swap mark between, rather than two cards at the far ends of the sheet. In a
 * container under 16rem, which a phone's sheet is only at large text, one card goes above the other: side by side,
 * words would break letter by letter.
 */
export const MOVE_PAIR_GRID_LARGE = cn(
  MOVE_PAIR_GRID,
  "@max-[16rem]:grid-cols-1",
  "lg:grid-cols-[minmax(0,max(calc(var(--pair-card)+2rem),16rem))_auto_minmax(0,max(calc(var(--pair-card)+2rem),16rem))] lg:justify-center lg:gap-4",
);

/**
 * The swap mark between the two cards (the Swap button's icon): brass, as decoration on paper, since it does nothing
 * when pressed. Centred on the row's height, which puts it about level with the middle of the cards.
 */
export function SwapMark({ large = false }: { large?: boolean }) {
  return (
    <ArrowLeftRight
      aria-hidden
      // Turned where the pair's cards are one above the other.
      className={cn("size-5 self-center text-brass", large && "justify-self-center lg:size-10 @max-[16rem]:rotate-90")}
      strokeWidth={2.25}
    />
  );
}
