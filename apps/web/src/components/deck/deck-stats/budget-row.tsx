"use client";

import { useId, useMemo } from "react";
import type { Route } from "next";
import { Settings, TriangleAlert } from "lucide-react";
import type { AffiliateStore, DeckBudget, IsoDateTime } from "@mtg/core/contract";
import type { ShoppingLine, ShownPrice } from "@mtg/core/shop";
import { cn } from "cn";
import { PriceTag } from "@/components/cards/buy-price";
import { CardPlate } from "@/components/cards/card-plate";
import { BuyButtons, type RoundBuy } from "@/components/decks/buy-buttons";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Tip } from "@/components/ui/tip";
import { BuyStore } from "@/lib/cart-store";
import { asOfSuffix, formatUsd } from "@/lib/format";
import { useShownPrices } from "@/lib/shown-prices";
import { BudgetFields } from "../start-settings";
import { Mark } from "./level";
import { LABEL_TITLE } from "@/lib/constants";

/**
 * The round's money (T091), for the Deck stats footer and the summary's Budget gear. Its total is the round's cart total
 * (T102), the number Finish's shopping list shows and Buy sends, so the two never disagree.
 */
export interface RoundBudget {
  /** The cart total at the store Buy opens on, the number on Buy; null while Buy shows none. */
  totalUsd: number | null;
  /** That store: the dialog's prices are its. */
  store: AffiliateStore;
  /** The newest price date among those lines. */
  asOf: IsoDateTime | null;
  /** The cart's lines, the cards that total is on. */
  lines: readonly ShoppingLine[];
  budget: DeckBudget | undefined;
  /** Cards Add left out under the budget for having no price; absent without a budget. */
  unpricedSkipped?: number | undefined;
  onBudget: (budget: DeckBudget | undefined) => void;
  /** The collection import, offered beside a $0 spend; null when the player has a collection. */
  importHref: Route | null;
  /** The Buy button; absent outside a round. */
  buy?: RoundBuy | null;
}

/** Whether the cart costs more than the budget allows: only after the player lowered it. */
export const overBudget = ({ totalUsd, budget }: Pick<RoundBudget, "totalUsd" | "budget">) =>
  budget?.spendUsd !== undefined && totalUsd !== null && totalUsd > budget.spendUsd;

/**
 * The footer's money slot: "$23/$50" with a spend budget, "$23" without one, nothing while the cart is empty. Amber
 * with ⚠ once the cart passes the budget; it moves only when the cart changes, never for the card on screen. The prices'
 * date is in its accessible name only: the docked bar has no room for it, and the Budget dialog shows it.
 */
export function MoneySlot({ money }: { money: RoundBudget }) {
  const { totalUsd, asOf, budget } = money;
  if (totalUsd === null || totalUsd <= 0) return <span />;
  const over = overBudget(money);
  return (
    <span className={over ? "inline-flex items-center gap-1 font-mono text-sm text-warning" : "font-mono text-sm"}>
      {over && <TriangleAlert aria-hidden className="size-4" />}
      <span className="sr-only">To buy </span>
      {formatUsd(totalUsd)}
      {budget?.spendUsd !== undefined && (
        <>
          <span className="sr-only"> of </span>
          <span aria-hidden>/</span>
          {formatUsd(budget.spendUsd)}
        </>
      )}
      <span className="sr-only">{asOfSuffix(asOf)}</span>
      {over && <span className="sr-only">, over budget</span>}
    </span>
  );
}

/**
 * Whether a card taken already costs more than the Max per card (T099): only after the player lowered it, or a build's
 * pick priced up since. It stays in the deck; the list marks it amber. An unpriced card is never over.
 */
const overCap = (price: ShownPrice | null, budget: DeckBudget | undefined) =>
  budget?.cardCapUsd !== undefined && price !== null && price.usd > budget.cardCapUsd;

/** The over-cap tip, the same words for the eye and the screen reader. */
const OVER_CAP_TIP = "Over card budget!";

/**
 * The over-cap mark: the warning icon alone, the price beside it amber (owner, 2026-11-19: less is more). The icon
 * opens its tip on a tap or a click, or while a mouse rests on it, as the Deck stats chips do; a screen reader hears
 * the tip as the button's name.
 */
function OverCapMark() {
  return (
    <Tip
      content={OVER_CAP_TIP}
      aria-label={OVER_CAP_TIP}
      className={cn(
        "relative inline-flex items-center rounded-sm text-warning",
        // A taller target for a thumb without making the plate taller.
        "after:absolute after:-inset-3 after:content-['']",
      )}
    >
      <TriangleAlert aria-hidden className="size-4" />
    </Tip>
  );
}

/**
 * Deck stats' Budget (owner, 2026-12-16): a gear in the summary's corner, amber with a ⚠ once the cart passes the budget,
 * that opens a dialog over the sheet: the cart total against the budget with its prices' date, Over budget or Budget
 * spent, Buy on TCGplayer so the player can check out at any step, the two fields to edit, cards left out unpriced, and
 * the cart's cards, each with its price, as slim plates that enlarge when pressed; one over the Max per card is marked
 * amber, never taken out.
 */
export function BudgetButton({ money }: { money: RoundBudget }) {
  const { totalUsd, asOf, store, lines, budget, unpricedSkipped, onBudget, importHref, buy } = money;
  const cardsHeading = useId();
  const lineCards = useMemo(() => lines.map((l) => l.card), [lines]);
  const priceOf = useShownPrices(lineCards, store);
  const total = totalUsd === null ? "—" : formatUsd(totalUsd);
  const spend = budget?.spendUsd;
  const over = overBudget(money);
  // A $0 budget means cards the player owns only: nothing to spend, so it is never "spent".
  const spent = !over && spend !== undefined && spend > 0 && totalUsd !== null && totalUsd >= spend;
  const status = over ? "Over budget" : spent ? "Budget spent" : null;
  const amount = spend !== undefined ? `${total} of ${formatUsd(spend)}` : `${total}, no limit`;
  // The gear's name: what it opens and where the money stands, in the order the dialog shows them.
  const name = `Budget: ${amount} to buy${asOfSuffix(asOf)}${status ? `, ${status.toLowerCase()}` : ""}`;
  return (
    <BuyStore value={store}>
      <Dialog>
        <DialogTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="icon-lg"
            aria-label={name}
            className={cn("relative -my-1 -mr-2 shrink-0", over && "text-warning")}
          >
            <Settings aria-hidden />
            {over && <TriangleAlert aria-hidden className="absolute top-1 right-1 size-3.5 rounded-full bg-popover p-px text-warning" />}
          </Button>
        </DialogTrigger>
        <DialogContent className="flex max-h-[85dvh] flex-col sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Budget</DialogTitle>
          </DialogHeader>
          {/* The total, its date and its state on the left, Buy beside them: the money and what to do with it in one row. */}
          <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
            <div className="flex flex-col gap-1">
              <DialogDescription className="text-base text-foreground">
                <span className="font-mono">{total}</span>
                {spend !== undefined ? (
                  <>
                    {" "}
                    of <span className="font-mono">{formatUsd(spend)}</span>
                  </>
                ) : (
                  <span className="text-muted-foreground"> · no limit</span>
                )}
              </DialogDescription>
              {asOf && <span className="text-xs text-muted-foreground">Prices{asOfSuffix(asOf)}</span>}
              {status && (
                <span className={cn("inline-flex items-center gap-1.5 text-sm", over ? "text-destructive" : "text-muted-foreground")}>
                  <Mark state={over ? "off" : "ok"} />
                  {status}
                </span>
              )}
            </div>
            {buy && lines.length > 0 && (
              <BuyButtons placement="deckStats" lines={buy.lines} onBuy={buy.onBuy} saved={buy.saved} align="end" />
            )}
          </div>
          <div className="flex min-h-0 flex-col gap-4 overflow-y-auto border-t border-seam pt-4">
            <BudgetFields budget={budget} onBudget={onBudget} importHref={importHref} />
            {unpricedSkipped !== undefined && unpricedSkipped > 0 && (
              <p className="text-sm text-muted-foreground">
                {unpricedSkipped} card{unpricedSkipped === 1 ? "" : "s"} without a price left out
              </p>
            )}
            {lines.length > 0 && (
              <section className="flex flex-col gap-2" aria-labelledby={cardsHeading}>
                <h3 id={cardsHeading} className={`${LABEL_TITLE} text-muted-foreground`}>
                  To buy
                </h3>
                <ul aria-label="Cards to buy" className="flex flex-col gap-1">
                  {lines.map(({ card, quantity }) => (
                    <CardPlate
                      key={card.id}
                      card={card}
                      quantity={quantity}
                      showCost={false}
                      slim
                      trailing={
                        overCap(priceOf(card), budget) ? (
                          <span className="mx-1 inline-flex items-center gap-1.5 text-xs whitespace-nowrap">
                            <OverCapMark />
                            <PriceTag price={card.price} cardId={card.id} className="text-warning" />
                          </span>
                        ) : (
                          <PriceTag price={card.price} cardId={card.id} className="mx-1 text-xs whitespace-nowrap" />
                        )
                      }
                    />
                  ))}
                </ul>
              </section>
            )}
          </div>
        </DialogContent>
      </Dialog>
    </BuyStore>
  );
}
