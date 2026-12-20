import { describe, expect, it } from 'vitest';
import { SIMILAR_MIN_DECKS, THEME_TAG_MIN_CARDS } from '@mtg/core/scoring';
import type { CatalogCard, CorpusConfig, CorpusDeck } from '../lib/corpus';
import { gradeStamp, gradeTables, keyTagProfiles, type GradeSource } from './precompute-grade';

const RED = 8;
const spell = (manaValue: number) => ({ manaValue, identity: RED, legal: true, isBasicLand: false, nonland: true });

/** Tag 0 is a job on cards 1000+ (and on 1 and 2); tag 1 sits on commanders 5 and 6 only. */
function source(): GradeSource {
  const cards = new Map<number, GradeSource['cards'] extends ReadonlyMap<number, infer C> ? C : never>();
  const cardTags = new Map<number, number[]>();
  for (let i = 0; i < THEME_TAG_MIN_CARDS; i++) {
    cards.set(1000 + i, { card: spell(3), typeLine: 'Sorcery', text: '' });
    cardTags.set(1000 + i, [0]);
  }
  cards.set(1, { card: spell(2), typeLine: 'Creature — Goblin', text: 'other goblins get +1/+1' });
  cards.set(2, { card: spell(3), typeLine: 'Instant', text: '' });
  cards.set(5, { card: spell(4), typeLine: 'Legendary Creature — Goblin', text: '' });
  cards.set(6, { card: spell(4), typeLine: 'Legendary Creature — Goblin', text: '' });
  cardTags.set(1, [0]);
  cardTags.set(2, [0]);
  cardTags.set(5, [1]);
  cardTags.set(6, [1]);
  const profile = (slots: number, counts: number[]) => ({ slots, counts: Float64Array.from(counts) });
  return {
    minDecks: 10,
    cards,
    cardTags,
    tagIds: ['job', 'theme'],
    ancestors: {},
    baselines: new Map([
      [1, { decksWith: 50, eligibleDecks: 100 }],
      [2, { decksWith: 1, eligibleDecks: 5 }],
    ]),
    keys: new Map([
      ['5', { id: 50, commanderIds: [5], decks: SIMILAR_MIN_DECKS, identity: RED }],
      ['6', { id: 60, commanderIds: [6], decks: SIMILAR_MIN_DECKS, identity: RED }],
    ]),
    keyTags: new Map([
      ['5', profile(100, [40, 0])],
      ['6', profile(300, [60, 0])],
    ]),
    sets: [
      [5, 0],
      [7, 0],
    ],
  };
}

describe('gradeTables', () => {
  const tables = gradeTables(source());

  it("writes each tag's idf over tagged cards and share over every key's slots", () => {
    const tagged = THEME_TAG_MIN_CARDS + 4;
    expect(tables.tagStats.get(0)?.[0]).toBeCloseTo(Math.log(tagged / (THEME_TAG_MIN_CARDS + 2)));
    expect(tables.tagStats.get(0)?.[1]).toBeCloseTo(100 / 400);
    expect(tables.tagStats.get(1)?.[1]).toBe(0);
  });

  it('writes jobs, and job stats weighted by the baselines above minDecks only', () => {
    expect(tables.cards.find((c) => c.cardId === 1)).toMatchObject({ jobs: ['job'], separate: 1, named: ['goblin'] });
    expect(tables.cards.find((c) => c.cardId === 5)).toMatchObject({ jobs: [], separate: 0 });
    const red = tables.jobStats.find((j) => j.identity === RED);
    // Only card 1 carries play (card 2's 5 decks are under minDecks): the median is its mana value.
    expect(red).toMatchObject({ tagId: 'job', median: 2, playByMv: [0, 0, 0.5, 0] });
    expect(tables.jobStats.some((j) => j.identity === 0)).toBe(false);
  });

  it('gives every set its own profile and its nearest keys, never itself; a set without decks reads none of its own', () => {
    const own = tables.sets.find((s) => s.c1 === 5)!;
    expect(own.tagSlots).toBe(100);
    expect(own.similarKeyIds).toEqual([60]);
    expect(own.similarWeights[0]).toBeCloseTo(1);
    const lone = tables.sets.find((s) => s.c1 === 7)!;
    expect(lone.tagSlots).toBe(0);
    expect(lone.similarKeyIds).toEqual([]);
  });

  it('stamps what the request caches', () => {
    expect(gradeStamp(10, tables)).toBe(gradeStamp(10, gradeTables(source())));
    expect(gradeStamp(10, tables)).not.toBe(gradeStamp(20, tables));
  });
});

describe('keyTagProfiles', () => {
  const card = (id: number, isLand = false) =>
    ({
      id,
      name: `c${id}`,
      colorIdentity: RED,
      canBeCommander: id === 5,
      legal: true,
      isBasicLand: false,
      slug: `c${id}`,
      partnerKind: null,
      partnerQualifier: null,
      releaseMonth: null,
      manaValue: 2,
      isLand,
      statType: null,
      gameChanger: false,
    }) as CatalogCard;
  const catalog = new Map([5, 1, 2, 3].map((id) => [id, card(id, id === 3)]));
  const config = { countTopdeckDecks: false, maxUnresolvedCards: 0 } as unknown as CorpusConfig;
  const deck = (source: string, contentHash: string, cardIds: number[], appPlacedIds?: number[]): CorpusDeck => ({
    source,
    sourceDeckId: contentHash,
    commanderIds: [5],
    cardIds,
    month: '2026-01',
    contentHash,
    basicLands: 30,
    ...(appPlacedIds ? { appPlacedIds } : {}),
  });

  it("counts a key's counted decks' chosen nonland cards, a cross-posted deck once and TopDeck's never", async () => {
    async function* decks() {
      yield deck('archidekt', 'a', [1, 2, 3]);
      yield deck('user', 'a', [1, 2, 3]);
      yield deck('topdeck', 'b', [1, 2]);
      yield deck('user', 'c', [1, 2], [2]);
    }
    const profiles = await keyTagProfiles(
      decks(),
      catalog,
      config,
      new Map([
        [1, [0]],
        [2, [0, 1]],
      ]),
      2,
    );
    expect(profiles.get('5')?.slots).toBe(3);
    expect([...(profiles.get('5')?.counts ?? [])]).toEqual([3, 1]);
  });
});
