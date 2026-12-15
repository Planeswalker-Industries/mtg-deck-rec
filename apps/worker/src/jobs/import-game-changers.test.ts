import { describe, expect, it } from 'vitest';
import { diffGameChangers, parseGameChangerCsv, resolveGameChangers, type CardNameRow } from './import-game-changers';

// Synthetic catalog: invented names only (no real card names in the repo's code).
const CATEGORIES = [
  { key: 'alpha', name: 'Alpha Things' },
  { key: 'beta', name: 'Beta Things' },
];
const NAMES: CardNameRow[] = [
  { name_normalized: 'card one', kind: 'full', card_id: 1 },
  { name_normalized: 'card two, the second', kind: 'full', card_id: 2 },
  { name_normalized: 'front face // back face', kind: 'full', card_id: 3 },
  { name_normalized: 'front face', kind: 'face', card_id: 3 },
  { name_normalized: 'back face', kind: 'face', card_id: 3 },
  // A full name that is also another card's face: the full name wins.
  { name_normalized: 'shared name', kind: 'full', card_id: 4 },
  { name_normalized: 'shared name', kind: 'face', card_id: 5 },
  // Two cards with the same full name: ambiguous.
  { name_normalized: 'twin name', kind: 'full', card_id: 6 },
  { name_normalized: 'twin name', kind: 'full', card_id: 7 },
  // Only a flavor name: not a name the list may use.
  { name_normalized: 'flavor only', kind: 'flavor', card_id: 8 },
];

describe('parseGameChangerCsv', () => {
  it('reads name,category rows, quoted names with commas included', () => {
    expect(parseGameChangerCsv('name,category\nCard One,alpha\n"Card Two, the Second",beta\n')).toEqual([
      { name: 'Card One', category: 'alpha' },
      { name: 'Card Two, the Second', category: 'beta' },
    ]);
  });

  it('refuses a file that lists no cards', () => {
    expect(() => parseGameChangerCsv('name,category\n')).toThrow(/no cards/);
  });

  it('refuses a file without the name,category header', () => {
    expect(() => parseGameChangerCsv('card,kind\nCard One,alpha\n')).toThrow(/name,category/);
  });

  it('refuses a row without both fields', () => {
    expect(() => parseGameChangerCsv('name,category\nCard One\n')).toThrow(/row 2/);
  });
});

describe('resolveGameChangers', () => {
  it('resolves full names and face names, and categories by key or name', () => {
    const { cards, problems } = resolveGameChangers(
      [
        { name: 'CARD ONE', category: 'alpha' },
        { name: 'Back Face', category: 'Beta Things' },
        { name: 'Shared Name', category: 'beta' },
      ],
      NAMES,
      CATEGORIES,
    );
    expect(problems).toEqual([]);
    expect(cards).toEqual(
      new Map([
        [1, 'alpha'],
        [3, 'beta'],
        [4, 'beta'],
      ]),
    );
  });

  it('lists unresolved, ambiguous and flavor-only names, unknown categories and duplicates', () => {
    const { problems } = resolveGameChangers(
      [
        { name: 'No Such Card', category: 'alpha' },
        { name: 'Twin Name', category: 'alpha' },
        { name: 'Flavor Only', category: 'alpha' },
        { name: 'Card One', category: 'gamma' },
        { name: 'Front Face', category: 'alpha' },
        { name: 'Front Face // Back Face', category: 'beta' },
      ],
      NAMES,
      CATEGORIES,
    );
    expect(problems).toEqual([
      'No Such Card: names no card',
      'Twin Name: names 2 cards',
      'Flavor Only: names no card',
      'Card One: unknown category "gamma"',
      'Front Face // Back Face: the same card as Front Face',
    ]);
  });
});

describe('diffGameChangers', () => {
  it('splits the change into additions, removals and recategorisations', () => {
    const live = new Map([
      [1, 'alpha'],
      [2, 'alpha'],
      [3, 'beta'],
    ]);
    const next = new Map([
      [1, 'alpha'],
      [2, 'beta'],
      [4, 'alpha'],
    ]);
    expect(diffGameChangers(next, live)).toEqual({
      added: [{ card_id: 4, category_key: 'alpha' }],
      removed: [3],
      recategorised: [{ card_id: 2, category_key: 'beta', from: 'alpha' }],
    });
  });

  it('finds nothing to write when the list is unchanged', () => {
    const list = new Map([
      [1, 'alpha'],
      [2, 'beta'],
    ]);
    expect(diffGameChangers(list, new Map(list))).toEqual({ added: [], removed: [], recategorised: [] });
  });
});
