import { describe, expect, it } from 'vitest';
import { addMonths, RELEASE_SLICE_OLDER_HIDDEN, releaseSlice, type SliceCardFacts, type SliceDeck } from './release-slices';

const M = '2026-06';
const SEED = 42;

// Cards: 1–3 new (legal nonland, first printed in m); 4 a land and 5 an illegal card from m; 6 from m + 1;
// 7 a commander first printed in m; 100–119 older nonland cards; 200 an older land; 8 a card with no release month.
const cards = new Map<number, SliceCardFacts>([
  [1, { releaseMonth: M, legal: true, nonland: true }],
  [2, { releaseMonth: M, legal: true, nonland: true }],
  [3, { releaseMonth: M, legal: true, nonland: true }],
  [4, { releaseMonth: M, legal: true, nonland: false }],
  [5, { releaseMonth: M, legal: false, nonland: true }],
  [6, { releaseMonth: '2026-07', legal: true, nonland: true }],
  [7, { releaseMonth: M, legal: true, nonland: true }],
  [8, { releaseMonth: null, legal: true, nonland: true }],
  [200, { releaseMonth: '2020-01', legal: true, nonland: false }],
]);
const older = Array.from({ length: 20 }, (_, i) => 100 + i);
for (const id of older) cards.set(id, { releaseMonth: '2024-01', legal: true, nonland: true });

const deck = (id: string, month: string, cardIds: number[], extra: Partial<SliceDeck> = {}): SliceDeck => ({
  id,
  month,
  commanderIds: [900],
  cardIds,
  player: true,
  ...extra,
});
const ids = (ds: readonly { id: string }[]) => ds.map((d) => d.id).sort();

const decks: SliceDeck[] = [
  deck('apr', '2026-04', [...older]),
  deck('may-preview', '2026-05', [1, ...older]),
  deck('jun', M, [1, ...older]),
  deck('jul', '2026-07', [1, 6, ...older]),
  deck('aug', '2026-08', [2, 3, 4, 5, 200, ...older]),
  deck('sep-no-new', '2026-09', [6, ...older]),
  deck('sep-new-commander', '2026-09', [1, ...older], { commanderIds: [7] }),
  deck('sep-topdeck', '2026-09', [1, ...older], { player: false }),
  deck('apr-topdeck', '2026-04', [...older], { player: false }),
  deck('oct-short', '2026-10', [1, 100, 101, 102]),
];

describe('addMonths', () => {
  it('steps across a year', () => {
    expect(addMonths('2026-12', 1)).toBe('2027-01');
    expect(addMonths('2026-01', -1)).toBe('2025-12');
    expect(addMonths(M, 2)).toBe('2026-08');
  });
});

describe('releaseSlice', () => {
  it('finds the new cards: legal nonland cards first printed in m', () => {
    expect([...releaseSlice(decks, cards, M, 'day0', { seed: SEED }).newCards].sort()).toEqual([1, 2, 3, 7]);
  });

  it('day 0: base before m, graded after m, month m in neither', () => {
    const slice = releaseSlice(decks, cards, M, 'day0', { seed: SEED });
    expect(ids(slice.base)).toEqual(['apr', 'may-preview']);
    expect(ids(slice.graded.map((g) => g.deck))).toEqual(['aug', 'jul']);
    expect(slice.baseThrough).toBe('2026-05');
    expect(slice.gradedFrom).toBe('2026-07');
  });

  it('lagged: base through m + 1, graded from m + 2', () => {
    const slice = releaseSlice(decks, cards, M, 'lagged', { seed: SEED });
    expect(ids(slice.base)).toEqual(['apr', 'jul', 'jun', 'may-preview']);
    expect(ids(slice.graded.map((g) => g.deck))).toEqual(['aug']);
    expect(slice.baseThrough).toBe('2026-07');
    expect(slice.gradedFrom).toBe('2026-08');
  });

  it('keeps TopDeck decks, decks with a commander first printed in m and decks with no new card out of the grades', () => {
    const graded = ids(releaseSlice(decks, cards, M, 'day0', { seed: SEED }).graded.map((g) => g.deck));
    expect(graded).not.toContain('sep-topdeck');
    expect(graded).not.toContain('sep-new-commander');
    expect(graded).not.toContain('sep-no-new');
  });

  it('keeps TopDeck decks out of the base', () => {
    expect(ids(releaseSlice(decks, cards, M, 'day0', { seed: SEED }).base)).not.toContain('apr-topdeck');
  });

  it("strips cards released after the base's last month from base decks", () => {
    const day0 = releaseSlice(decks, cards, M, 'day0', { seed: SEED });
    expect(day0.base.find((d) => d.id === 'may-preview')?.cardIds).not.toContain(1);
    const lagged = releaseSlice(decks, cards, M, 'lagged', { seed: SEED });
    expect(lagged.base.find((d) => d.id === 'jul')?.cardIds).toEqual(expect.arrayContaining([1, 6]));
  });

  it("hides the deck's new cards and 10 older nonland cards, the same on every run with the same seed", () => {
    const slice = releaseSlice(decks, cards, M, 'day0', { seed: SEED });
    const aug = slice.graded.find((g) => g.deck.id === 'aug');
    expect(aug?.newCards.sort()).toEqual([2, 3]);
    const hiddenOlder = aug?.hidden.filter((id) => id !== 2 && id !== 3) ?? [];
    expect(hiddenOlder).toHaveLength(RELEASE_SLICE_OLDER_HIDDEN);
    // Older nonland only: never the land 200, the land 4 or the illegal 5 from m, nor a card from after m.
    for (const id of hiddenOlder) expect(older).toContain(id);
    expect(aug?.hidden).toEqual(releaseSlice(decks, cards, M, 'day0', { seed: SEED }).graded.find((g) => g.deck.id === 'aug')?.hidden);
    expect(aug?.hidden).not.toEqual(
      releaseSlice(decks, cards, M, 'day0', { seed: SEED + 1 }).graded.find((g) => g.deck.id === 'aug')?.hidden,
    );
  });

  it('counts a card with no release month as older, and drops decks with too few older cards to hide', () => {
    const withUnknown = [deck('jul-unknown', '2026-07', [1, 8, ...older.slice(0, RELEASE_SLICE_OLDER_HIDDEN - 1)])];
    const graded = releaseSlice(withUnknown, cards, M, 'day0', { seed: SEED }).graded;
    expect(graded[0]?.hidden).toContain(8);
    expect(ids(releaseSlice(decks, cards, M, 'day0', { seed: SEED }).graded.map((g) => g.deck))).not.toContain('oct-short');
  });

  it('leaves a card from after m in the graded deck, neither new nor hidden', () => {
    const jul = releaseSlice(decks, cards, M, 'day0', { seed: SEED }).graded.find((g) => g.deck.id === 'jul');
    expect(jul?.newCards).toEqual([1]);
    expect(jul?.hidden).not.toContain(6);
  });
});
