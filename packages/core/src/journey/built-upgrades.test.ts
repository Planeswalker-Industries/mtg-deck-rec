import { describe, expect, it } from 'vitest';
import type { BuildCard, BuildResult, CardCategory, CardId, CardSummary } from '../contract';
import { withUpgrades } from './built-upgrades';

const card = (id: number, typeLine: string) => ({ id: id as CardId, name: `Card ${id}`, typeLine }) as CardSummary;
const built = (id: number, category: CardCategory, typeLine: string) =>
  ({ card: card(id, typeLine), category, origin: 'pick', owned: { quantity: 1 }, fillsRoles: [], corpus: null }) as unknown as BuildCard;
const result = {
  groups: [
    { category: 'creature', cards: [built(1, 'creature', 'Creature'), built(2, 'creature', 'Creature')] },
    { category: 'sorcery', cards: [built(3, 'sorcery', 'Sorcery')] },
  ],
} as unknown as BuildResult;
const ids = (r: BuildResult) => r.groups.map((g) => [g.category, g.cards.map((c) => c.card.id)]);

describe('withUpgrades', () => {
  it('is the build as it is without a pick', () => {
    expect(withUpgrades(result, [])).toBe(result);
  });

  it('takes the target out and lists the pick with its own type, to be bought', () => {
    const next = withUpgrades(result, [{ target: card(1, 'Creature'), replacement: card(9, 'Instant') }]);
    expect(ids(next)).toEqual([
      ['creature', [2]],
      ['instant', [9]],
      ['sorcery', [3]],
    ]);
    const pick = next.groups[1]!.cards[0]!;
    expect([pick.owned, pick.origin]).toEqual([null, 'fill']);
  });

  it('drops a type the pick emptied', () => {
    const next = withUpgrades(result, [{ target: card(3, 'Sorcery'), replacement: card(9, 'Creature') }]);
    expect(ids(next)).toEqual([['creature', [1, 2, 9]]]);
  });

  it('leaves a pick for a card the build does not hold, or one it already holds', () => {
    const next = withUpgrades(result, [
      { target: card(7, 'Creature'), replacement: card(9, 'Instant') },
      { target: card(1, 'Creature'), replacement: card(2, 'Creature') },
    ]);
    expect(ids(next)).toEqual(ids(result));
  });
});
