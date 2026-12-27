import type { BuildResult, CardId, CardSummary, RecContext } from '../contract';
import { isBasicLand } from './builder';
import { upgradeSwaps, type JourneyState } from './journey';

/**
 * A card as the player's store prices it now. A round keeps its choices as cards, with the prices of the day and the
 * store they were taken at, so the spend reads each one through this.
 */
type PriceOf = (card: CardSummary) => CardSummary;
const asHeld: PriceOf = (card) => card;

/**
 * The money a round spends (T091): the prices of the cards it brought in that the player doesn't own, a built deck's
 * picks (T099), Add's cards, Swap's replacements and Fix's in cards. Basic lands and owned cards cost nothing, and so does a card without a price
 * (a budget never brings one in). Picked upgrades are outside it (`upgradeSpendUsd`). Cuts and cards taken out refund
 * nothing; undoing a choice takes it out of the state, and so out of the sum.
 */
export function roundSpendUsd(state: JourneyState, owns: (cardId: CardId) => boolean, priceOf: PriceOf = asHeld): number {
  const cents = roundBuys(state, owns).reduce((sum, card) => sum + Math.round((priceOf(card).price?.usd ?? 0) * 100), 0);
  return cents / 100;
}

/**
 * With a collection (T102): what the deck as it stands still needs bought, the copies the collection lacks, priced. The
 * spend budget caps this, the same money the shopping list and Buy hold, so a deck from the web built from the
 * collection spends from the budget for its missing cards as much as for the cards the round brings in. Basic lands and
 * unpriced cards cost nothing; a card listed twice (a commander also in the main deck) is counted once, by copies.
 */
export function missingSpendUsd(entries: readonly { card: CardSummary; quantity: number }[], owned: ReadonlyMap<CardId, number>): number {
  const byId = new Map<CardId, { card: CardSummary; quantity: number }>();
  for (const { card, quantity } of entries) byId.set(card.id, { card, quantity: (byId.get(card.id)?.quantity ?? 0) + quantity });
  let cents = 0;
  for (const { card, quantity } of byId.values()) {
    if (isBasicLand(card)) continue;
    const lacking = Math.max(0, quantity - (owned.get(card.id) ?? 0));
    cents += lacking * Math.round((card.price?.usd ?? 0) * 100);
  }
  return cents / 100;
}

/**
 * The cards the round brought in that the spend counts, in the order they were taken (the build's, then Add, Swap and
 * Fix): one entry per copy, unowned and not basic lands. Unpriced ones are included; they add nothing to the spend.
 */
export function roundBuys(state: JourneyState, owns: (cardId: CardId) => boolean): CardSummary[] {
  const swapped = state.swaps.filter((s) => !s.upgrade).map((s) => s.replacement);
  const cards: CardSummary[] = [...state.bought, ...state.adds, ...swapped, ...state.fixes.map((f) => f.in)];
  return cards.filter((card) => !isBasicLand(card) && !owns(card.id));
}

/**
 * What the picked upgrades still to be bought cost. An upgrade is the player's own choice with its own total (Upgrades'),
 * so none of it counts against Max to spend: a collection's deck spend is its missing copies less this.
 */
export function upgradeSpendUsd(state: JourneyState, toBuy: (cardId: CardId) => boolean, priceOf: PriceOf = asHeld): number {
  const cents = upgradeSwaps(state)
    .map((swap) => swap.replacement)
    .filter((card) => !isBasicLand(card) && toBuy(card.id))
    .reduce((sum, card) => sum + Math.round((priceOf(card).price?.usd ?? 0) * 100), 0);
  return cents / 100;
}

/**
 * The cards a build bought, to start the round on the built deck with (T099): its commanders, then every card it picked,
 * one copy each. Kept cards were in the deck before the build, and basic lands cost nothing; which of them the player
 * owns is the round's to tell (`roundBuys`), so a collection build's owned cards drop out there. The commanders are
 * bought with the deck like any pick, so the spend limit covers them as the build's own money does.
 */
export function builtBuys(result: Pick<BuildResult, 'commanderKey' | 'groups'>): CardSummary[] {
  return [
    ...result.commanderKey.commanders,
    ...result.groups.flatMap((group) => group.cards.filter((c) => c.origin !== 'kept').map((c) => c.card)),
  ];
}

/**
 * A context with the round's spend taken off its budget: what a request carries part way through a round. Without a
 * spend budget it is the context as given.
 */
export function withSpent<T extends RecContext | null>(context: T, spentUsd: number): T {
  const left = context?.budget?.spendLeftUsd;
  if (context === null || left === undefined || spentUsd === 0) return context;
  return { ...context, budget: { ...context.budget, spendLeftUsd: Math.max(0, Math.round((left - spentUsd) * 100) / 100) } };
}
