"use client";

import { useEffect, useMemo, useState } from "react";
import type { Result, RecContext, UpgradesResult, UpgradeSuggestion } from "@mtg/core/contract";
import { isTournament } from "@mtg/core/commander";
import { MAX_UPGRADES_LIMIT } from "@mtg/core/schemas";
import { cartLines, DEFAULT_UPGRADES_LIMIT, shoppingList, upgradesWithin } from "@mtg/core/shop";
import { useShownPrices } from "@/lib/shown-prices";
import { cn } from "cn";
import { BuyButtons, type BuySaveState } from "@/components/decks/buy-buttons";
import { CardPlate } from "@/components/cards/card-plate";
import { PriceTag } from "@/components/cards/buy-price";
import { Button } from "@/components/ui/button";
import { ErrorText } from "@/components/ui/error-text";
import { getApis } from "@/lib/api/client";
import { TopDeckCredit } from "../topdeck-credit";
import { asOfSuffix, formatUsd } from "@/lib/format";
import { SECTION_TITLE } from "@/lib/constants";

type Read = { status: "loading" } | { status: "error"; message: string } | { status: "done"; suggestions: UpgradeSuggestion[] };

/**
 * Upgrades worth buying (T102): for a deck the collection fully supplies, the unowned cards that would improve it most,
 * each beside the deck card it replaces, with one Buy for all of them. Read once when it appears (the deck doesn't
 * change under it: give it a new `key` for another deck or budget).
 *
 * On Finish it renders nothing while loading, on a failure, or when nothing beats what the collection holds: an upgrade
 * is an offer, never a gap to explain. Where the player asked for it (`asked`, the built page), each of those says so in
 * a line, and there is no heading of its own.
 *
 * With `totalCapUsd` the cards shown cost that much or less together (`upgradesWithin`). A budget reads TCGplayer's
 * estimates, so the cards and their total show those rather than the visitor's store's.
 */
export function Upgrades({
  context,
  onBuy,
  saved,
  className,
  asked = false,
  totalCapUsd,
  load,
}: {
  /** The deck as it stands: collection, bracket, budget left and stat choices. */
  context: RecContext;
  /** Called as the cart opens: saves the deck as it stands (without the upgrades) for a signed-in player. */
  onBuy: () => void;
  saved: BuySaveState;
  className?: string;
  asked?: boolean;
  /** The most all the upgrades shown may cost together. */
  totalCapUsd?: number;
  /** Reads in place of the plain request, for a caller that keeps answers. */
  load?: (input: { context: RecContext; limit?: number }) => Promise<Result<UpgradesResult>>;
}) {
  const [read, setRead] = useState<Read>({ status: "loading" });
  const [attempt, setAttempt] = useState(0);
  const capped = totalCapUsd !== undefined;
  useEffect(() => {
    let live = true;
    // Under a total, more are asked for than are shown, so there is a set that fits to choose from.
    const input = { context, ...(capped ? { limit: MAX_UPGRADES_LIMIT } : {}) };
    void (load ? load(input) : getApis().recs.upgrades(input)).then((r) => {
      if (!live) return;
      if (!r.ok) setRead({ status: "error", message: r.error.message });
      else {
        const { suggestions } = r.data;
        setRead({
          status: "done",
          suggestions: totalCapUsd === undefined ? suggestions : upgradesWithin(suggestions, totalCapUsd, DEFAULT_UPGRADES_LIMIT),
        });
      }
    });
    return () => {
      live = false;
    };
    // Once per mount and retry: the deck it was read for is the one on screen.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [attempt]);
  const upgrades = useMemo(() => (read.status === "done" ? read.suggestions : []), [read]);
  // The upgrades as a shopping list, so their total and cart are counted as every other cart is, at the prices shown.
  const upgradeCards = useMemo(() => upgrades.map((u) => u.card), [upgrades]);
  const shownPriceOf = useShownPrices(upgradeCards);
  const list = useMemo(
    () =>
      shoppingList({
        entries: upgradeCards.map((card) => ({ card, quantity: 1 })),
        missing: null,
        roundIds: [],
        scope: "deck",
        // Without it the list counts each card's own (TCGplayer) estimate, the one a total budget is held to.
        ...(capped ? {} : { priceOf: shownPriceOf }),
      }),
    [upgradeCards, shownPriceOf, capped],
  );
  const buyLines = useMemo(() => cartLines(list), [list]);
  if (upgrades.length === 0) {
    if (!asked) return null;
    if (read.status === "error") {
      return (
        <div className={cn("flex flex-col items-start gap-2", className)}>
          <ErrorText>{read.message}</ErrorText>
          <Button
            type="button"
            variant="outline"
            onClick={() => {
              setRead({ status: "loading" });
              setAttempt((n) => n + 1);
            }}
          >
            Try again
          </Button>
        </div>
      );
    }
    return (
      <p role="status" className={cn("text-sm text-muted-foreground", className)}>
        {read.status === "loading"
          ? "Looking for upgrades…"
          : totalCapUsd === undefined
            ? "No upgrades found: your cards already hold up."
            : `No upgrades found within ${formatUsd(totalCapUsd)} for all of them.`}
      </p>
    );
  }

  return (
    <section
      {...(asked ? { "aria-label": "Upgrades worth buying" } : { "aria-labelledby": "review-upgrades" })}
      className={cn("flex flex-col gap-3", className)}
    >
      {!asked && (
        <h3 id="review-upgrades" className={`${SECTION_TITLE} w-fit`}>
          Upgrades worth buying
        </h3>
      )}
      {isTournament(context.bracket, context.competitive) && <TopDeckCredit />}
      {/* The total and Buy lead, as on the rest of Finish: on a phone the rows would push Buy under the docked bar. */}
      <p className="text-sm">
        {list.count.toLocaleString("en-US")} {list.count === 1 ? "card" : "cards"},{" "}
        <span className="font-mono">{formatUsd(list.totalUsd)}</span>
        <span className="text-xs text-muted-foreground">{asOfSuffix(list.asOf)}</span>
        {list.unpriced > 0 && <span className="text-muted-foreground"> · {list.unpriced} unpriced</span>}
        {capped && <span className="block text-xs text-muted-foreground">TCGplayer estimates; a store&apos;s own total can differ.</span>}
      </p>
      <BuyButtons lines={buyLines} onBuy={onBuy} saved={saved} seal className="max-sm:items-stretch max-sm:[&_a]:flex-1" />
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
                trailing={<PriceTag price={u.card.price} {...(capped ? {} : { cardId: u.card.id })} className="text-sm" />}
              />
            ))}
          </ul>
        </section>
      </div>
    </section>
  );
}
