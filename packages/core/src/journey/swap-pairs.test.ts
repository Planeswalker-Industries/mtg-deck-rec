import { describe, expect, it } from 'vitest';
import type { CardId, CardSummary, CorpusEvidence, CutSuggestion, DeckInput, SwapPairing, SwapSuggestion } from '../contract';
import { journeyReducer, startJourney } from './journey';
import { deckBeforeSwapped, PAIR_LIMITS, pairTargets, pairUp, swapStepCounts, swapStepList } from './swap-pairs';

const card = (id: number, typeLine = 'Creature') => ({ id: id as CardId, name: `Card ${id}`, typeLine, manaValue: 2 }) as CardSummary;
const rate = (decksWith: number): CorpusEvidence => ({
  scope: 'commander',
  decksWith,
  commanderDeckCount: 600,
  inclusionRate: decksWith / 600,
  synergy: 0,
  limited: false,
});
const cut = (id: number, over: Partial<CutSuggestion> = {}): CutSuggestion => ({
  card: card(id),
  cutScore: 0.5,
  reasons: [],
  severity: 'suggested',
  corpus: rate(48),
  owned: null,
  ...over,
});
const by = (id: number, decksWith: number): SwapSuggestion =>
  ({ card: card(id), corpus: rate(decksWith), owned: null, functionalTwin: false, matchedTags: [] }) as unknown as SwapSuggestion;
const pair = (id: number, ...replacements: SwapSuggestion[]): SwapPairing => ({ cut: cut(id), replacements });
const entry = (cardId: number, quantity = 1) => ({ cardId: cardId as CardId, quantity, section: 'main' as const });
const swapped = (targetId: number, replacementId: number) => ({
  targetId: targetId as CardId,
  replacementId: replacementId as CardId,
});

describe('deckBeforeSwapped', () => {
  const deck: DeckInput = { commanders: [], cards: [entry(2), entry(9)] };

  it('puts the swapped-out card back for the one that went in', () => {
    expect(deckBeforeSwapped(deck, [swapped(1, 9)]).cards).toEqual([entry(2), entry(1)]);
    expect(deck.cards).toEqual([entry(2), entry(9)]);
  });

  it('unwinds a chain newest first, and skips a swap the deck no longer holds', () => {
    expect(deckBeforeSwapped({ commanders: [], cards: [entry(3)] }, [swapped(1, 2), swapped(2, 3)]).cards).toEqual([entry(1)]);
    expect(deckBeforeSwapped(deck, [swapped(1, 7)]).cards).toEqual(deck.cards);
  });
});

describe('pairTargets', () => {
  const cuts = [cut(1), cut(2, { severity: 'mandatory' }), cut(3, { card: card(3, 'Land') }), cut(4)];
  const ids = (list: CutSuggestion[]) => list.map((c) => c.card.id);

  it('takes Swap’s suggested cuts, without one already swapped out', () => {
    expect(ids(pairTargets('swap', cuts, []))).toEqual([1, 3, 4]);
    expect(ids(pairTargets('swap', cuts, [swapped(1, 9)]))).toEqual([3, 4]);
  });

  it('takes the weakest nonlands for Upgrades, up to its limit', () => {
    expect(ids(pairTargets('upgrades', cuts, []))).toEqual([1, 2, 4]);
    const many = Array.from({ length: PAIR_LIMITS.upgrades.targets + 5 }, (_, i) => cut(i + 1));
    expect(pairTargets('upgrades', many, [])).toHaveLength(PAIR_LIMITS.upgrades.targets);
  });
});

describe('pairUp', () => {
  it('leads with a card not clearly less played, without one already swapped out', () => {
    const list = pairUp('swap', cut(1), [by(5, 0), by(6, 400), by(7, 50)], [swapped(6, 8)]);
    expect(list?.replacements.map((r) => r.card.id)).toEqual([7, 5]);
  });

  it('is nothing where no replacement can lead', () => {
    expect(pairUp('swap', cut(1), [by(5, 0)], [])).toBeNull();
    expect(pairUp('upgrades', cut(1), [by(5, 0)], [])).toBeNull();
  });
});

describe('swapStepList', () => {
  const start = startJourney({ commanders: [], cards: [entry(1), entry(2), entry(3)] });
  const ids = (list: { targets: CutSuggestion[] }) => list.targets.map((t) => t.card.id);
  const first = swapStepList(null, [pair(1, by(11, 400)), pair(2, by(12, 400))], start, new Set());

  it('leaves out what the step never deals', () => {
    expect(ids(swapStepList(null, [pair(1, by(11, 400))], start, new Set([1 as CardId])))).toEqual([]);
  });

  it('keeps every card’s place as newer answers arrive, new ones last', () => {
    const next = swapStepList(first, [pair(3, by(13, 400)), pair(2, by(14, 400))], start, new Set());
    expect(ids(next)).toEqual([1, 2, 3]);
    expect(next.replacements.has(1 as CardId)).toBe(false);
    expect(next.replacements.get(2 as CardId)?.map((r) => r.card.id)).toEqual([14]);
  });

  it('leads a first answer with the swaps it no longer names', () => {
    const state = journeyReducer(start, { type: 'swap', target: card(3), replacement: card(9) });
    expect(ids(swapStepList(null, [pair(1, by(11, 400))], state, new Set()))).toEqual([3, 1]);
  });

  it('counts decided and open cards, and no card with nothing better', () => {
    const answered = swapStepList(first, [pair(2, by(12, 400))], start, new Set());
    expect(swapStepCounts(answered, start)).toEqual({ decided: 0, open: 1 });
    const kept = journeyReducer(start, { type: 'keepInReplace', cardId: 2 as CardId });
    expect(swapStepCounts(answered, kept)).toEqual({ decided: 1, open: 0 });
    const out = journeyReducer(start, { type: 'swap', target: card(1), replacement: card(11) });
    expect(swapStepCounts(answered, out)).toEqual({ decided: 1, open: 1 });
  });
});
