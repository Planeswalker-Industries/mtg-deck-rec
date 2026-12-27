import { CircleCheck, TriangleAlert } from "lucide-react";
import { cn } from "cn";
import { TopDeckLink } from "@/components/cards/deck-sources";
import type { ShoppingCart } from "@/components/decks/use-shopping-cart";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Skeleton } from "@/components/ui/skeleton";
import { FOCAL_TITLE, PHONE_HIT_AREA, TEXT_LINK } from "@/lib/constants";
import { asOfSuffix, formatTotal } from "@/lib/format";

/**
 * The lead of a deck built from a collection: what the player already has of it, then what is left to buy at the prices
 * the build's budget is kept in. No price on what they own.
 */
export function OwnedLead({
  cart,
  cards,
  open,
  credit,
}: {
  /** Counting until its list is in. */
  cart: ShoppingCart;
  /** The deck's size: the slots the build fills, and the commanders still to buy. */
  cards: number;
  /** Slots the build left open: neither owned nor to buy. */
  open: number;
  /** TopDeck.gg's data is behind what the page says. */
  credit: boolean;
}) {
  const { list, budgetTotalUsd, budgetAsOf, notStocked, lines } = cart;
  const toBuy = list?.count ?? 0;
  const owned = Math.max(0, cards - open - toBuy);
  const unpriced = lines.filter((line) => !line.card.price).length;
  const Icon = open > 0 ? TriangleAlert : CircleCheck;
  return (
    <div className="flex items-start gap-3">
      <Icon aria-hidden className={cn("size-9 shrink-0", open > 0 ? "text-warning" : "text-success")} />
      <div className="flex min-w-0 flex-col gap-1">
        {list === null ? (
          <div role="status" aria-label="Checking your collection" className="flex flex-col gap-1">
            <div aria-hidden className={FOCAL_TITLE}>
              <Skeleton className="inline-block h-4 w-44 max-w-full align-middle" />
            </div>
            <div aria-hidden>
              <Skeleton className="inline-block h-4 w-24 align-middle" />
            </div>
          </div>
        ) : (
          <>
            <h2 className={FOCAL_TITLE}>You own {toBuy === 0 && open === 0 ? `all ${owned}` : `${owned} of ${cards}`} cards</h2>
            <p>
              {toBuy === 0 ? (
                <>
                  <span className="font-mono">$0</span> to buy
                </>
              ) : (
                <>
                  {toBuy} {toBuy === 1 ? "card" : "cards"} to buy, <span className="font-mono">{formatTotal(budgetTotalUsd)}</span>{" "}
                  <span className="text-sm text-muted-foreground">
                    Prices{asOfSuffix(budgetAsOf)}
                    {unpriced > 0 && `, ${unpriced} without a price`}
                    {notStocked && `, ${notStocked}`}
                  </span>
                </>
              )}
            </p>
          </>
        )}
        {credit && (
          <p>
            <TopDeckLink />
          </p>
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
          More {commanderName} decks play the{" "}
          <button type="button" className={cn(TEXT_LINK, PHONE_HIT_AREA, "cursor-pointer font-semibold")} onClick={onUpgrades}>
            upgrades
          </button>{" "}
          below.
        </AlertDescription>
      )}
    </Alert>
  );
}
