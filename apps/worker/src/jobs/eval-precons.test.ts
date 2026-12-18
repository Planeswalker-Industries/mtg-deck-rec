import { describe, expect, it } from 'vitest';
import { seededRandom } from '@mtg/core/scoring';
import type { EvalDeck } from './eval-holdout';
import {
  damage,
  damagedCopies,
  damagePool,
  DAMAGE_KINDS,
  FEW_LANDS_REMOVED,
  findPrecons,
  illegalReason,
  isRamp,
  MIN_UPGRADED_DECKS,
  preconHalf,
  splitDifferences,
  STOCK_MIN_HOLDERS,
  testDeckOf,
  type PreconData,
  type TestDeck,
} from './eval-precons';

describe('the precon split (T132)', () => {
  it("puts fixed commander ids in the halves the probe's hash gave them", () => {
    // Expected values from the 2026-12-17 probe's own hash, run on these ids.
    expect(preconHalf([1])).toBe('development');
    expect(preconHalf([2])).toBe('final');
    expect(preconHalf([3])).toBe('development');
    expect(preconHalf([12])).toBe('final');
    expect(preconHalf([34])).toBe('development');
    expect(preconHalf([999])).toBe('final');
    expect(preconHalf([31474])).toBe('development');
    expect(preconHalf([12, 34])).toBe('development');
    expect(preconHalf([100, 2000])).toBe('final');
    expect(preconHalf([5, 7])).toBe('development');
  });

  it('reads a pair the same in either order', () => {
    expect(preconHalf([2000, 100])).toBe(preconHalf([100, 2000]));
    expect(preconHalf([34, 12])).toBe(preconHalf([12, 34]));
  });

  it('reports a commander in the other half, and ones only on one side', () => {
    const saved = { development: [{ key: '1' }, { key: '2' }], final: [{ key: '12' }, { key: '77' }] };
    const precons = [
      { key: '1', half: 'development' as const },
      { key: '2', half: 'final' as const },
      { key: '12', half: 'final' as const },
      { key: '3', half: 'development' as const },
    ];
    expect(splitDifferences(precons, saved)).toEqual({ otherHalf: ['2'], onlyHere: ['3'], onlySaved: ['77'] });
  });
});

describe('stock precons and upgraded decks (T132)', () => {
  const STOCK_CARDS = Array.from({ length: 20 }, (_, i) => 1000 + i);
  /** The stock list's first five cards are lands; the rest are spells. */
  const STOCK_LANDS = 5;
  const OTHER_CARDS = Array.from({ length: 20 }, (_, i) => 2000 + i);
  const BASICS = 10;
  /** 18 of the 20 stock cards are printed in the precon's set: 90%, the least that counts. */
  const sets = new Map<number, string[]>([
    ...STOCK_CARDS.slice(0, 18).map((id) => [id, ['ABC', 'XYZ']] as [number, string[]]),
    ...OTHER_CARDS.slice(0, 16).map((id) => [id, ['XYZ']] as [number, string[]]),
  ]);
  const nonland = new Set([...STOCK_CARDS.slice(STOCK_LANDS), ...OTHER_CARDS]);

  let next = 0;
  const deck = (commander: number, cardIds: number[], over: Partial<EvalDeck> = {}): EvalDeck => {
    next++;
    return {
      id: `archidekt:${next}`,
      source: 'archidekt',
      sourceDeckId: String(next),
      key: String(commander),
      commanderIds: [commander],
      identity: 1,
      month: '2026-08',
      cardIds,
      basicLands: BASICS,
      contentHash: `deck-${next}`,
      ...over,
    };
  };
  /** A deck that keeps the stock list's first `kept` cards and fills up with others. */
  const keeping = (commander: number, kept: number, over: Partial<EvalDeck> = {}) =>
    deck(commander, [...STOCK_CARDS.slice(0, kept), ...OTHER_CARDS.slice(0, STOCK_CARDS.length - kept)], over);
  const holders = (commander: number, cardIds: number[], count: number, hash: string) =>
    Array.from({ length: count }, () => deck(commander, cardIds, { contentHash: hash }));
  const upgrades = (commander: number, count: number) => Array.from({ length: count }, () => keeping(commander, 15));

  it('finds the list held unchanged and the decks that keep most of it', () => {
    const decks = [
      ...holders(1, STOCK_CARDS, STOCK_MIN_HOLDERS, 'stock'),
      ...upgrades(1, MIN_UPGRADED_DECKS),
      keeping(1, 19), // 95% kept: the stock list with one card swapped
      keeping(1, 9), // 45% kept: another deck
      keeping(1, 15, { basicLands: BASICS + 2 }), // two cards over: partway built
      keeping(1, 15, { basicLands: BASICS + 1 }), // one over still counts
      keeping(1, 15, { source: 'moxfield' }),
    ];
    const [precon, ...rest] = findPrecons(decks, sets, { nonland });
    expect(rest).toEqual([]);
    expect(precon).toMatchObject({ key: '1', commanderIds: [1], set: 'ABC', holders: STOCK_MIN_HOLDERS, half: preconHalf([1]) });
    expect(precon?.stock.cardIds).toEqual(STOCK_CARDS);
    expect(precon?.upgraded).toHaveLength(MIN_UPGRADED_DECKS + 1);
    // An upgrade drops the last five stock cards, all spells.
    expect(precon?.changed).toBe(5);
  });

  it('counts only the spells an upgrade changes', () => {
    // These upgrades keep cards 5 to 19: the five they drop are the stock list's lands.
    const droppingLands = Array.from({ length: MIN_UPGRADED_DECKS }, () =>
      deck(1, [...STOCK_CARDS.slice(STOCK_LANDS), ...OTHER_CARDS.slice(0, STOCK_LANDS)]),
    );
    const [precon] = findPrecons([...holders(1, STOCK_CARDS, STOCK_MIN_HOLDERS, 'stock'), ...droppingLands], sets, { nonland });
    expect(precon?.upgraded).toHaveLength(MIN_UPGRADED_DECKS);
    expect(precon?.changed).toBe(0);
  });

  it('leaves out a list too few players hold, one from no single set, and a commander with too few upgrades', () => {
    const fewHolders = [...holders(1, STOCK_CARDS, STOCK_MIN_HOLDERS - 1, 'stock'), ...upgrades(1, MIN_UPGRADED_DECKS)];
    expect(findPrecons(fewHolders, sets, { nonland })).toEqual([]);

    // 16 of these 20 cards are in one set: 80%.
    const mixed = [...holders(2, OTHER_CARDS, STOCK_MIN_HOLDERS, 'mixed'), ...upgrades(2, MIN_UPGRADED_DECKS)];
    expect(findPrecons(mixed, sets, { nonland })).toEqual([]);

    const fewUpgrades = [...holders(3, STOCK_CARDS, STOCK_MIN_HOLDERS, 'stock'), ...upgrades(3, MIN_UPGRADED_DECKS - 1)];
    expect(findPrecons(fewUpgrades, sets, { nonland })).toEqual([]);
  });

  it('takes the most-held list when a commander has two', () => {
    const second = [...STOCK_CARDS.slice(0, 18), 2000, 2001];
    const decks = [
      ...holders(1, second, STOCK_MIN_HOLDERS, 'second'),
      ...holders(1, STOCK_CARDS, STOCK_MIN_HOLDERS + 1, 'stock'),
      ...upgrades(1, MIN_UPGRADED_DECKS),
    ];
    const [precon] = findPrecons(decks, sets, { nonland });
    expect(precon?.stock.contentHash).toBe('stock');
    expect(precon?.holders).toBe(STOCK_MIN_HOLDERS + 1);
  });
});

describe('damaged copies (T132)', () => {
  const WHITE = 1;
  const BLUE = 2;
  const RED = 8;
  const COMMANDER = 1;
  const LANDS = Array.from({ length: 10 }, (_, i) => 100 + i);
  const ROCKS = Array.from({ length: 5 }, (_, i) => 200 + i);
  const LAND_SEARCH = 205;
  const RITUAL = 210;
  const WHITE_SPELLS = Array.from({ length: 50 }, (_, i) => 300 + i);
  const BLUE_SPELLS = Array.from({ length: 8 }, (_, i) => 350 + i);
  /** The only card of its mana value: nothing can take its place at equal mana value. */
  const LONE_NINE = 360;
  const BASICS = 23;
  // Cards outside the deck.
  const POOL_ONES = Array.from({ length: 10 }, (_, i) => 400 + i);
  const POOL_TWOS = Array.from({ length: 10 }, (_, i) => 410 + i);
  const POOL_THREES = Array.from({ length: 50 }, (_, i) => 420 + i);
  const POOL_ROCKS = Array.from({ length: 5 }, (_, i) => 470 + i);
  const RED_SPELL = 480;
  const BANNED_SPELL = 481;
  const POOL_LAND = 482;
  const PLAINS = 490;

  interface Spec {
    manaValue: number;
    manaCost: string;
    typeLine: string;
    colorIdentity?: number;
    legal?: boolean;
    isBasicLand?: boolean;
    producedMana?: string;
    findsMana?: string;
  }
  const specs = new Map<number, Spec>();
  const add = (ids: readonly number[], spec: Spec) => ids.forEach((id) => specs.set(id, spec));
  add([COMMANDER], { manaValue: 2, manaCost: '{W}{U}', typeLine: 'Legendary Creature — Bird', colorIdentity: WHITE | BLUE });
  add(LANDS, { manaValue: 0, manaCost: '', typeLine: 'Land', producedMana: 'C' });
  add(ROCKS, { manaValue: 2, manaCost: '{2}', typeLine: 'Artifact', producedMana: 'C' });
  add([LAND_SEARCH], { manaValue: 3, manaCost: '{2}{U}', typeLine: 'Sorcery', colorIdentity: BLUE, findsMana: 'WU' });
  add([RITUAL], { manaValue: 1, manaCost: '{U}', typeLine: 'Instant', colorIdentity: BLUE, producedMana: 'U' });
  add(WHITE_SPELLS, { manaValue: 3, manaCost: '{2}{W}', typeLine: 'Creature — Soldier', colorIdentity: WHITE });
  add(BLUE_SPELLS, { manaValue: 1, manaCost: '{U}', typeLine: 'Instant', colorIdentity: BLUE });
  add([LONE_NINE], { manaValue: 9, manaCost: '{9}', typeLine: 'Artifact' });
  add(POOL_ONES, { manaValue: 1, manaCost: '{W}', typeLine: 'Enchantment', colorIdentity: WHITE });
  add(POOL_TWOS, { manaValue: 2, manaCost: '{2}', typeLine: 'Artifact' });
  add(POOL_THREES, { manaValue: 3, manaCost: '{3}', typeLine: 'Artifact' });
  add(POOL_ROCKS, { manaValue: 2, manaCost: '{2}', typeLine: 'Artifact', producedMana: 'C' });
  add([RED_SPELL], { manaValue: 2, manaCost: '{1}{R}', typeLine: 'Sorcery', colorIdentity: RED });
  add([BANNED_SPELL], { manaValue: 2, manaCost: '{2}', typeLine: 'Artifact', legal: false });
  add([POOL_LAND], { manaValue: 0, manaCost: '', typeLine: 'Land', producedMana: 'C' });
  add([PLAINS], { manaValue: 0, manaCost: '', typeLine: 'Basic Land — Plains', colorIdentity: WHITE, isBasicLand: true });

  const data = {
    cards: new Map(
      [...specs].map(([id, s]) => [
        id,
        {
          summary: { id, manaValue: s.manaValue, manaCost: s.manaCost, typeLine: s.typeLine },
          colorIdentity: s.colorIdentity ?? 0,
          legal: s.legal ?? true,
          isBasicLand: s.isBasicLand ?? false,
        },
      ]),
    ),
    nonland: new Set([...specs].filter(([, s]) => !/\bLand\b/.test(s.typeLine)).map(([id]) => id)),
    mana: new Map(
      [...specs].map(([id, s]) => [
        id,
        { ...(s.producedMana ? { producedMana: s.producedMana } : {}), ...(s.findsMana ? { findsMana: s.findsMana } : {}) },
      ]),
    ),
  } as unknown as PreconData;

  const evalDeck = (over: Partial<EvalDeck> = {}): EvalDeck => ({
    id: 'archidekt:1',
    source: 'archidekt',
    sourceDeckId: '1',
    key: String(COMMANDER),
    commanderIds: [COMMANDER],
    identity: WHITE | BLUE,
    month: '2026-08',
    cardIds: [...LANDS, ...ROCKS, LAND_SEARCH, RITUAL, ...WHITE_SPELLS, ...BLUE_SPELLS, LONE_NINE],
    basicLands: BASICS,
    contentHash: 'deck',
    ...over,
  });
  const intact = testDeckOf(evalDeck(), data);
  const pool = damagePool(WHITE | BLUE, data);
  /** A real upgrade's size in these tests. */
  const CHANGED = 12;
  const SEED = 7;
  const curveOf = (deck: TestDeck) =>
    deck.cardIds
      .filter((id) => data.nonland.has(id))
      .map((id) => specs.get(id)?.manaValue ?? -1)
      .sort((a, b) => a - b);
  const landsOf = (deck: TestDeck) =>
    deck.cardIds.filter((id) => !data.nonland.has(id)).length + [...deck.basics.values()].reduce((a, b) => a + b, 0);
  const copyOf = (kind: (typeof DAMAGE_KINDS)[number], deck = intact, seed = SEED, changed = CHANGED) => {
    const result = damage(kind, deck, changed, pool, data, seededRandom(seed));
    if (!result.ok) throw new Error(result.reason);
    return result;
  };
  const addedTo = (copy: TestDeck) => copy.cardIds.filter((id) => !intact.cardIds.includes(id));
  const removedFrom = (copy: TestDeck) => intact.cardIds.filter((id) => !copy.cardIds.includes(id));

  it("splits a player's basics by the colours the spells ask for", () => {
    // 51 white symbols against 11 blue: 23 basics fall 19 and 4.
    expect([...intact.basics]).toEqual([
      ['W', 19],
      ['U', 4],
    ]);
    expect(illegalReason(intact, data)).toBeNull();
  });

  it('reads ramp from what a card does: rocks and land searches, not rituals or lands', () => {
    expect(isRamp(ROCKS[0]!, data)).toBe(true);
    expect(isRamp(LAND_SEARCH, data)).toBe(true);
    expect(isRamp(RITUAL, data)).toBe(false);
    expect(isRamp(LANDS[0]!, data)).toBe(false);
    expect(isRamp(WHITE_SPELLS[0]!, data)).toBe(false);
  });

  it('offers only legal spells inside the colours', () => {
    expect(pool.spells).not.toContain(RED_SPELL);
    expect(pool.spells).not.toContain(BANNED_SPELL);
    expect(pool.spells).not.toContain(POOL_LAND);
    expect(pool.spells).not.toContain(PLAINS);
    // The commander is a legal spell for other decks; a copy of its own deck never draws it (`illegalReason`: holds a card twice).
    expect(pool.plainByManaValue.get(2)).toEqual([COMMANDER, ...POOL_TWOS]);
  });

  it('random: swaps as many spells as a real upgrade changes for random legal ones', () => {
    const { deck, changed } = copyOf('random');
    expect(changed).toBe(CHANGED);
    expect(illegalReason(deck, data)).toBeNull();
    expect(removedFrom(deck)).toHaveLength(CHANGED);
    expect(removedFrom(deck).every((id) => data.nonland.has(id))).toBe(true);
    expect(addedTo(deck)).toHaveLength(CHANGED);
    expect(addedTo(deck).every((id) => pool.spells.includes(id))).toBe(true);
    expect(landsOf(deck)).toBe(landsOf(intact));
    expect(deck.basics).toEqual(intact.basics);
  });

  it('off-theme: the same number of spells, each for one of equal mana value', () => {
    const { deck, changed } = copyOf('offTheme');
    expect(changed).toBe(CHANGED);
    expect(illegalReason(deck, data)).toBeNull();
    expect(addedTo(deck)).toHaveLength(CHANGED);
    expect(curveOf(deck)).toEqual(curveOf(intact));
    // Nothing else has mana value 9, so that spell is passed over and stays.
    expect(deck.cardIds).toContain(LONE_NINE);
  });

  it('off-theme: says so when too few spells have another of their mana value', () => {
    // Every spell is asked for, and the mana-value-9 one has no stand-in.
    const all = intact.cardIds.filter((id) => data.nonland.has(id)).length;
    expect(damage('offTheme', intact, all, pool, data, seededRandom(SEED))).toEqual({
      ok: false,
      reason: 'too few spells to take their place',
    });
  });

  it('no ramp: every ramp card for a plain spell of equal mana value', () => {
    const { deck, changed } = copyOf('noRamp');
    expect(changed).toBe(ROCKS.length + 1);
    expect(illegalReason(deck, data)).toBeNull();
    expect(deck.cardIds.some((id) => isRamp(id, data))).toBe(false);
    expect(removedFrom(deck).sort((a, b) => a - b)).toEqual([...ROCKS, LAND_SEARCH]);
    expect(curveOf(deck)).toEqual(curveOf(intact));
    expect(deck.cardIds).toContain(RITUAL);
    expect(landsOf(deck)).toBe(landsOf(intact));
  });

  it('no ramp: says so for a deck without ramp', () => {
    const plain = testDeckOf(
      evalDeck({ cardIds: [...LANDS, RITUAL, ...WHITE_SPELLS, ...BLUE_SPELLS, LONE_NINE], basicLands: BASICS + 6 }),
      data,
    );
    expect(illegalReason(plain, data)).toBeNull();
    expect(damage('noRamp', plain, CHANGED, pool, data, seededRandom(SEED))).toEqual({ ok: false, reason: 'no ramp to take out' });
  });

  it('few lands: eight lands for spells', () => {
    const { deck, changed } = copyOf('fewLands');
    expect(changed).toBe(FEW_LANDS_REMOVED);
    expect(illegalReason(deck, data)).toBeNull();
    expect(landsOf(deck)).toBe(landsOf(intact) - FEW_LANDS_REMOVED);
    expect(addedTo(deck)).toHaveLength(FEW_LANDS_REMOVED);
    expect(addedTo(deck).every((id) => data.nonland.has(id))).toBe(true);
    expect(removedFrom(deck).every((id) => !data.nonland.has(id))).toBe(true);
  });

  it('few lands: says so for a deck with fewer than eight lands', () => {
    // Seven lands in all; the legal pool's spells fill the rest.
    const spells = [...WHITE_SPELLS, ...BLUE_SPELLS, ...POOL_ONES, ...POOL_TWOS, ...POOL_THREES.slice(0, 14)];
    const short = testDeckOf(evalDeck({ cardIds: [...LANDS.slice(0, 3), ...spells], basicLands: 4 }), data);
    expect(illegalReason(short, data)).toBeNull();
    expect(damage('fewLands', short, CHANGED, pool, data, seededRandom(SEED))).toEqual({
      ok: false,
      reason: `fewer than ${FEW_LANDS_REMOVED} lands`,
    });
  });

  it('wrong colours: every basic moved to the colour the spells ask for least', () => {
    const { deck, changed } = copyOf('wrongColours');
    expect([...deck.basics]).toEqual([['U', BASICS]]);
    expect(changed).toBe(19);
    expect(deck.cardIds).toEqual(intact.cardIds);
    expect(illegalReason(deck, data)).toBeNull();
  });

  it('wrong colours: says so for one colour, and for too few basics to move', () => {
    const mono: TestDeck = {
      ...intact,
      identity: WHITE,
      cardIds: intact.cardIds.filter((id) => (specs.get(id)?.colorIdentity ?? 0) !== BLUE),
    };
    const monoFull = { ...mono, basics: new Map([['W' as const, 99 - mono.cardIds.length]]) };
    expect(illegalReason(monoFull, data)).toBeNull();
    expect(damage('wrongColours', monoFull, CHANGED, pool, data, seededRandom(SEED))).toEqual({
      ok: false,
      reason: 'fewer than two colours',
    });

    const fewBasics: TestDeck = {
      ...intact,
      basics: new Map([
        ['W' as const, 3],
        ['U' as const, 20],
      ]),
    };
    expect(damage('wrongColours', fewBasics, CHANGED, pool, data, seededRandom(SEED))).toEqual({
      ok: false,
      reason: 'fewer than 4 basics of another colour',
    });
  });

  it('refuses a deck that is not a legal 100 cards, whatever the kind', () => {
    const short = testDeckOf(evalDeck({ basicLands: BASICS - 1 }), data);
    const banned = testDeckOf(evalDeck({ cardIds: [...evalDeck().cardIds.slice(1), BANNED_SPELL] }), data);
    for (const kind of DAMAGE_KINDS) {
      expect(damage(kind, short, CHANGED, pool, data, seededRandom(SEED))).toEqual({
        ok: false,
        reason: 'the deck is not a 100-card deck',
      });
      expect(damage(kind, banned, CHANGED, pool, data, seededRandom(SEED))).toEqual({
        ok: false,
        reason: 'the deck holds a card that is not Commander-legal',
      });
    }
  });

  it('draws the same copy for the same seed and another for another', () => {
    for (const kind of ['random', 'offTheme', 'noRamp', 'fewLands'] as const) {
      expect(copyOf(kind).deck).toEqual(copyOf(kind).deck);
      expect(copyOf(kind, intact, SEED + 1).deck.cardIds).not.toEqual(copyOf(kind).deck.cardIds);
    }
  });

  it('makes every kind for a deck from the run seed and the deck id', () => {
    const copies = damagedCopies(evalDeck(), { changed: CHANGED }, pool, data, SEED);
    expect([...copies.keys()]).toEqual([...DAMAGE_KINDS]);
    expect([...copies.values()].every((c) => c.ok && illegalReason(c.deck, data) === null)).toBe(true);
    expect(damagedCopies(evalDeck(), { changed: CHANGED }, pool, data, SEED)).toEqual(copies);
    const other = damagedCopies(evalDeck({ id: 'archidekt:2' }), { changed: CHANGED }, pool, data, SEED);
    expect(other.get('random')).not.toEqual(copies.get('random'));
  });
});
