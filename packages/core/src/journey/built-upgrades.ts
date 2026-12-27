import type { BuildCard, BuildResult, CardCategory, CardId } from '../contract';
import { cardCategory } from '../scoring/add';
import { ADD_CATEGORIES } from '../scoring/rank';
import type { JourneySwap } from './journey';

/**
 * A build with the upgrades picked for it swapped in, as its page shows, exports, buys and saves it: each pick takes its
 * target's card out and is listed with the cards of its own type, as a card to buy. A pick whose target the build
 * doesn't hold (picked for a card the round brought in) stays the round's alone. Its score and play numbers are the
 * target's no longer: Build never scored it.
 */
export function withUpgrades(result: BuildResult, swaps: readonly Pick<JourneySwap, 'target' | 'replacement'>[]): BuildResult {
  if (swaps.length === 0) return result;
  const held = new Map<CardId, BuildCard>(result.groups.flatMap((g) => g.cards.map((c) => [c.card.id, c] as const)));
  for (const { target, replacement } of swaps) {
    const out = held.get(target.id);
    if (!out || held.has(replacement.id)) continue;
    held.delete(target.id);
    held.set(replacement.id, {
      card: replacement,
      category: cardCategory(replacement.typeLine),
      score: out.score,
      corpus: null,
      fillsRoles: [],
      owned: null,
      origin: 'fill',
    });
  }
  const cards = [...held.values()];
  const groups = ADD_CATEGORIES.flatMap((category: CardCategory) => {
    const own = cards.filter((c) => c.category === category);
    return own.length > 0 ? [{ category, cards: own }] : [];
  });
  return { ...result, groups };
}
