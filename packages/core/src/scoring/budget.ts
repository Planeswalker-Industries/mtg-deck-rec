import type { CardSummary } from '../contract/cards';
import type { DeckBudget } from '../contract/decks';
import type { OwnershipMode, RecBudget } from '../contract/recs';

/**
 * The budget filter every ranker shares (T091). A budget is a choice the player makes, so without one nothing here
 * changes a result.
 */

/** Money in whole cents, so a running total doesn't drift. */
const toCents = (usd: number) => Math.round(usd * 100) / 100;

/**
 * The budget a request carries: the player's card cap as set, and their spend minus what the round has spent, never
 * below 0. Undefined without a budget, so a request without one is the same as before budgets.
 */
export function requestBudget(budget: DeckBudget | undefined, spentUsd = 0): RecBudget | undefined {
  if (budget?.cardCapUsd === undefined && budget?.spendUsd === undefined) return undefined;
  return {
    ...(budget.cardCapUsd === undefined ? {} : { cardCapUsd: budget.cardCapUsd }),
    ...(budget.spendUsd === undefined ? {} : { spendLeftUsd: Math.max(0, toCents(budget.spendUsd - spentUsd)) }),
  };
}

/** The most an unowned card may cost under a budget: the lower of its set fields, or null when none is set. */
export function effectiveCapUsd(budget: RecBudget | undefined): number | null {
  const caps = [budget?.cardCapUsd, budget?.spendLeftUsd].filter((cap): cap is number => cap !== undefined);
  return caps.length === 0 ? null : Math.min(...caps);
}

/**
 * Whether a card may be suggested under the cap. Cards the collection supplies and basic lands always pass, and so does
 * every card without a cap. Under a cap an unpriced card is left out, and a priced one passes at or below it.
 */
export function withinBudget(card: Pick<CardSummary, 'price'>, supplied: boolean, isBasic: boolean, capUsd: number | null): boolean {
  if (supplied || isBasic || capUsd === null) return true;
  if (card.price === null) return false;
  return card.price.usd <= capUsd;
}

/** What the player's collection does to suggestions, as the deck tool sets it: off, or an ownership mode. */
export type CollectionSetting = 'off' | OwnershipMode;

/** Whether a budget lets no unowned card in: either field at $0. */
/**
 * A budget nothing can be bought under: $0 a card with money to spend lets no unowned card in, so the spend is never
 * used (owner, 2026-12-16). The forms refuse it rather than build a deck that can't reach its bracket.
 */
export const capBlocksSpend = (budget: DeckBudget | undefined): boolean => budget?.cardCapUsd === 0 && (budget.spendUsd ?? 0) > 0;

export const ownedOnlyBudget = (budget: DeckBudget | undefined): boolean => budget?.cardCapUsd === 0 || budget?.spendUsd === 0;

/** The ownership mode a budget asks for once the collection is in use: owned only at $0, owned first otherwise. */
export const ownedModeFor = (budget: DeckBudget | undefined): OwnershipMode => (ownedOnlyBudget(budget) ? 'only' : 'first');

/**
 * The collection setting a budget the player set (or a deck opened with) moves to (owner, 2026-12-09): a $0 field is
 * owned only, and any other budget, no limit included, takes owned only up to owned first and leaves the rest as they
 * are. The setting is kept per browser and the budget per deck, so only a $0 budget, which leaves nothing to buy, moves
 * it any further.
 */
export function settingForBudget(budget: DeckBudget | undefined, setting: CollectionSetting): CollectionSetting {
  if (ownedOnlyBudget(budget)) return 'only';
  return setting === 'only' ? 'first' : setting;
}

/**
 * The budget a collection setting the player picked moves to (owner, 2026-12-09): owned only is $0 each; every card
 * clears a $0 budget and keeps any other; owned first replaces a $0 budget with `remembered`, the budget the player last
 * set for any card, or `fallback` when that one would let no unowned card in either.
 */
export function budgetForSetting(
  setting: CollectionSetting,
  budget: DeckBudget | undefined,
  remembered: DeckBudget | undefined,
  fallback: DeckBudget,
): DeckBudget | undefined {
  if (setting === 'only') return { cardCapUsd: 0, spendUsd: 0 };
  if (!ownedOnlyBudget(budget)) return budget;
  if (setting === 'off') return undefined;
  return ownedOnlyBudget(remembered) ? fallback : remembered;
}

/**
 * The budget a request is run with. A $0 card cap means "only cards I own" (the collection's budget), so without a
 * collection to own from it is dropped rather than leave nothing but basic lands. A $0 left to spend is kept: a round
 * that spent its budget reads the same.
 */
export function usableBudget(budget: RecBudget | undefined, hasCollection: boolean): RecBudget | undefined {
  return !hasCollection && budget?.cardCapUsd === 0 ? undefined : budget;
}
