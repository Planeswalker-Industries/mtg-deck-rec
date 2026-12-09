"use client";

import { useId, useState } from "react";
import type { Route } from "next";
import { ChevronDown, TriangleAlert } from "lucide-react";
import type { CardSummary, DeckBudget, IsoDateTime } from "@mtg/core/contract";
import type { ShoppingLine } from "@mtg/core/shop";
import { cn } from "cn";
import { PriceTag } from "@/components/cards/buy-price";
import { CardPlate } from "@/components/cards/card-plate";
import { BuyButtons, type RoundBuy } from "@/components/decks/buy-buttons";
import { Tip } from "@/components/ui/tip";
import { asOfSuffix, formatUsd } from "@/lib/format";
import { BudgetFields } from "../start-settings";
import { Mark } from "./level";
import { FOCUS_RING } from "@/lib/constants";

/**
 * The round's money (T091), for the Deck stats footer and the sheet's Budget row. Its total is the round's cart total
 * (T102), the number Finish's shopping list shows and Buy sends, so the two never disagree.
 */
export interface RoundBudget {
  /** The cart total: every line the shopping list holds now (`cartTotal`). */
  totalUsd: number;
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
  budget?.spendUsd !== undefined && totalUsd > budget.spendUsd;

/**
 * The footer's money slot: "$23/$50" with a spend budget, "$23" without one, nothing while the cart is empty. Amber
 * with ⚠ once the cart passes the budget; it moves only when the cart changes, never for the card on screen. The prices'
 * date is in its accessible name only: the docked bar has no room for it, and the sheet's Budget line shows it.
 */
export function MoneySlot({ money }: { money: RoundBudget }) {
  const { totalUsd, asOf, budget } = money;
  if (totalUsd <= 0) return <span />;
  const over = overBudget(money);
  return (
    <span
      data-tour="deck-stats.money"
      className={over ? "inline-flex items-center gap-1 font-mono text-sm text-warning" : "font-mono text-sm"}
    >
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
 * The sheet's Budget row, folded to one line (owner, 2026-11-23): its mark (off once over budget), the cart total against
 * the budget with its prices' date, and Over budget or Budget spent, with Buy on TCGplayer beside it so the player can
 * check out at any step. Tapping the line opens the two fields to edit, cards left out unpriced, and the cart's cards,
 * each with its price, as slim plates that enlarge when pressed; one over the Max per card is marked amber, never taken
 * out. It opens closed: the over-budget warning's Cancel goes to the start form's fields, and the sheet isn't up then.
 */
export function BudgetRow({ money }: { money: RoundBudget }) {
  const { totalUsd, asOf, lines, budget, unpricedSkipped, onBudget, importHref, buy } = money;
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const spend = budget?.spendUsd;
  const over = overBudget(money);
  // A $0 budget means cards the player owns only: nothing to spend, so it is never "spent".
  const spent = !over && spend !== undefined && spend > 0 && totalUsd >= spend;
  const status = over ? "Over budget" : spent ? "Budget spent" : null;
  const amount = spend !== undefined ? `${formatUsd(totalUsd)} of ${formatUsd(spend)}` : `${formatUsd(totalUsd)}, no limit`;
  // The line's words for a screen reader, in the order the eye reads them; the mark's state is in the status.
  const name = `Budget: ${amount} to buy${asOfSuffix(asOf)}${status ? `, ${status.toLowerCase()}` : ""}`;
  return (
    <section data-tour="deck-stats.money" className="flex flex-col gap-2" aria-label="Budget">
      <div className="flex items-center justify-between gap-3">
        <button
          type="button"
          aria-label={name}
          aria-expanded={open}
          aria-controls={open ? panelId : undefined}
          onClick={() => setOpen((o) => !o)}
          className={`${FOCUS_RING} flex min-h-11 min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-md text-left text-sm`}
        >
          <Mark state={over ? "off" : "ok"} />
          <span className="min-w-0">
            <span className="font-semibold text-primary">Budget</span>
            <span aria-hidden className="text-muted-foreground">
              {" · "}
            </span>
            <span className="font-mono">{formatUsd(totalUsd)}</span>
            {spend !== undefined ? (
              <>
                {" "}
                of <span className="font-mono">{formatUsd(spend)}</span>
              </>
            ) : (
              <span className="text-muted-foreground"> · no limit</span>
            )}
            {asOf && <span className="text-xs text-muted-foreground">{asOfSuffix(asOf)}</span>}
          </span>
          {status && <span className={cn("ml-auto shrink-0 text-xs", over ? "text-destructive" : "text-muted-foreground")}>{status}</span>}
          <ChevronDown
            aria-hidden
            className={cn("size-4 shrink-0 text-primary transition-transform", !status && "ml-auto", !open && "-rotate-90")}
          />
        </button>
        {buy && <BuyButtons carts={buy.carts} onBuy={buy.onBuy} saved={buy.saved} align="end" />}
      </div>
      {open && (
        <div id={panelId} className="flex flex-col gap-2">
          <BudgetFields budget={budget} onBudget={onBudget} importHref={importHref} />
          {unpricedSkipped !== undefined && unpricedSkipped > 0 && (
            <p className="text-sm text-muted-foreground">
              {unpricedSkipped} card{unpricedSkipped === 1 ? "" : "s"} without a price left out
            </p>
          )}
          {lines.length > 0 && (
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
                        <PriceTag price={card.price} className="text-warning" />
                      </span>
                    ) : (
                      <PriceTag price={card.price} className="mx-1 text-xs whitespace-nowrap" />
                    )
                  }
                />
              ))}
            </ul>
          )}
        </div>
      )}
    </section>
  );
}
