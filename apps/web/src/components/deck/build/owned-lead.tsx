import { CircleCheck, TriangleAlert } from "lucide-react";
import { cn } from "cn";
import { TopDeckLink } from "@/components/cards/deck-sources";
import type { ShoppingCart } from "@/components/decks/use-shopping-cart";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Skeleton } from "@/components/ui/skeleton";
import { BASIC_LANDS_NOTE, BOOK_LEAD_TITLE, PHONE_HIT_AREA, TEXT_LINK } from "@/lib/constants";
import { asOfSuffix, formatUsd } from "@/lib/format";

/**
 * The lead of a deck built from a collection: what the player already has of it, then what is left to buy at TCGplayer's
 * estimates, which the build's budget is kept in. No price on what they own.
 */
export function OwnedLead({
  cart,
  cards,
  open,
  credit,
  basics,
  buying,
}: {
  /** Counting until its list is in. */
  cart: ShoppingCart;
  /** The deck's size: the slots the build fills, and the commanders still to buy. */
  cards: number;
  /** Slots the build left open: neither owned nor to buy. */
  open: number;
  /** TopDeck.gg's data is behind what the page says. */
  credit: boolean;
  /** The deck runs basic lands, which the list to buy leaves out. */
  basics: boolean;
  /** Something in it isn't owned, known before the list is in: room for what the list will say. */
  buying: boolean;
}) {
  const { list, budgetTotalUsd, budgetAsOf, lines } = cart;
  const toBuy = list?.count ?? 0;
  const owned = Math.max(0, cards - open - toBuy);
  const unpriced = lines.filter((line) => !line.card.price).length;
  const Icon = open > 0 ? TriangleAlert : CircleCheck;
  return (
    <div className="flex items-start gap-3">
      <Icon aria-hidden className={cn("size-9 shrink-0 lg:size-8", open > 0 ? "text-warning" : "text-success")} />
      <div className="flex min-w-0 flex-col gap-1">
        {list === null ? (
          <div role="status" aria-label="Checking your collection" className="flex flex-col gap-1">
            <div aria-hidden className={BOOK_LEAD_TITLE}>
              <Skeleton className="inline-block h-4 w-44 max-w-full align-middle" />
            </div>
            <div aria-hidden>
              <Skeleton className="inline-block h-4 w-24 align-middle" />
            </div>
            {buying && (
              <>
                <div aria-hidden className="text-sm">
                  <Skeleton className="inline-block h-3 w-44 max-w-full align-middle" />
                </div>
                {basics && (
                  <div aria-hidden className="text-sm">
                    <Skeleton className="inline-block h-3 w-36 align-middle" />
                  </div>
                )}
              </>
            )}
          </div>
        ) : (
          <>
            <h2 className={BOOK_LEAD_TITLE}>You own {toBuy === 0 && open === 0 ? `all ${owned}` : `${owned} of ${cards}`} cards</h2>
            <p className="flex flex-wrap items-baseline gap-x-3">
              <span>
                {toBuy > 0 && `${toBuy} ${toBuy === 1 ? "card" : "cards"} to buy, `}
                <span className="font-mono">{toBuy === 0 ? "$0" : formatUsd(budgetTotalUsd)}</span>
                {toBuy === 0 && " to buy"}
              </span>
              {credit && <TopDeckLink />}
            </p>
            {toBuy > 0 && (
              <p className="text-sm text-muted-foreground">
                TCGplayer estimate{asOfSuffix(budgetAsOf)}
                {unpriced > 0 && `, ${unpriced} without a price`}
              </p>
            )}
            {toBuy > 0 && basics && <p className="text-sm">{BASIC_LANDS_NOTE}</p>}
          </>
        )}
      </div>
    </div>
  );
}

/**
 * A deck under its bracket because of what the collection holds: said once, with the way the player can act on it, and
 * shown only where the upgrades are on offer. Once something is picked the cards are no longer only theirs, and the
 * pointer stays only while an upgrade is left.
 */
export function BelowBracketLine({
  bracket,
  commanderName,
  picked,
  onUpgrades,
}: {
  bracket: number;
  commanderName: string;
  picked: boolean;
  /** Null once no upgrade is left to point at. */
  onUpgrades: (() => void) | null;
}) {
  return (
    <Alert variant="warning">
      <AlertTitle className="font-bold">
        Below bracket {bracket}
        {!picked && " with only your cards"}
      </AlertTitle>
      {onUpgrades && (
        <AlertDescription>
          More {commanderName} decks play these{" "}
          <button type="button" className={cn(TEXT_LINK, PHONE_HIT_AREA, "cursor-pointer font-semibold")} onClick={onUpgrades}>
            upgrades
          </button>
          .
        </AlertDescription>
      )}
    </Alert>
  );
}
