"use client";

import { useEffect, useMemo, useState } from "react";
import type { CardSummary, RecContext, UpgradeSuggestion } from "@mtg/core/contract";
import { isTournament } from "@mtg/core/commander";
import { cartLines, shoppingList, type BuyLine, type BuyPlacement } from "@mtg/core/shop";
import { BuyStore, missingText, useCartStore } from "@/lib/cart-store";
import { cn } from "cn";
import { BuyButtons, type BuySaveState } from "@/components/decks/buy-buttons";
import { CardPlate } from "@/components/cards/card-plate";
import { PriceTag } from "@/components/cards/buy-price";
import { getApis } from "@/lib/api/client";
import { TopDeckCredit } from "../topdeck-credit";
import { asOfSuffix, formatUsd } from "@/lib/format";
import { Tip } from "@/components/ui/tip";
import { affiliateOn } from "@/lib/affiliate";
import { AFFILIATE_DISCLOSURE, PHONE_HIT_AREA, SECTION_TITLE, TIP_TEXT } from "@/lib/constants";

/** One copy of each card, as Buy takes a cart. */
export const buyLinesOf = (cards: readonly CardSummary[]): BuyLine[] =>
  cards.map((card) => ({ cardId: card.id, name: card.name, quantity: 1, usd: card.price?.usd ?? null }));

/** What the total and Buy leave out, behind the one line under Buy. */
const TOTAL_NOTE = "Shipping and tax aren't included. Card prices are estimates, and a store's cart can differ.";

/**
 * The total of a list of upgrades and one Buy for all of them, as Finish and the built page lead theirs: the total is
 * Buy's own, at its store. With `budgetUsd` (a total the player picked) it stands against it, and says when that store's
 * prices take it over: the upgrades are chosen by TCGplayer's estimates.
 */
export function UpgradeCart({
  cards,
  placement,
  onBuy,
  saved,
  budgetUsd,
}: {
  cards: CardSummary[];
  /** The page these upgrades sit on, for their TCGplayer links. */
  placement: BuyPlacement;
  /** Called as the cart opens: saves the deck as it stands (without the upgrades) for a signed-in player. */
  onBuy: () => void;
  saved: BuySaveState;
  budgetUsd?: number | undefined;
}) {
  // The upgrades as a shopping list, so their cart is made as every other cart is.
  const list = useMemo(
    () =>
      shoppingList({
        entries: cards.map((card) => ({ card, quantity: 1 })),
        missing: null,
        roundIds: [],
        scope: "deck",
      }),
    [cards],
  );
  const buyLines = useMemo(() => cartLines(list), [list]);
  const { store, totalUsd, missing, asOf } = useCartStore(buyLines);
  const over = budgetUsd !== undefined && totalUsd !== null && totalUsd > budgetUsd;
  return (
    <>
      {/* The total and Buy lead, as on the rest of Finish: on a phone the rows would push Buy under the docked bar. */}
      <p className="flex flex-wrap items-baseline gap-x-2 text-sm text-muted-foreground">
        <span className="font-mono text-xl text-foreground">{totalUsd === null ? "—" : formatUsd(totalUsd)}</span>
        <span>
          {budgetUsd !== undefined ? `of $${budgetUsd}` : "estimated"}
          {asOfSuffix(asOf ?? list.asOf)}
          {missing > 0 && ` · ${missingText(store, missing)}`}
          {over && <span className="text-destructive"> · over budget</span>}
        </span>
      </p>
      <BuyButtons
        placement={placement}
        lines={buyLines}
        onBuy={onBuy}
        saved={saved}
        seal
        // Said in the line under it, which also opens what the total leaves out.
        disclose={false}
        className="items-stretch [&>div>*]:flex-1 [&_a]:flex-1"
      />
      <p className="-mt-2 text-xs text-muted-foreground">
        {/* Under its line, clear of Buy; in the docked bar there is no room below, and it opens over it. */}
        <Tip content={TOTAL_NOTE} side="bottom" className={cn(TIP_TEXT, PHONE_HIT_AREA, "rounded-sm text-left")}>
          {affiliateOn() ? AFFILIATE_DISCLOSURE : "Before shipping and tax."}
        </Tip>
      </p>
    </>
  );
}

/**
 * Upgrades worth buying (T102): for a deck the collection fully supplies, the unowned cards that would improve it most,
 * each beside the deck card it replaces, with one Buy for all of them. Read once when Finish opens (the deck doesn't
 * change on Finish). Renders nothing while loading, on a failure, or when nothing beats what the collection holds: an
 * upgrade is an offer, never a gap to explain.
 */
export function Upgrades({
  context,
  placement,
  onBuy,
  saved,
  className,
}: {
  /** The round's context, the deck as it stands: collection, bracket, budget left and stat choices. */
  context: RecContext;
  /** The page these upgrades sit on, for their TCGplayer links. */
  placement: BuyPlacement;
  /** Called as the cart opens: saves the deck as it stands (without the upgrades) for a signed-in player. */
  onBuy: () => void;
  saved: BuySaveState;
  className?: string;
}) {
  const [upgrades, setUpgrades] = useState<UpgradeSuggestion[]>([]);
  useEffect(() => {
    let live = true;
    void getApis()
      .recs.upgrades({ context })
      .then((r) => {
        if (live && r.ok) setUpgrades(r.data.suggestions);
      });
    return () => {
      live = false;
    };
    // Once per Finish: the deck it was read for is the one on screen until Finish closes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const upgradeCards = useMemo(() => upgrades.map((u) => u.card), [upgrades]);
  // The rows are priced where Buy opens for all of them.
  const lines = useMemo(() => buyLinesOf(upgradeCards), [upgradeCards]);
  const { store } = useCartStore(lines);
  if (upgrades.length === 0) return null;

  return (
    <BuyStore value={store}>
      <section aria-labelledby="review-upgrades" className={cn("flex flex-col gap-3", className)}>
        <h3 id="review-upgrades" className={`${SECTION_TITLE} w-fit`}>
          Upgrades worth buying
        </h3>
        {isTournament(context.bracket, context.competitive) && <TopDeckCredit />}
        <UpgradeCart cards={upgradeCards} placement={placement} onBuy={onBuy} saved={saved} />
        {/*
        Out beside In, as Changes lays a swap out: the deck card on the left, the card to buy for it on the right. The
        plates are one height, so each pair sits on one row.
      */}
        <div className="grid grid-cols-2 items-start gap-x-3">
          <section aria-label="Out" className="flex flex-col gap-1.5">
            <h4 aria-hidden className="text-xs font-semibold text-cut">
              Out
            </h4>
            <ul className="flex flex-col gap-1.5">
              {upgrades.map((u) => (
                <CardPlate key={u.target.id} card={u.target} quantity={1} mark="cut" showCost={false} slim />
              ))}
            </ul>
          </section>
          <section aria-label="In" className="flex flex-col gap-1.5">
            <h4 aria-hidden className="text-xs font-semibold text-add">
              In
            </h4>
            <ul aria-label="Upgrades" className="flex flex-col gap-1.5">
              {upgrades.map((u) => (
                <CardPlate
                  key={u.card.id}
                  card={u.card}
                  quantity={1}
                  mark="add"
                  showCost={false}
                  slim
                  trailing={<PriceTag price={u.card.price} cardId={u.card.id} className="text-sm" />}
                />
              ))}
            </ul>
          </section>
        </div>
      </section>
    </BuyStore>
  );
}
