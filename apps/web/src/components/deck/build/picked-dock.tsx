import { useMemo } from "react";
import { CircleCheck } from "lucide-react";
import type { JourneySwap } from "@mtg/core/journey";
import { BuyButtons, type BuySaveState } from "@/components/decks/buy-buttons";
import { AffiliateNote } from "@/components/decks/affiliate-note";
import type { ShoppingCart } from "@/components/decks/use-shopping-cart";
import { SEAL_OUTLINE_BUTTON } from "@/lib/constants";
import { displayName } from "@/lib/cards";
import { asOfSuffix, formatTotal, formatUsd } from "@/lib/format";
import { usePricedCards } from "@/lib/shown-prices";
import { cn } from "cn";

/**
 * Under the built page's Upgrades once something is picked, held at the foot of the window while they scroll: what went
 * in, what the picks cost against their total, and the ways on. Buy is here only where the deck had nothing to buy before
 * the picks, so the page has one Buy. In the book it is one row, and Save deck is the left page's, which stays in view.
 */
export function PickedDock({
  picked,
  totalCapUsd,
  cart,
  buy,
  onSave,
  disabled,
}: {
  picked: readonly JourneySwap[];
  totalCapUsd: number | undefined;
  cart: ShoppingCart;
  /** Null where the page's Buy is already above. */
  buy: { onBuy: () => void; saved: BuySaveState } | null;
  onSave: () => void;
  disabled: boolean;
}) {
  const held = useMemo(() => picked.map((swap) => swap.replacement), [picked]);
  const { priceOf, ready } = usePricedCards(held);
  const cards = held.map(priceOf);
  const usd = ready ? cards.reduce((cents, card) => cents + Math.round((card.price?.usd ?? 0) * 100), 0) / 100 : null;
  const asOf = cards.reduce<string | null>(
    (newest, card) => (card.price && (newest === null || card.price.asOf > newest) ? card.price.asOf : newest),
    null,
  );
  const unpriced = cards.filter((card) => !card.price).length;
  const buying = buy !== null && cart.buyLines.length > 0;
  return (
    <div className="paper-ground sticky bottom-0 z-20 -mx-4 mt-4 -mb-4 flex flex-col gap-2 border-t border-seam px-4 py-3 sm:-mx-6 sm:-mb-6 sm:px-6 lg:stuck-watch lg:mx-0 lg:mb-0 lg:flex-row lg:flex-wrap lg:items-center lg:justify-between lg:gap-x-6 lg:border-b lg:bg-none lg:bg-transparent lg:px-0">
      <span aria-hidden className="stuck-ground max-lg:hidden lg:-inset-x-6" />
      <p role="status" className="flex items-center gap-1.5 text-sm font-semibold">
        <CircleCheck aria-hidden className="size-4 shrink-0 text-success" />
        {cards.length === 1 ? `${displayName(cards[0]!)} is in your deck` : `${cards.length} upgrades are in your deck`}
      </p>
      <p>
        <span className="font-mono text-2xl">{formatTotal(usd)}</span>{" "}
        <span className="text-sm text-muted-foreground">
          {totalCapUsd === undefined ? "Prices" : `of ${formatUsd(totalCapUsd)}, prices`}
          {asOfSuffix(asOf)}
          {unpriced > 0 && `, ${unpriced} without a price`}
        </span>
      </p>
      <div className={cn("flex flex-col gap-1", !buying && "lg:hidden")}>
        <div className="flex flex-wrap items-stretch gap-2">
          {buying && (
            <BuyButtons
              placement="builtPage"
              lines={cart.buyLines}
              onBuy={buy.onBuy}
              saved={buy.saved}
              seal
              showTotal={false}
              disclose={false}
              className="flex-1 items-stretch [&>div>*]:flex-1 [&_a]:flex-1"
            />
          )}
          <button
            type="button"
            // Something is picked, so there is something to buy: Buy is the seal, here or above, and Save its partner.
            className={cn(
              SEAL_OUTLINE_BUTTON,
              "self-start px-4 disabled:pointer-events-none disabled:opacity-50 lg:hidden",
              !buying && "flex-1",
            )}
            disabled={disabled}
            onClick={onSave}
          >
            Save deck
          </button>
        </div>
        {buying && <AffiliateNote />}
      </div>
    </div>
  );
}
