import type { SwapResult, UpgradeSuggestion } from '../contract';

// Upgrades worth buying (T102): for a deck the collection fully supplies, the unowned cards that would improve it most,
// one per deck card they replace. Pure, so the route and the mock APIs pick the same way.

/** How many upgrades Finish shows: one short list with one Buy. */
export const DEFAULT_UPGRADES_LIMIT = 5;

/**
 * The upgrades among the swap results of the deck's weakest cards: each target's best buy-list card by `gain`, a card
 * picked for one target never picked again for another (that target falls to its next card), ranked by `gain` alone
 * (name as tie-break), cut to `limit`.
 *
 * Each target's buy list arrives ranked and cut by gain per dollar (`buyList` in `scoring/rank.ts`), so a target's
 * candidates are already the ones worth their price; the pick across targets is by gain only, never by price.
 */
export function pickUpgrades(results: readonly SwapResult[], limit: number): UpgradeSuggestion[] {
  const taken = new Set<number>();
  const picks: UpgradeSuggestion[] = [];
  for (const result of results) {
    const best = [...(result.buyList ?? [])]
      .sort((a, b) => b.gain - a.gain || a.card.name.localeCompare(b.card.name))
      .find((s) => !taken.has(s.card.id));
    if (!best) continue;
    taken.add(best.card.id);
    picks.push({ ...best, target: result.target });
  }
  return picks.sort((a, b) => b.gain - a.gain || a.card.name.localeCompare(b.card.name)).slice(0, limit);
}

/** Whole cents, so a total at the cap isn't lost to floating point. */
const cents = (usd: number) => Math.round(usd * 100);
/** Gains are rounded to thousandths where they are made (`buyList`): summed as integers, so equal totals compare equal. */
const gainUnits = (gain: number) => Math.round(gain * 1000);

/**
 * The upgrades to show under a total budget: of every set of at most `limit` suggestions whose prices together stay
 * within `totalUsd`, the one with the most `gain` in all, then the lower total, then the one that takes the earlier
 * suggestions. A card with no price can't be counted, so it is never taken. The kept cards stay in the order given.
 * Every set is tried, so `suggestions` is one response's worth (`MAX_UPGRADES_LIMIT`), never a whole catalog. Reads
 * the card's own estimate only: no store's price and nothing about who earns from a sale.
 */
export function upgradesWithin(suggestions: readonly UpgradeSuggestion[], totalUsd: number, limit: number): UpgradeSuggestion[] {
  const cap = cents(totalUsd);
  const priced = suggestions.flatMap((s) => (s.card.price ? [{ s, cost: cents(s.card.price.usd), gain: gainUnits(s.gain) }] : []));
  let best: { picks: UpgradeSuggestion[]; cost: number; gain: number } = { picks: [], cost: 0, gain: 0 };
  const picks: UpgradeSuggestion[] = [];
  // Taking before leaving visits sets holding the earlier suggestions first, so a full tie keeps the first one found.
  const visit = (i: number, cost: number, gain: number) => {
    const next = priced[i];
    if (!next || picks.length === limit) {
      if (gain > best.gain || (gain === best.gain && cost < best.cost)) best = { picks: [...picks], cost, gain };
      return;
    }
    if (cost + next.cost <= cap) {
      picks.push(next.s);
      visit(i + 1, cost + next.cost, gain + next.gain);
      picks.pop();
    }
    visit(i + 1, cost, gain);
  };
  visit(0, 0, 0);
  return best.picks;
}
