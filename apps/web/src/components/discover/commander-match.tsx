"use client";

import { useId, useState, type Ref } from "react";
import Link from "next/link";
import type { Route } from "next";
import { ChevronDown } from "lucide-react";
import type { CommanderMatch, PlayedCard } from "@mtg/core/contract";
import { cn } from "cn";
import { PriceTag } from "@/components/cards/buy-price";
import { CardImage } from "@/components/cards/card-image";
import { ZoomableCard } from "@/components/cards/card-zoom";
import { CommanderPlate } from "@/components/cards/commander-plate";
import { ColorIdentity } from "@/components/deck/color-identity";
import { commandersIdentity, displayName } from "@/lib/cards";
import { buildFromCollectionHref, FOCUS_RING, LABEL_TITLE, SEAL_BUTTON, SUBSECTION_TITLE, TEXT_LINK } from "@/lib/constants";
import { asOfSuffix, formatUsd } from "@/lib/format";
import { formatDeckCount } from "@/lib/labels";
import { useShownPrices } from "@/lib/shown-prices";
import { countCommanderPick } from "@/lib/steps";

const CENTS_PER_USD = 100;

const count = (n: number) => n.toLocaleString("en-US");
const cardHref = (slug: string) => `/card/${slug}` as Route;

/** One commander (or pair) the collection suits: its art, what the player owns of its decks, and the way into Build. */
export function CommanderMatchItem({ match, ref }: { match: CommanderMatch; ref?: Ref<HTMLLIElement> }) {
  const nameId = useId();
  const { commanders, averageDeck, signature, shortRoles, popularMissing } = match;
  return (
    <li
      ref={ref}
      tabIndex={ref ? -1 : undefined}
      className="flex min-w-0 flex-col gap-3 border-t border-seam pt-4 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-primary"
    >
      <CommanderPlate as="div" commanders={commanders}>
        <div className="flex min-h-28 flex-col justify-between gap-3 p-4">
          <h3 id={nameId} className={cn(SUBSECTION_TITLE, "max-w-[75%] text-(--wood-ink) text-on-art")}>
            <Link href={`/commander/${match.slug}` as Route} className={cn(FOCUS_RING, "hover:underline")}>
              {commanders.map(displayName).join(" and ")}
            </Link>
          </h3>
          <ColorIdentity identity={commandersIdentity(commanders)} />
        </div>
      </CommanderPlate>
      <div className="flex flex-col gap-1">
        <p>
          <strong className="text-lg">
            {count(averageDeck.owned)} of {count(averageDeck.cards)}
          </strong>{" "}
          typical nonland cards owned
        </p>
        {/* The rest is never a shopping list: a build from the collection fills every slot it can with owned cards. */}
        <p className="text-sm text-muted-foreground">
          Estimated from {formatDeckCount(match.deckCount)}. Build fills the other slots from your collection.
        </p>
      </div>
      {signature.length > 0 && <SignatureCards cards={signature} />}
      {shortRoles.length > 0 && (
        <ul className="flex flex-col gap-1 text-sm text-muted-foreground">
          {shortRoles.map((role) => (
            <li key={role.roleId}>
              You own {role.owned === 0 ? "no" : count(role.owned)} {role.label.toLowerCase()} {role.owned === 1 ? "card" : "cards"}. Decks
              average {count(role.average)}.
            </li>
          ))}
        </ul>
      )}
      <div className="flex flex-col gap-2">
        <Link
          href={buildFromCollectionHref(match.slug)}
          onClick={() =>
            countCommanderPick(
              commanders.map((card) => card.id),
              { fromDiscovery: true },
            )
          }
          aria-describedby={nameId}
          className={cn(SEAL_BUTTON, "sm:self-start")}
        >
          Build this deck
        </Link>
        {popularMissing.length > 0 && <PopularMissing cards={popularMissing} />}
      </div>
    </li>
  );
}

/** Owned cards this commander's decks play more than other decks do: thumbnails, each enlarging to the whole card. */
function SignatureCards({ cards }: { cards: readonly PlayedCard[] }) {
  return (
    <div className="flex flex-col gap-2">
      <h4 className={LABEL_TITLE}>Your cards these decks favor</h4>
      {/* Capped so a thumbnail stays within 73 px, where Scryfall's small image is still sharp. */}
      <ul className="grid max-w-sm grid-cols-5 gap-1.5">
        {cards.map(({ card }) => (
          <li key={card.id}>
            <ZoomableCard card={card} href={cardHref(card.slug)} className="rounded-md">
              <CardImage card={card} variant="small" sizes="72px" alt={displayName(card)} />
            </ZoomableCard>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** The cards its decks play most that the player doesn't own, closed until asked for: extras, never needed to build. */
function PopularMissing({ cards }: { cards: readonly PlayedCard[] }) {
  const [open, setOpen] = useState(false);
  return (
    <details className="group text-sm" onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary
        className={cn(
          FOCUS_RING,
          "flex min-h-11 cursor-pointer list-none items-center gap-1.5 rounded-md font-semibold text-primary [&::-webkit-details-marker]:hidden",
        )}
      >
        Popular cards you don&apos;t own
        <ChevronDown aria-hidden className="size-4 transition-transform group-open:rotate-180" />
      </summary>
      {/* Mounted only once opened: a dozen results would otherwise ask for every one's images. */}
      {open && <MissingList cards={cards} />}
    </details>
  );
}

function MissingList({ cards }: { cards: readonly PlayedCard[] }) {
  const priceOf = useShownPrices(cards.map((c) => c.card));
  const prices = cards.map((c) => priceOf(c.card));
  // A total with a card missing from it would read as the price of all of them, so there is none then.
  const priced = prices.every((price) => price !== null);
  const totalUsd = priced ? prices.reduce((sum, p) => sum + Math.round((p?.usd ?? 0) * CENTS_PER_USD), 0) / CENTS_PER_USD : 0;
  const asOf = prices.reduce<string | null>((latest, p) => (p && (latest === null || p.asOf > latest) ? p.asOf : latest), null);
  return (
    <div className="flex flex-col gap-2 pb-1">
      <p className="text-muted-foreground">Extras its decks play. Build fills the deck without them.</p>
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
