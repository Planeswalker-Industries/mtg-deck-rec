"use client";

import { useRef, useState, type Ref } from "react";
import Link from "next/link";
import type { Route } from "next";
import { useInView } from "motion/react";
import { ChevronDown } from "lucide-react";
import type { CommanderMatch, PlayedCard } from "@mtg/core/contract";
import { collectionMatchPercent } from "@mtg/core/scoring";
import { cn } from "cn";
import { PriceTag } from "@/components/cards/buy-price";
import { SourceLinks } from "@/components/cards/deck-sources";
import { CardImage } from "@/components/cards/card-image";
import { ZoomableCard } from "@/components/cards/card-zoom";
import { CommanderPlate } from "@/components/cards/commander-plate";
import { DealtCard } from "@/components/cards/dealt-card";
import { ColorIdentity } from "@/components/deck/color-identity";
import { commandersIdentity, commanderShortName, displayName } from "@/lib/cards";
import { buildFromCollectionHref, FOCUS_RING, LABEL_TITLE, PHONE_HIT_AREA, SEAL_BUTTON, SECTION_TITLE, TEXT_LINK } from "@/lib/constants";
import { asOfSuffix, formatUsd } from "@/lib/format";
import { formatDeckCount } from "@/lib/labels";
import { useShownPrices } from "@/lib/shown-prices";
import { countCommanderPick } from "@/lib/steps";
import { useSignatureVariant } from "./use-signature-variant";

const CENTS_PER_USD = 100;
/** Each signature card turns over this long after the one on its left: five in a quarter second, a quick deal. */
const DEAL_STAGGER_MS = 60;

/** How a match speaks of the cards: the visitor's own, or the example page's. */
const VOICE = {
  yours: {
    holder: "You own",
    missing: (n: string) => `${n} popular cards you don't own`,
  },
  example: {
    holder: "The example has",
    missing: (n: string) => `${n} popular cards outside the example`,
  },
} as const;
type Voice = (typeof VOICE)[keyof typeof VOICE];

const count = (n: number) => n.toLocaleString("en-US");
const KEY_CARDS = "Key cards owned:";
const BUILD_NOW = "Build Now";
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
  brief,
}: {
  match: CommanderMatch;
  ref?: Ref<HTMLLIElement>;
  example?: boolean;
  /** For a preview (Discover's first screen): the share, its sources and the key cards, without the shortfalls. */
  brief?: { topdeck: boolean };
}) {
  const voice = example ? VOICE.example : VOICE.yours;
  const { commanders, averageDeck, signature, shortRoles, popularMissing } = match;
  return (
    <li
      ref={ref}
      tabIndex={ref ? -1 : undefined}
      className="flex min-w-0 flex-col gap-3 border-t border-seam pt-4 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-primary"
    >
      <CommanderPlate as="div" commanders={commanders} bright>
        {/* Room for a name of two lines, so the results beside it stay level. */}
        <div className="flex min-h-32 flex-col justify-between gap-3 p-4">
          <h3 className={cn(SECTION_TITLE, "max-w-[75%] text-(--wood-ink) shade-on-bright-art")}>
            <Link href={`/commander/${match.slug}` as Route} className={cn(FOCUS_RING, PHONE_HIT_AREA, "hover:underline")}>
              {commanders.map(displayName).join(" and ")}
            </Link>
          </h3>
          <ColorIdentity identity={commandersIdentity(commanders)} />
        </div>
      </CommanderPlate>
      <div className="flex flex-col">
        {/* The share is what a player compares from one match to the next, so it leads. */}
        <p className="flex flex-wrap items-baseline gap-x-2">
          <span className="font-mono text-2xl whitespace-nowrap">{collectionMatchPercent(averageDeck)}%</span> collection match
        </p>
        <p className="text-sm text-muted-foreground">
          From {formatDeckCount(match.deckCount)}
          {brief && (
            <>
              {" · "}
              <SourceLinks topdeck={brief.topdeck} />
            </>
          )}
        </p>
      </div>
      {signature.length > 0 && <SignatureCards cards={signature} />}
      {!brief && shortRoles.length > 0 && (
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
            // A page of these links reads apart by commander.
            aria-label={`${BUILD_NOW}: ${commanderShortName(commanders)}`}
            className={SEAL_BUTTON}
          >
            {BUILD_NOW}
          </Link>
        )}
        {!brief && popularMissing.length > 0 && <PopularMissing cards={popularMissing} voice={voice} />}
      </div>
    </li>
  );
}

/**
 * Owned cards this commander's decks play more than other decks do: thumbnails, each enlarging to the whole card. The
 * row lies face down until it is on screen, then is dealt left to right: the wait's shuffle, carried on.
 */
function SignatureCards({ cards }: { cards: readonly PlayedCard[] }) {
  const row = useRef<HTMLUListElement>(null);
  const onScreen = useInView(row, { once: true, amount: "some" });
  const variant = useSignatureVariant();
  return (
    <div className="flex flex-col gap-2">
      <h4 className={LABEL_TITLE}>{KEY_CARDS}</h4>
      <ul ref={row} className="grid grid-cols-5 gap-1.5">
        {cards.map(({ card }, i) => (
          <li key={card.id}>
            <ZoomableCard card={card} href={cardHref(card.slug)} className="rounded-md">
              <DealtCard
                card={card}
                variant={variant}
                sizes="(min-width: 768px) 104px, 72px"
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
    <div className="flex flex-col gap-2 pb-1 motion-safe:animate-in motion-safe:duration-200 motion-safe:fade-in-0">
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
