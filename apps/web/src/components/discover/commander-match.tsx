"use client";

import { useRef, useState, type Ref } from "react";
import Link from "next/link";
import type { Route } from "next";
import { useInView } from "motion/react";
import { ChevronDown } from "lucide-react";
import type { CommanderMatch, PlayedCard } from "@mtg/core/contract";
import { cn } from "cn";
import { PriceTag } from "@/components/cards/buy-price";
import { CardImage } from "@/components/cards/card-image";
import { ZoomableCard } from "@/components/cards/card-zoom";
import { CommanderPlate } from "@/components/cards/commander-plate";
import { DealtCard } from "@/components/cards/dealt-card";
import { ColorIdentity } from "@/components/deck/color-identity";
import { buildCommanderLinkText, commandersIdentity, displayName } from "@/lib/cards";
import {
  buildFromCollectionHref,
  FOCUS_RING,
  LABEL_TITLE,
  PHONE_HIT_AREA,
  SEAL_BUTTON,
  SUBSECTION_TITLE,
  TEXT_LINK,
} from "@/lib/constants";
import { asOfSuffix, formatUsd } from "@/lib/format";
import { formatDeckCount } from "@/lib/labels";
import { useShownPrices } from "@/lib/shown-prices";
import { countCommanderPick } from "@/lib/steps";

const CENTS_PER_USD = 100;
/** Each signature card turns over this long after the one on its left: five in a quarter second, a quick deal. */
const DEAL_STAGGER_MS = 60;

/** How a match speaks of the cards: the visitor's own, or the example page's. */
const VOICE = {
  yours: {
    averageDeck: "typical nonland cards owned",
    signature: "Your cards these decks favor",
    holder: "You own",
    missing: (n: string) => `${n} popular cards you don't own`,
    missingNote: "Optional. Build uses your own cards first.",
  },
  example: {
    averageDeck: "typical nonland cards in the example",
    signature: "Cards these decks favor",
    holder: "The example has",
    missing: (n: string) => `${n} popular cards outside the example`,
    missingNote: null,
  },
} as const;
type Voice = (typeof VOICE)[keyof typeof VOICE];

const count = (n: number) => n.toLocaleString("en-US");
const cardHref = (slug: string) => `/card/${slug}` as Route;

/**
 * One commander (or pair) the collection suits: its art, what the player owns of its decks, and the way into Build.
 * `example`: the collection is the example page's, not the visitor's, so it is worded that way and has no Build link
 * (that would build from the visitor's own cards and count a pick).
 */
export function CommanderMatchItem({
  match,
  ref,
  example = false,
}: {
  match: CommanderMatch;
  ref?: Ref<HTMLLIElement>;
  example?: boolean;
}) {
  const voice = example ? VOICE.example : VOICE.yours;
  const { commanders, averageDeck, signature, shortRoles, popularMissing } = match;
  return (
    <li
      ref={ref}
      tabIndex={ref ? -1 : undefined}
      className="flex min-w-0 flex-col gap-3 border-t border-seam pt-4 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-primary"
    >
      <CommanderPlate as="div" commanders={commanders}>
        <div className="flex min-h-28 flex-col justify-between gap-3 p-4">
          <h3 className={cn(SUBSECTION_TITLE, "max-w-[75%] text-(--wood-ink) text-on-art")}>
            <Link href={`/commander/${match.slug}` as Route} className={cn(FOCUS_RING, PHONE_HIT_AREA, "hover:underline")}>
              {commanders.map(displayName).join(" and ")}
            </Link>
          </h3>
          <ColorIdentity identity={commandersIdentity(commanders)} />
        </div>
      </CommanderPlate>
      <div className="flex flex-col gap-1">
        {/* The count is what a player compares from one match to the next, so it leads. */}
        <p className="flex flex-wrap items-baseline gap-x-2">
          <span className="font-mono text-2xl whitespace-nowrap">
            {count(averageDeck.owned)}
            {/* In the body face: mono spaces would push the two counts apart. */}
            <span className="mx-1 font-sans text-base"> of </span>
            {count(averageDeck.cards)}
          </span>{" "}
          {voice.averageDeck}
        </p>
        <p className="text-sm text-muted-foreground">Estimated from {formatDeckCount(match.deckCount)}.</p>
      </div>
      {signature.length > 0 && <SignatureCards cards={signature} heading={voice.signature} />}
      {shortRoles.length > 0 && (
        <ul className="flex flex-col gap-1 text-sm text-muted-foreground">
          {shortRoles.map((role) => (
            <li key={role.roleId}>
              {voice.holder} {role.owned === 0 ? "no" : count(role.owned)} {role.label.toLowerCase()} {role.owned === 1 ? "card" : "cards"}.
              Decks average {count(role.average)}.
            </li>
          ))}
        </ul>
      )}
      <div className="flex flex-col gap-2">
        {!example && (
          <Link
            href={buildFromCollectionHref(match.slug)}
            onClick={() =>
              countCommanderPick(
                commanders.map((card) => card.id),
                { fromDiscovery: true },
              )
            }
            // As wide as the cards over it, which stop at `max-w-sm`.
            className={cn(SEAL_BUTTON, "sm:w-full sm:max-w-sm")}
          >
            {buildCommanderLinkText(commanders)}
          </Link>
        )}
        {popularMissing.length > 0 && <PopularMissing cards={popularMissing} voice={voice} />}
      </div>
    </li>
  );
}

/**
 * Owned cards this commander's decks play more than other decks do: thumbnails, each enlarging to the whole card. The
 * row lies face down until it is on screen, then is dealt left to right: the wait's shuffle, carried on.
 */
function SignatureCards({ cards, heading }: { cards: readonly PlayedCard[]; heading: string }) {
  const row = useRef<HTMLUListElement>(null);
  const onScreen = useInView(row, { once: true, amount: "some" });
  return (
    <div className="flex flex-col gap-2">
      <h4 className={LABEL_TITLE}>{heading}</h4>
      {/* Capped so a thumbnail stays within 73 px, where Scryfall's small image is still sharp. */}
      <ul ref={row} className="grid max-w-sm grid-cols-5 gap-1.5">
        {cards.map(({ card }, i) => (
          <li key={card.id}>
            <ZoomableCard card={card} href={cardHref(card.slug)} className="rounded-md">
              <DealtCard
                card={card}
                variant="small"
                sizes="72px"
                alt={displayName(card)}
                turnAfterMs={onScreen ? i * DEAL_STAGGER_MS : null}
              />
            </ZoomableCard>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** The cards its decks play most that the player doesn't own, closed until asked for: extras, never needed to build. */
function PopularMissing({ cards, voice }: { cards: readonly PlayedCard[]; voice: Voice }) {
  const [open, setOpen] = useState(false);
  return (
    <details className="group text-sm" onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary
        className={cn(
          FOCUS_RING,
          "flex min-h-11 cursor-pointer list-none items-center gap-1.5 rounded-md font-semibold text-primary [&::-webkit-details-marker]:hidden",
        )}
      >
        {voice.missing(count(cards.length))}
        <ChevronDown aria-hidden className="size-4 transition-transform group-open:rotate-180" />
      </summary>
      {/* Mounted only once opened: a dozen results would otherwise ask for every one's images. */}
      {open && <MissingList cards={cards} note={voice.missingNote} />}
    </details>
  );
}

function MissingList({ cards, note }: { cards: readonly PlayedCard[]; note: string | null }) {
  const priceOf = useShownPrices(cards.map((c) => c.card));
  const prices = cards.map((c) => priceOf(c.card));
  // A total with a card missing from it would read as the price of all of them, so there is none then.
  const priced = prices.every((price) => price !== null);
  const totalUsd = priced ? prices.reduce((sum, p) => sum + Math.round((p?.usd ?? 0) * CENTS_PER_USD), 0) / CENTS_PER_USD : 0;
  const asOf = prices.reduce<string | null>((latest, p) => (p && (latest === null || p.asOf > latest) ? p.asOf : latest), null);
  return (
    <div className="flex flex-col gap-2 pb-1 motion-safe:animate-in motion-safe:duration-200 motion-safe:fade-in-0">
      {note && <p className="text-muted-foreground">{note}</p>}
      <ul className="flex flex-col divide-y divide-seam">
        {cards.map(({ card }) => (
          <li key={card.id} className="flex items-center gap-2 py-1.5">
            <ZoomableCard card={card} href={cardHref(card.slug)} className="w-8 shrink-0 rounded-md">
              <CardImage card={card} variant="small" sizes="32px" alt="" />
            </ZoomableCard>
            <Link href={cardHref(card.slug)} className={cn(TEXT_LINK, "min-w-0 flex-1 wrap-anywhere")}>
              {displayName(card)}
            </Link>
            <PriceTag price={card.price} cardId={card.id} />
          </li>
        ))}
      </ul>
      {priced && (
        <p className="border-t border-seam pt-2">
          All {count(cards.length)}: <span className="font-mono">{formatUsd(totalUsd)}</span>
          <span className="text-muted-foreground">{asOfSuffix(asOf)}</span>
        </p>
      )}
    </div>
  );
}
