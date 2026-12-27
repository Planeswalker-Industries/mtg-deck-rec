"use client";

import { useMemo, useState } from "react";
import type { AffiliateStore, CardId, IsoDateTime } from "@mtg/core/contract";
import { cartTotal, shoppingList, type BuyLine, type ShoppingLine, type ShoppingList } from "@mtg/core/shop";
import { useListOffer } from "@/lib/cart-offer";
import { usePricedCards } from "@/lib/shown-prices";

export type CartScope = "round" | "deck";

/**
 * The cart for one deck (T102): the shopping list, the lines every store's Buy takes and its total, with the scope and the lines the
 * player removed. One value per deck view, so every surface that shows a total (the docked Deck stats bar, the Budget
 * line, the list's heading, Finish's top block) reads the same number as Buy sends.
 */
export interface ShoppingCart {
  /** Null while the collection is being checked. */
  list: ShoppingList | null;
  /** The list's lines in list order, every group's; empty while the collection is checked. */
  lines: readonly ShoppingLine[];
  /** The list's lines as Buy takes them; empty when there is nothing to buy. */
  buyLines: BuyLine[];
  /** The store Buy opens on: the lines show its prices. */
  store: AffiliateStore;
  /** The total Buy shows, every line of every cart (`useListOffer`): 0 while the collection is checked, null while that
   * store's prices are unknown. */
  totalUsd: number | null;
  /** The date of the prices in that total. */
  asOf: IsoDateTime | null;
  /** The copies that total leaves out ("2 not in stock"), or null. */
  lacking: string | null;
  /**
   * What the cart costs against the budget (Deck stats' money slot, its Budget line and their warnings): every line at
   * the price it shows, a card the store lacks at its fallback, so it can be more than Buy's total. Null while the
   * store's prices are on their way, when nothing is judged.
   */
  budgetTotalUsd: number | null;
  budgetAsOf: IsoDateTime | null;
  /** The copies the player's store can't supply ("2 not in stock"): in the budget's total, not in Buy's. Null at TCGplayer. */
  notStocked: string | null;
  /** Whether the lines are the copies a collection doesn't supply. */
  fromCollection: boolean;
  /** Whether the player may pick "This round's cards | Whole deck" (only without a collection). */
  scopeToggle: boolean;
  scope: CartScope;
  setScope: (scope: CartScope) => void;
  /** Lines taken out of this view, in the order removed (never touches the collection). */
  removed: readonly CardId[];
  /** The line removed last, for the Undo toast. */
  lastRemoved: ShoppingLine | undefined;
  remove: (id: CardId) => void;
  /** Puts the line removed last back. */
  undo: () => void;
  /** Puts a card's line back if it was removed: the card was picked again. */
  restore: (id: CardId) => void;
}

export interface ShoppingCartInput {
  /** The deck as it stands, commanders included. */
  entries: readonly ShoppingLine[];
  /** Copies the collection doesn't supply; null without a collection; undefined while it is being checked. */
  missing: ReadonlyMap<CardId, number> | null | undefined;
  /** Cards the round put in, best first; empty where there is no round. */
  roundIds: readonly CardId[];
  /** Offer "This round's cards | Whole deck" (only without a collection). */
  scopeToggle: boolean;
  /** The scope before the player picks one; else this round's cards, or the whole deck when the round put none in. */
  defaultScope?: CartScope;
  /** A new value (a new round, another deck) clears the removed lines and the picked scope. */
  resetKey?: string | number | null;
}

const NO_REMOVALS: readonly CardId[] = [];

export function useShoppingCart({
  entries,
  missing,
  roundIds,
  scopeToggle,
  defaultScope,
  resetKey = null,
}: ShoppingCartInput): ShoppingCart {
  const [picked, setPicked] = useState<CartScope | null>(null);
  const [removed, setRemoved] = useState<readonly CardId[]>(NO_REMOVALS);
  const [keyFor, setKeyFor] = useState(resetKey);
  if (keyFor !== resetKey) {
    setKeyFor(resetKey);
    setPicked(null);
    setRemoved(NO_REMOVALS);
  }
  // Keyed on content, so a caller that builds a fresh array each render doesn't rebuild the list.
  const roundKey = roundIds.join(",");
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const stableRoundIds = useMemo(() => roundIds, [roundKey]);
  // Until the player picks, the scope follows the round: a round that put nothing in has nothing to buy in round scope.
  const scope: CartScope = picked ?? defaultScope ?? (stableRoundIds.length > 0 ? "round" : "deck");

  const cards = useMemo(() => entries.map((e) => e.card), [entries]);
  const { priceOf, ready } = usePricedCards(cards);
  const priced = useMemo(
    () =>
      entries.map((e) => {
        const card = priceOf(e.card);
        return card === e.card ? e : { ...e, card };
      }),
    [entries, priceOf],
  );

  const list = useMemo(() => {
    if (missing === undefined) return null;
    const gone = new Set(removed);
    return shoppingList({
      entries: priced.filter((e) => !gone.has(e.card.id)),
      missing,
      roundIds: stableRoundIds,
      scope: scopeToggle ? scope : "deck",
    });
  }, [priced, missing, stableRoundIds, scope, scopeToggle, removed]);
  const lines = useMemo(() => list?.groups.flatMap((g) => g.lines) ?? [], [list]);
  const offer = useListOffer(list);
  const lastId = removed[removed.length - 1];

  return {
    list,
    lines,
    ...offer,
    budgetTotalUsd: !ready ? null : list ? cartTotal(list) : 0,
    budgetAsOf: list?.asOf ?? null,
    notStocked: offer.store === "tcgplayer" ? null : offer.lacking,
    fromCollection: missing !== null && missing !== undefined,
    scopeToggle,
    scope,
    setScope: setPicked,
    removed,
    lastRemoved: lastId === undefined ? undefined : priced.find((e) => e.card.id === lastId),
    remove: (id) => setRemoved((r) => [...r, id]),
    undo: () => setRemoved((r) => r.slice(0, -1)),
    restore: (id) => setRemoved((r) => (r.includes(id) ? r.filter((other) => other !== id) : r)),
  };
}
