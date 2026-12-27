"use client";

import { useId } from "react";
import type { Route } from "next";
import { Settings, TriangleAlert } from "lucide-react";
import type { AffiliateStore, CardSummary, DeckBudget, IsoDateTime } from "@mtg/core/contract";
import type { ShoppingLine } from "@mtg/core/shop";
import { cn } from "cn";
import { PriceTag } from "@/components/cards/buy-price";
import { CardPlate } from "@/components/cards/card-plate";
import { BuyButtons, type RoundBuy } from "@/components/decks/buy-buttons";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Tip } from "@/components/ui/tip";
import { asOfSuffix, formatTotal, formatUsd } from "@/lib/format";
import { BudgetFields } from "../start-settings";
import { Mark } from "./level";
import { LABEL_TITLE } from "@/lib/constants";

/**
 * The round's money (T091), for the Deck stats footer and the summary's Budget gear. Without a budget its total is the
 * cart's at the store Buy opens on (T102), the number Finish and Buy show. With one it is every card at the price it
 * shows: the same number, unless the store lacks a card, which the budget still counts at its fallback price and Buy
 * can't, so Buy beside it then names no total.
 */
export interface RoundBudget {
  /**
   * The cart total: every line the shopping list holds now, under a budget less the picked upgrades (`upgradesUsd`).
   * Null while its store's prices are unknown.
   */
  totalUsd: number | null;
  /** The copies the store can't supply ("2 not in stock"), or null. */
  notStocked: string | null;
  /** Under a budget, what the cart's picked upgrades cost: the player's own choice, named apart and never over it. */
  upgradesUsd?: number | undefined;
  /** The newest price date among those lines. */
  asOf: IsoDateTime | null;
  /** The store Buy opens on. */
  store: AffiliateStore;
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

/** Whether the player set either limit: the money is then judged against it. */
export const isBudgeted = (budget: DeckBudget | undefined): boolean => budget?.spendUsd !== undefined || budget?.cardCapUsd !== undefined;

/**
 * The date of the prices in the money's total, and under a budget what of it the store can't supply, on the one line:
 * "Prices (Dec 20, 2026), 1 not in stock".
 */
export const pricesNote = ({ asOf, budget, notStocked }: Pick<RoundBudget, "asOf" | "budget" | "notStocked">) =>
  `Prices${asOfSuffix(asOf)}${isBudgeted(budget) && notStocked ? `, ${notStocked}` : ""}`;

/** Whether the cart costs more than the budget allows: only after the player lowered it. */
export const overBudget = ({ totalUsd, budget }: Pick<RoundBudget, "totalUsd" | "budget">) =>
  budget?.spendUsd !== undefined && totalUsd !== null && totalUsd > budget.spendUsd;

/** Picked upgrades, beside the money weighed against the budget, which leaves them out. */
export function UpgradesApart({ usd }: { usd: number | undefined }) {
  if (!usd) return null;
  return (
    <span className="text-sm">
      Plus <span className="font-mono">{formatUsd(usd)}</span> in upgrades
    </span>
  );
}

/**
 * The footer's money slot: "$23/$50" with a spend budget, "$23" without one, nothing while the cart is empty. Amber
 * with ⚠ once the cart passes the budget; it moves only when the cart changes, never for the card on screen. The prices'
 * date is in its accessible name only: the docked bar has no room for it, and the Budget dialog shows it.
 */
export function MoneySlot({ money }: { money: Pick<RoundBudget, "totalUsd" | "asOf" | "budget" | "upgradesUsd"> }) {
  const { totalUsd, asOf, budget, upgradesUsd = 0 } = money;
  if (totalUsd === null || totalUsd + upgradesUsd <= 0) return <span />;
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
      {upgradesUsd > 0 && (
        <span>
          {" "}
          +{formatUsd(upgradesUsd)}
          <span className="sr-only"> in upgrades</span>
        </span>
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
const overCap = (card: CardSummary, budget: DeckBudget | undefined) =>
  budget?.cardCapUsd !== undefined && card.price != null && card.price.usd > budget.cardCapUsd;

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
  const { totalUsd, upgradesUsd = 0, asOf, store, lines, budget, unpricedSkipped, notStocked, onBudget, importHref, buy } = money;
  const budgeted = isBudgeted(budget);
  const cardsHeading = useId();
  const spend = budget?.spendUsd;
  const over = overBudget(money);
  // A $0 budget means cards the player owns only: nothing to spend, so it is never "spent".
  const spent = !over && spend !== undefined && spend > 0 && totalUsd !== null && totalUsd >= spend;
  const status = over ? "Over budget" : spent ? "Budget spent" : null;
  const amount = spend !== undefined ? `${formatTotal(totalUsd)} of ${formatUsd(spend)}` : `${formatTotal(totalUsd)}, no limit`;
  const upgrades = upgradesUsd > 0 ? `, plus ${formatUsd(upgradesUsd)} in upgrades` : "";
  // The gear's name: what it opens and where the money stands, in the order the dialog shows them.
  const name = `Budget: ${amount} to buy${upgrades}${asOfSuffix(asOf)}${status ? `, ${status.toLowerCase()}` : ""}`;
  return (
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
              <span className="font-mono">{formatTotal(totalUsd)}</span>
              {spend !== undefined ? (
                <>
                  {" "}
                  of <span className="font-mono">{formatUsd(spend)}</span>
                </>
              ) : (
                <span className="text-muted-foreground"> · no limit</span>
              )}
            </DialogDescription>
            <UpgradesApart usd={upgradesUsd} />
            {asOf && <span className="text-xs text-muted-foreground">{pricesNote(money)}</span>}
            {status && (
              <span className={cn("inline-flex items-center gap-1.5 text-sm", over ? "text-destructive" : "text-muted-foreground")}>
                <Mark state={over ? "off" : "ok"} />
                {status}
              </span>
            )}
          </div>
          {buy && lines.length > 0 && (
            <BuyButtons
              placement="deckStats"
              lines={buy.lines}
              onBuy={buy.onBuy}
              saved={buy.saved}
              showTotal={!budgeted || !notStocked}
              align="end"
            />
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
                      overCap(card, budget) ? (
                        <span className="mx-1 inline-flex items-center gap-1.5 text-xs whitespace-nowrap">
                          <OverCapMark />
                          <PriceTag price={card.price} cardId={card.id} store={store} className="text-warning" />
                        </span>
                      ) : (
                        <PriceTag price={card.price} cardId={card.id} store={store} className="mx-1 text-xs whitespace-nowrap" />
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
  );
}
