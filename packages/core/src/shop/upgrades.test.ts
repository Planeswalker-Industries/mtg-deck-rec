import { describe, expect, it } from 'vitest';
import type {
  AddSuggestion,
  BuySwapSuggestion,
  CardId,
  CorpusEvidence,
  CutSuggestion,
  CardSummary,
  IsoDateTime,
  OracleId,
  SwapResult,
} from '../contract';
import { REMOVAL_ROLE_ID, SWEEPER_TAG_ID } from '../journey/coverage';
import {
  keptCards,
  pickUpgrades,
  playedUpgrades,
  upgradeSetProblem,
  upgradesThatHold,
  type PlayedUpgrade,
  type PlayedUpgradesInput,
  type UpgradeDeck,
} from './upgrades';

const AS_OF = '2026-11-15T00:00:00Z' as IsoDateTime;

const card = (id: number, name: string, usd: number | null = null): CardSummary => ({
  id: id as CardId,
  oracleId: `oracle-${id}` as OracleId,
  name,
  slug: name.toLowerCase(),
  manaValue: 2,
  manaCost: '{1}{W}',
  typeLine: 'Creature',
  colorIdentity: 'W',
  images: null,
  gameChanger: false,
  keywords: [],
  price: usd === null ? null : { usd, finish: 'nonfoil', asOf: AS_OF, source: 'scryfall' },
});

// Only what the pick reads: the card, its gain and its value score.
const buy = (c: CardSummary, gain: number): BuySwapSuggestion =>
  ({ card: c, gain, valueScore: c.price ? gain / c.price.usd : null }) as BuySwapSuggestion;

const swap = (target: CardSummary, buyList: BuySwapSuggestion[] | undefined): SwapResult =>
  ({ target, suggestions: [], ...(buyList ? { buyList } : {}) }) as unknown as SwapResult;

const weakA = card(1, 'Weak A');
const weakB = card(2, 'Weak B');
const weakC = card(3, 'Weak C');

describe('pickUpgrades', () => {
  it('keeps the best gain per target and ranks by gain', () => {
    const a = card(10, 'A', 1);
    const b = card(11, 'B', 30);
    const c = card(12, 'C', 2);
    // The buy list comes ranked by gain per dollar (a first); the pick is by gain alone.
    const picks = pickUpgrades([swap(weakA, [buy(a, 0.2), buy(b, 0.4)]), swap(weakB, [buy(c, 0.3)])], 5);
    expect(picks.map((p) => [p.card.name, p.target.name])).toEqual([
      ['B', 'Weak A'],
      ['C', 'Weak B'],
    ]);
  });

  it('never picks one card for two targets', () => {
    const x = card(20, 'X', 5);
    const y = card(21, 'Y', 5);
    const picks = pickUpgrades([swap(weakA, [buy(x, 0.5)]), swap(weakB, [buy(x, 0.6), buy(y, 0.2)])], 5);
    expect(picks.map((p) => [p.card.name, p.target.name])).toEqual([
      ['X', 'Weak A'],
      ['Y', 'Weak B'],
    ]);
  });

  it('returns nothing when no buy list has a card', () => {
    expect(pickUpgrades([], 5)).toEqual([]);
    expect(pickUpgrades([swap(weakA, []), swap(weakB, undefined)], 5)).toEqual([]);
  });

  it('cuts the list to the limit', () => {
    const results = [weakA, weakB, weakC].map((t, i) => swap(t, [buy(card(30 + i, `U${i}`, 1), 0.1 * (i + 1))]));
    expect(pickUpgrades(results, 2).map((p) => p.card.name)).toEqual(['U2', 'U1']);
  });
});

describe('playedUpgrades', () => {
  const DECKS = 100;
  const rate = (decksWith: number, over: Partial<CorpusEvidence> = {}): CorpusEvidence => ({
    scope: 'commander',
    decksWith,
    commanderDeckCount: DECKS,
    inclusionRate: decksWith / DECKS,
    synergy: 0,
    limited: false,
    ...over,
  });
  const typed = (id: number, name: string, typeLine: string, usd: number | null = 1) => ({ ...card(id, name, usd), typeLine });
  const add = (id: number, score: number, usd: number | null = 1, decksWith = 50, over: Partial<AddSuggestion> = {}): AddSuggestion =>
    ({
      card: typed(id, `In${id}`, 'Creature', usd),
      category: 'creature',
      score: { total: score },
      corpus: rate(decksWith),
      owned: null,
      ...over,
    }) as AddSuggestion;
  const cut = (id: number, decksWith = 10, typeLine = 'Creature', corpus: CorpusEvidence | null = rate(decksWith)): CutSuggestion =>
    ({ card: typed(id, `Out${id}`, typeLine), corpus }) as CutSuggestion;
  type Extra = Partial<Pick<PlayedUpgradesInput, 'deckRoles' | 'surplus' | 'keep'>>;
  const choose = (incoming: AddSuggestion[], cuts: CutSuggestion[], totalUsd?: number, limit = 5, extra: Extra = {}) =>
    playedUpgrades({ incoming, cuts, totalUsd, limit, deckRoles: {}, surplus: {}, keep: new Set(), ...extra });
  const pairs = (...args: Parameters<typeof choose>) => choose(...args).upgrades.map((p) => `${p.target.name}>${p.card.name}`);

  it('pairs only when the decks play the incoming card at least five points more', () => {
    expect(pairs([add(1, 0.9, 1, 14)], [cut(2, 10)])).toEqual([]);
    expect(pairs([add(1, 0.9, 1, 15)], [cut(2, 10)])).toEqual(['Out2>In1']);
    expect(choose([add(1, 0.9, 1, 14)], [cut(2, 10)]).gates.notPlayedMore).toBe(1);
  });

  it('reads both cards over the larger count of decks, so a new card run by a few never passes', () => {
    const newCard = add(1, 0.9, 1, 2, { corpus: rate(2, { commanderDeckCount: 3, inclusionRate: 0.667 }) });
    expect(pairs([newCard], [cut(2, 40)])).toEqual([]);
  });

  it('takes the same category first, then the weakest cut, and uses a cut once', () => {
    const cuts = [cut(10, 5, 'Sorcery'), cut(11, 6, 'Creature'), cut(12, 7, 'Instant')];
    expect(pairs([add(1, 0.9), add(2, 0.8), add(3, 0.7)], cuts)).toEqual(['Out11>In1', 'Out10>In2', 'Out12>In3']);
  });

  it('leaves out lands, Game Changers and combos over the bracket, and counts each', () => {
    const cuts = [cut(10), cut(11), cut(12), cut(13)];
    const land = add(2, 0.9, 1, 50, { card: typed(2, 'Land', 'Land'), category: 'land' });
    const changer = add(3, 0.9, 1, 50, { card: { ...typed(3, 'Changer', 'Creature'), gameChanger: true } });
    const combo = add(4, 0.9, 1, 50, { completesOverBracket: [{} as NonNullable<AddSuggestion['completesOverBracket']>[number]] });
    const result = choose([land, changer, combo], cuts);
    expect(result.upgrades).toEqual([]);
    expect(result.gates).toMatchObject({ land: 1, gameChanger: 1, comboOverBracket: 1 });
  });

  it('lets one Game Changer in where the bracket has room, and only one', () => {
    const changers = [1, 2].map((id) => add(id, 0.9, 1, 50, { card: { ...typed(id, `In${id}`, 'Creature'), gameChanger: true } }));
    const cuts = [cut(10), cut(11)];
    const gate = (allowGameChanger: () => boolean) =>
      playedUpgrades({ incoming: changers, cuts, limit: 5, deckRoles: {}, surplus: {}, keep: new Set(), allowGameChanger });
    expect(gate(() => true).upgrades.map((u) => u.card.id)).toEqual([1]);
    expect(gate(() => true).gates.gameChanger).toBe(1);
    expect(gate(() => false).upgrades).toEqual([]);
  });

  it('never takes out a combo piece', () => {
    expect(pairs([add(1, 0.9)], [cut(10), cut(11)], undefined, 5, { keep: new Set([10]) })).toEqual(['Out11>In1']);
  });

  const ramp = (id: number) => add(id, 0.9, 1, 50, { card: { ...typed(id, `In${id}`, 'Creature'), roles: ['ramp'] } });

  it('replaces a tracked role in kind, unless the deck has that role to spare', () => {
    const roles = { deckRoles: { 10: ['ramp'] } };
    expect(pairs([add(1, 0.9)], [cut(10)], undefined, 5, roles)).toEqual([]);
    expect(choose([add(1, 0.9)], [cut(10)], undefined, 5, roles).gates.role).toBe(1);
    expect(pairs([ramp(1)], [cut(10)], undefined, 5, roles)).toEqual(['Out10>In1']);
    expect(pairs([add(1, 0.9)], [cut(10)], undefined, 5, { ...roles, surplus: { ramp: 1 } })).toEqual(['Out10>In1']);
  });

  it('needs every role the outgoing card fills that the deck has none to spare of', () => {
    const both = { deckRoles: { 10: ['ramp', 'draw'] } };
    expect(pairs([ramp(1)], [cut(10)], undefined, 5, both)).toEqual([]);
    expect(pairs([ramp(1)], [cut(10)], undefined, 5, { ...both, surplus: { draw: 1 } })).toEqual(['Out10>In1']);
  });

  it('spends a spare card of a role once', () => {
    const extra = { deckRoles: { 10: ['ramp'], 11: ['ramp'] }, surplus: { ramp: 1 } };
    expect(pairs([add(1, 0.9), add(2, 0.8)], [cut(10), cut(11)], undefined, 5, extra)).toEqual(['Out10>In1']);
  });

  it('never takes a land out, or a cut with no rate from the commander', () => {
    const colors = rate(1, { scope: 'colors' });
    const limited = rate(1, { limited: true });
    const cuts = [cut(10, 1, 'Land'), cut(11, 1, 'Creature', colors), cut(12, 1, 'Creature', limited), cut(13, 1, 'Creature', null)];
    expect(pairs([add(1, 0.9)], cuts)).toEqual([]);
  });

  it('needs the incoming rate from the commander too', () => {
    expect(pairs([add(1, 0.9, 1, 50, { corpus: rate(50, { scope: 'colors' }) })], [cut(10)])).toEqual([]);
    expect(pairs([add(1, 0.9, 1, 50, { corpus: null })], [cut(10)])).toEqual([]);
  });

  const cuts = () => [cut(10), cut(11), cut(12)];

  it('takes the set with the most score within the total, not the one best card', () => {
    expect(pairs([add(1, 0.9, 9), add(2, 0.5, 5), add(3, 0.5, 5)], cuts(), 10)).toEqual(['Out11>In2', 'Out12>In3']);
  });

  it('fills an exact total without floating point pushing it over', () => {
    expect(pairs([add(1, 0.5, 0.1), add(2, 0.5, 0.2), add(3, 0.1, 0.01)], cuts(), 0.3)).toHaveLength(2);
    expect(pairs([add(1, 0.5, 10)], cuts(), 10)).toEqual(['Out10>In1']);
    expect(pairs([add(1, 0.5, 10.01)], cuts(), 10)).toEqual([]);
  });

  it('breaks a tie on score by the lower total, then by the order given', () => {
    expect(pairs([add(1, 0.5, 8), add(2, 0.5, 6)], cuts(), 10)).toEqual(['Out11>In2']);
    expect(pairs([add(1, 0.5, 6), add(2, 0.5, 6)], cuts(), 10)).toEqual(['Out10>In1']);
  });

  it('counts no unpriced card within a total, and keeps it without one', () => {
    expect(pairs([add(1, 0.9, null)], cuts(), 5)).toEqual([]);
    expect(pairs([add(1, 0.9, null)], cuts())).toEqual(['Out10>In1']);
  });

  it("carries both cards' play rates", () => {
    const [pair] = choose([add(1, 0.9, 1, 60)], [cut(10, 7)]).upgrades;
    expect(pair?.evidence.decksWith).toBe(60);
    expect(pair?.targetEvidence.decksWith).toBe(7);
  });

  it('keeps a sweeper even when the deck has removal to spare', () => {
    const tags = (id: number) => (id === 10 ? [{ id: SWEEPER_TAG_ID, slug: 'sweeper', label: 'sweeper' }] : null);
    const cuts = [cut(10, 1), cut(11, 2)];
    const keep = keptCards([], cuts, tags, {})!;
    const spare = { deckRoles: { 10: ['removal'] }, surplus: { removal: 3 } };
    expect(pairs([add(1, 0.9)], cuts, undefined, 5, spare)).toEqual(['Out10>In1']);
    expect(pairs([add(1, 0.9)], cuts, undefined, 5, { ...spare, keep })).toEqual(['Out11>In1']);
    expect(choose([add(1, 0.9)], cuts, undefined, 5, { ...spare, keep }).gates.cutKept).toBe(1);
  });

  it("keeps combo pieces, and calls nothing safe until every cut card's tags are in", () => {
    const cuts = [cut(10), cut(11)];
    expect([...keptCards([{ pieceIds: [11 as CardId] }], cuts, () => null, {})!]).toEqual([11]);
    expect(keptCards([], cuts, (id) => (id === 10 ? null : undefined), {})).toBeNull();
  });

  it('never takes out a card that fills the removal role', () => {
    expect([...keptCards([], [cut(10), cut(11)], () => null, { 10: [REMOVAL_ROLE_ID], 11: ['ramp'] })!]).toEqual([10]);
  });

  it('holds to the limit', () => {
    expect(pairs([add(1, 0.9), add(2, 0.7), add(3, 0.8)], cuts(), undefined, 2)).toEqual(['Out10>In1', 'Out11>In3']);
  });
});

describe('upgradeSetProblem', () => {
  const line = (value: number) => ({ key: 'ramp', value, target: 10 });
  const deck = (over: Partial<UpgradeDeck> = {}): UpgradeDeck => ({ estimatedBracket: 3, combos: [], roles: [line(10)], ...over });
  const combo = (minBracket: 2 | 4, alsoNeeded: string[] = []) => ({ id: 'c', minBracket, alsoNeeded });

  it('passes a deck that stays in bounds', () => {
    expect(upgradeSetProblem(3, deck(), deck({ combos: [combo(2)], roles: [line(11)] }))).toBeNull();
  });

  it('fails a deck above the asked bracket, or with a combo it forbids', () => {
    expect(upgradeSetProblem(3, deck(), deck({ estimatedBracket: 4 }))).toBe('bracket');
    expect(upgradeSetProblem(3, deck(), deck({ combos: [combo(4)] }))).toBe('combo');
    expect(upgradeSetProblem(3, deck(), deck({ combos: [combo(4, ['A creature'])] }))).toBeNull();
    expect(upgradeSetProblem(3, deck({ combos: [combo(4)] }), deck({ combos: [combo(4)] }))).toBeNull();
  });

  it('fails a role newly under its target, not one that already was', () => {
    expect(upgradeSetProblem(3, deck(), deck({ roles: [line(9)] }))).toBe('role');
    expect(upgradeSetProblem(3, deck({ roles: [line(8)] }), deck({ roles: [line(7)] }))).toBeNull();
  });
});

describe('upgradesThatHold', () => {
  const set = [0.9, 0.5, 0.7].map((score, i) => ({ score, card: card(i + 1, `C${i + 1}`) }) as PlayedUpgrade);
  const names = (list: readonly PlayedUpgrade[] | null) => list?.map((u) => u.card.name) ?? null;

  it('drops the lowest score until the set holds, one check at a time', async () => {
    let checks = 0;
    const held = await upgradesThatHold(set, async (left) => (++checks, left.length > 1 ? 'role' : null));
    expect(names(held)).toEqual(['C1']);
    expect(checks).toBe(3);
  });

  it('returns nothing when no part holds, and null when the deck cannot be read', async () => {
    expect(await upgradesThatHold(set, async () => 'bracket')).toEqual([]);
    expect(await upgradesThatHold(set, async () => undefined)).toBeNull();
  });
});
