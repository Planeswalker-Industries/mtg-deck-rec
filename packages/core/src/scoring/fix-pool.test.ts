import { describe, expect, it } from 'vitest';
import type { AddSuggestion, CardId, CardSummary, CutSuggestion, IsoDateTime, OracleId, ScoreBreakdown } from '../contract';
import { buyLines } from '../journey/buy-for';
import { fixIllegalIds, fixPool, type FixPoolInput } from './fix-pool';
import type { RankCard } from './rank';

const RAMP = 'ramp-role';

const summary = (id: number, name: string, typeLine: string, over: Partial<CardSummary> = {}): CardSummary => ({
  id: id as CardId,
  oracleId: `oracle-${id}` as OracleId,
  name,
  slug: name.toLowerCase().replace(/\W+/g, '-'),
  manaValue: 2,
  manaCost: '{1}{G}',
  typeLine,
  colorIdentity: 'G',
  images: null,
  gameChanger: false,
  released: true,
  keywords: [],
  price: null,
  ...over,
});

const score = (total: number): ScoreBreakdown => ({
  total,
  components: { tag: null, manaValue: null, staple: null, corpus: total, votes: null, role: null, curve: null, deck: null, mana: null },
  effectiveWeights: { tag: 0, manaValue: 0, staple: 0, corpus: 1, votes: 0, role: 0, curve: 0, deck: 0, mana: 0 },
});

const add = (card: CardSummary, total: number, over: Partial<AddSuggestion> = {}): AddSuggestion => ({
  card,
  category: 'creature',
  score: score(total),
  corpus: null,
  fillsRoles: [],
  owned: { quantity: 1 },
  ...over,
});

const rank = (card: CardSummary): RankCard => ({
  summary: card,
  colorIdentity: 16,
  legal: true,
  isBasicLand: card.typeLine.startsWith('Basic'),
});
const cut = (card: CardSummary, cutScore: number): CutSuggestion => ({
  card,
  cutScore,
  reasons: ['LOW_SYNERGY'],
  severity: 'suggested',
  corpus: null,
  owned: null,
});

const creatures = Array.from({ length: 5 }, (_, i) => add(summary(10 + i, `Creature ${i}`, 'Creature — Elf'), 0.9 - i * 0.01));
const rocks = Array.from({ length: 5 }, (_, i) => add(summary(20 + i, `Rock ${i}`, 'Artifact', { producedMana: 'G' }), 0.5 - i * 0.01));
const rampRoles = new Map(rocks.map((r) => [r.card.id as number, [RAMP]]));
const forest = rank(summary(90, 'Forest', 'Basic Land — Forest', { manaValue: 0, manaCost: '', producedMana: 'G' }));

const input = (over: Partial<FixPoolInput> = {}): FixPoolInput => ({
  adds: [...rocks, ...creatures],
  rolesOf: (a) => rampRoles.get(a.card.id) ?? [],
  basics: [{ card: forest, owned: null }],
  deck: [],
  cuts: [],
  playScore: () => null,
  roleIds: [RAMP],
  deckColours: 'G',
  buyLines: null,
  only: false,
  ownedBoost: 0,
  perLine: 2,
  ...over,
});

const names = (cards: readonly { card: CardSummary }[]) => cards.map((c) => c.card.name);

describe('fixPool in cards', () => {
  it("keeps each line's best and the best overall, best first, and always the basic lands", () => {
    const pool = fixPool(input());
    // Creatures 0 and 1 are the best of their type and of the two-drops; Rocks 0 and 1 the best ramp, artifacts and sources.
    expect(names(pool.ins)).toEqual(['Creature 0', 'Creature 1', 'Rock 0', 'Rock 1', 'Forest']);
    expect(pool.ins.find((c) => c.card.name === 'Rock 0')).toMatchObject({ roles: [RAMP], score: 0.5, card: { roles: [RAMP] } });
    expect(pool.ins.at(-1)).toMatchObject({ score: 0, owned: null });
  });

  it('leaves out a card that would complete a combo above the bracket', () => {
    const over = { ...creatures[0]!, completesOverBracket: [{ id: 'c', url: 'u', results: ['Win the game'], minBracket: 4 as const }] };
    const pool = fixPool(input({ adds: [over, ...creatures.slice(1)] }));
    expect(names(pool.ins)).toEqual(['Creature 1', 'Creature 2', 'Forest']);
  });

  it("marks an unowned card with the opened lines it helps, counted apart from the collection's", () => {
    const unowned = [
      add(summary(30, 'Bought Rock', 'Artifact', { producedMana: 'G' }), 0.99, { owned: null }),
      add(summary(31, 'Bought Creature', 'Creature — Elf'), 0.98, { owned: null }),
    ];
    const pool = fixPool(
      input({
        adds: [...unowned, ...rocks, ...creatures],
        rolesOf: (a) => (a.card.id === 30 ? [RAMP] : (rampRoles.get(a.card.id) ?? [])),
        buyLines: buyLines([RAMP], 'G'),
        only: true,
      }),
    );
    // The creature helps no opened line; the rock is one more card, not one of ramp's two.
    expect(names(pool.ins)).toEqual(['Bought Rock', 'Creature 0', 'Creature 1', 'Rock 0', 'Rock 1', 'Forest']);
    expect(pool.ins[0]?.buyFor).toEqual([RAMP]);
    expect(pool.ins.slice(1).every((c) => c.buyFor === undefined)).toBe(true);
  });

  it("moves an owned card up by the boost in 'first' mode: ahead of an unowned card that scores a little higher, behind one that scores far higher", () => {
    const near = add(summary(31, 'Unowned Near', 'Creature — Elf'), 0.93, { owned: null });
    const far = add(summary(32, 'Unowned Far', 'Creature — Elf'), 0.99, { owned: null });
    const mine = creatures[0]!;
    // Without a boost the order is by score alone.
    expect(names(fixPool(input({ adds: [near, far, mine], perLine: 3 })).ins).slice(0, 3)).toEqual([
      'Unowned Far',
      'Unowned Near',
      'Creature 0',
    ]);
    // 0.90 + 0.05 passes 0.93, not 0.99.
    expect(names(fixPool(input({ adds: [near, far, mine], perLine: 3, ownedBoost: 0.05 })).ins).slice(0, 3)).toEqual([
      'Unowned Far',
      'Creature 0',
      'Unowned Near',
    ]);
    // The same order decides what a line keeps: with room for two, the owned card stays and the near one goes.
    expect(names(fixPool(input({ adds: [near, far, mine], perLine: 2, ownedBoost: 0.05 })).ins)).toEqual([
      'Unowned Far',
      'Creature 0',
      'Forest',
    ]);
    // The score sent is the card's own.
    expect(fixPool(input({ adds: [mine], ownedBoost: 0.05 })).ins[0]?.score).toBe(0.9);
  });

  it("treats an unowned card like any other outside 'only' mode", () => {
    const pool = fixPool(input({ adds: [add(summary(31, 'Unowned', 'Creature — Elf'), 0.98, { owned: null }), ...creatures] }));
    expect(pool.ins[0]).toMatchObject({ card: { name: 'Unowned' }, owned: null });
    expect(pool.ins[0]?.buyFor).toBeUndefined();
  });
});

describe('fixPool deck cards', () => {
  it('scores a card by its cut score, and a card with no reason to cut above every one that has', () => {
    const weak = summary(1, 'Weak', 'Creature — Elf');
    const weaker = summary(2, 'Weaker', 'Creature — Elf');
    const loved = summary(3, 'Loved', 'Creature — Elf');
    const liked = summary(4, 'Liked', 'Creature — Elf');
    const play = new Map([
      [3, 0.9],
      [4, 0.6],
    ]);
    const pool = fixPool(
      input({
        deck: [weak, weaker, loved, liked, forest.summary].map((c) => ({ card: rank(c), roles: c.id === 1 ? [RAMP] : [], owned: null })),
        cuts: [cut(weaker, 0.6), cut(weak, 0.4)],
        playScore: (id) => play.get(id) ?? null,
      }),
    );
    const scores = new Map(pool.deck.map((c) => [c.card.name, c.score]));
    expect(scores.get('Weaker')).toBe(0.4);
    expect(scores.get('Weak')).toBe(0.6);
    // The weakest cut scores 0.4: the rest take a share of it by how little the commander's decks play them.
    expect(scores.get('Liked')).toBe(0.84);
    expect(scores.get('Loved')).toBe(0.96);
    // The commander's decks can't judge a basic land: it fits best.
    expect(scores.get('Forest')).toBe(1);
    expect(pool.deck.find((c) => c.card.name === 'Weak')).toMatchObject({ roles: [RAMP], card: { roles: [RAMP] } });
  });
});

describe('fixPool under a card cap (T091)', () => {
  const at = (a: AddSuggestion, usd: number | null, owned: AddSuggestion['owned'] = null): AddSuggestion => ({
    ...a,
    owned,
    card: {
      ...a.card,
      price: usd === null ? null : { usd, finish: 'nonfoil', asOf: '2026-11-15T00:00:00Z' as IsoDateTime, source: 'scryfall' },
    },
  });
  const adds = [at(creatures[0]!, 10), at(creatures[1]!, 1), at(creatures[2]!, 50, { quantity: 1 }), at(creatures[3]!, null)];

  it('pool drops over-cap unowned ins', () => {
    const pool = fixPool(input({ adds, perLine: 5, cardCapUsd: 5 }));
    // Creature 0 costs over the cap and Creature 3 has no price; the owned Creature 2 stays at any price, and so does the Forest.
    expect(names(pool.ins)).toEqual(['Creature 1', 'Creature 2', 'Forest']);
  });

  it('no budget is identical', () => {
    expect(fixPool(input({ adds, perLine: 5, cardCapUsd: null }))).toStrictEqual(fixPool(input({ adds, perLine: 5 })));
    expect(names(fixPool(input({ adds, perLine: 5 })).ins)).toEqual(['Creature 0', 'Creature 1', 'Creature 2', 'Creature 3', 'Forest']);
  });
});

describe('fixIllegalIds', () => {
  it("takes out cards no deck may hold, and those that break the companion's condition (T126)", () => {
    const withReasons = (id: number, reasons: CutSuggestion['reasons']): CutSuggestion => ({
      ...cut(summary(id, `Card ${id}`, 'Artifact'), 1),
      reasons,
      severity: 'mandatory',
    });
    const cuts = [
      withReasons(1, ['NOT_LEGAL']),
      withReasons(2, ['OUTSIDE_COLOR_IDENTITY']),
      withReasons(3, ['COMPANION_CONDITION']),
      withReasons(4, ['GAME_CHANGER_EXCLUDED']),
      withReasons(5, ['LOW_SYNERGY']),
    ];
    expect(fixIllegalIds(cuts)).toEqual([1, 2, 3]);
  });
});
