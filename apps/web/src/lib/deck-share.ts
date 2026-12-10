import { displayName } from "@/lib/cards";
import { formatAsOf, formatUsd } from "@/lib/format";
import type { DeckPageData } from "@/lib/server/deck-page";

/**
 * A saved deck's link-preview title and description: its name alone (owner, 2026-11-22: most decks are named after
 * their commander, so a "— {commanders} deck" suffix repeated it), then its commanders and what it holds, with its
 * estimated total (the companion included) and the oldest price date among the cards counted. A deck with no priced card leaves the price
 * clause out; one with no commander is just a "Commander deck".
 */
export function deckShareText(deck: Pick<DeckPageData, "name" | "commanders" | "companion" | "groups" | "cardCount">): {
  title: string;
  description: string;
} {
  const names = deck.commanders.map(displayName).join(" and ");
  const priced = [
    ...deck.commanders.map((card) => ({ price: card.price, quantity: 1 })),
    // The companion is beside the 100 but still bought with the deck (T126).
    ...(deck.companion ? [{ price: deck.companion.price, quantity: 1 }] : []),
    ...deck.groups.flatMap((g) => g.cards.map(({ card, quantity }) => ({ price: card.price, quantity }))),
  ].flatMap(({ price, quantity }) => (price ? [{ price, quantity }] : []));

  let priceClause = "";
  if (priced.length > 0) {
    const total = priced.reduce((sum, { price, quantity }) => sum + price.usd * quantity, 0);
    const asOf = priced.map(({ price }) => price.asOf).reduce((oldest, d) => (d < oldest ? d : oldest));
    priceClause = `, ~${formatUsd(total)} (as of ${formatAsOf(asOf)})`;
  }

  return {
    title: deck.name,
    description: `A ${names ? `${names} ` : ""}Commander deck: ${deck.cardCount} cards${priceClause}. See its cards and get suggestions to add, cut and swap.`,
  };
}
