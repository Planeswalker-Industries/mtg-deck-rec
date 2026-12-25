"use client";

import type { ReactNode } from "react";
import type { Route } from "next";
import { cn } from "cn";
import type { CardSummary } from "@mtg/core/contract";
import { ZoomableCard } from "@/components/cards/card-zoom";
import { RulesText } from "@/components/cards/rules-text";
import { DealtCard } from "@/components/cards/dealt-card";
import { CardBack } from "@/components/deck/card-back";
import { ColorIdentity } from "@/components/deck/color-identity";
import { commandersIdentity, displayName } from "@/lib/cards";
import { CARD_CORNERS, FOCUS_RING, LABEL_TITLE, SECTION_TITLE } from "@/lib/constants";
import type { Seat } from "@/lib/game-night";

/** Each seat's card turns this long after the one before it: slow enough to read as four cards dealt round a table. */
const SEAT_STAGGER_MS = 180;
/** Four across a desktop's page, two across a phone. */
const SEAT_SIZES = "(min-width: 1024px) 240px, 45vw";
/** Seats in reading order: two by two on a phone, so the whole table is on screen, and a centered row from `lg`. */
const SEAT_GRID = "grid grid-cols-2 gap-3 lg:flex lg:justify-center lg:gap-6";
const SEAT_WIDTH = "mx-auto w-full max-w-60";

/** A seat's commander; a pair lies as two cards, the second showing behind the first. */
function SeatCards({ commanders, delayMs }: { commanders: readonly CardSummary[]; delayMs: number }) {
  const [first, second] = commanders;
  if (!first) return <CardBack sizes={SEAT_SIZES} eager />;
  const dealt = (card: CardSummary) => (
    <DealtCard card={card} sizes={SEAT_SIZES} alt={displayName(card)} alwaysTurn turnAfterMs={delayMs} eager />
  );
  if (!second) return dealt(first);
  return (
    <span className="relative block">
      <span className="ml-auto block w-[86%]">{dealt(second)}</span>
      <span className="absolute bottom-0 left-0 block w-[86%] -translate-x-[2%] translate-y-[6%]">{dealt(first)}</span>
    </span>
  );
}

/** The seats before a deal and while their decks are being built: the cards lie face down. */
export function SeatsWaiting({ seats }: { seats: number }) {
  return (
    <div className={SEAT_GRID} aria-hidden>
      {Array.from({ length: seats }, (_, i) => (
        <div key={i} className={SEAT_WIDTH}>
          <CardBack sizes={SEAT_SIZES} eager />
        </div>
      ))}
    </div>
  );
}

/** The table: a card for each deck, turned over in turn, one of them picked. */
export function SeatPicker({
  seats,
  picked,
  onPick,
  label,
}: {
  seats: readonly Seat[];
  picked: string | null;
  onPick: (key: string) => void;
  label: string;
}) {
  return (
    <ul aria-label={label} className={SEAT_GRID}>
      {seats.map((seat, i) => {
        const on = seat.key === picked;
        return (
          <li key={seat.key} className={SEAT_WIDTH}>
            <button
              type="button"
              aria-pressed={on}
              aria-label={seat.name}
              onClick={() => onPick(seat.key)}
              className={cn(FOCUS_RING, CARD_CORNERS, "block w-full")}
            >
              {/* Picked, the card wears the espresso edge every selected thing does. */}
              <span className={cn(CARD_CORNERS, "block w-full transition-shadow duration-180", on && "ring-4 ring-primary")}>
                <SeatCards commanders={seat.commanders} delayMs={i * SEAT_STAGGER_MS} />
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

/** The picked deck: its name, colors and bracket, and the cards that make it what it is. */
export function SeatDetails({ seat, children }: { seat: Seat; children?: ReactNode }) {
  return (
    <section aria-labelledby="seat-heading" className="grid gap-4 border-t border-seam pt-4 lg:grid-cols-2 lg:gap-8">
      <div className="flex flex-col items-start gap-3">
        <h2 id="seat-heading" className={SECTION_TITLE}>
          {seat.name}
        </h2>
        <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
          <ColorIdentity identity={commandersIdentity(seat.commanders)} />
          {seat.bracket !== null && <span>{seat.bracket}</span>}
        </p>
        {seat.rules?.map(({ name, text }) => (
          <p key={name} className="max-w-prose whitespace-pre-line">
            {seat.commanders.length > 1 && <span className="font-semibold">{name}: </span>}
            <RulesText text={text} />
          </p>
        ))}
        {children}
      </div>
      {seat.keyCards.length > 0 && (
        <div className="flex flex-col gap-2">
          <h3 className={LABEL_TITLE}>Key cards</h3>
          <ul className="grid max-w-md grid-cols-5 gap-1.5">
            {seat.keyCards.map((card) => (
              <li key={card.id}>
                <ZoomableCard card={card} href={`/card/${card.slug}` as Route} className="rounded-md">
                  <DealtCard card={card} sizes="(min-width: 768px) 90px, 72px" alt={displayName(card)} />
                </ZoomableCard>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
