import { describe, expect, it } from 'vitest';
import {
  askedBandOf,
  bandOf,
  BRACKET_BANDS,
  bracketSignals,
  COUNTED_BANDS,
  comboIndex,
  deckBracket,
  estimateBracket,
  parseBracketRules,
  type ComboFacts,
  type CorpusCombo,
} from './bracket';

// app_config.brackets as 20261006000700_bracket_rules.sql seeds it.
const RULES = parseBracketRules({
  massLandDenialTagIds: ['mld'],
  extraTurnTagIds: ['extra-turn'],
  massLandDenialFromBracket: 4,
  maxExtraTurnCards: { '1': 0, '2': 2, '3': 2 },
  extraTurnLoopResults: ['Infinite turns'],
  extraTurnLoopFromBracket: 4,
});

const ARMAGEDDON = 10;
const TIME_WARP = 20;
const TEMPORAL_MASTERY = 21;
const NEXUS_OF_FATE = 22;
const GAME_CHANGERS = new Set([30, 31, 32, 33]);
const CARDS = { massLandDenial: new Set([ARMAGEDDON]), extraTurns: new Set([TIME_WARP, TEMPORAL_MASTERY, NEXUS_OF_FATE]) };
const isGameChanger = (id: number) => GAME_CHANGERS.has(id);

const combo = (variantId: string, pieces: number[], minBracket: number, overrides: Partial<CorpusCombo> = {}): CorpusCombo => ({
  variantId,
  pieces,
  commanderPieces: [],
  minBracket,
  results: ['Infinite colorless mana'],
  contextualResults: [],
  templateNames: [],
  ...overrides,
});

const COMBOS: CorpusCombo[] = [
  combo('40-41', [40, 41], 4),
  combo('42-43', [42, 43], 3),
  combo('44-45', [44, 45], 4, { commanderPieces: [44] }),
  combo('46-47', [46, 47], 4, { templateNames: ['A creature with power 5'] }),
  combo('20-48', [20, 48], 3, { results: ['Infinite turns'] }),
];

/** `estimateDeck` as eval-holdout had it before the move, the reference the core function must match. */
function referenceEstimate(cardIds: number[], commanderIds: number[]) {
  const combosByCard = new Map<number, (ComboFacts & { commanderPieces: readonly number[] })[]>();
  for (const c of COMBOS) for (const id of c.pieces) combosByCard.set(id, [...(combosByCard.get(id) ?? []), { ...c, missing: null }]);
  const ids = new Set([...commanderIds, ...cardIds]);
  const commanders = new Set(commanderIds);
  const combos = new Map<string, ComboFacts>();
  for (const id of ids) {
    for (const c of combosByCard.get(id) ?? []) {
      if (c.pieces.every((p) => ids.has(p)) && c.commanderPieces.every((p) => commanders.has(p))) combos.set(c.variantId, c);
    }
  }
  return estimateBracket(bracketSignals([...ids], isGameChanger, CARDS, [...combos.values()], RULES), RULES);
}

const INDEX = comboIndex(COMBOS);
const estimate = (cardIds: number[], commanderIds: number[] = [1]) =>
  deckBracket(cardIds, commanderIds, INDEX, isGameChanger, CARDS, RULES);

describe('deckBracket', () => {
  it('reads a plain deck as bracket 2', () => {
    expect(estimate([2, 3, 4])).toBe(2);
  });

  it('counts Game Changers, mass land denial and extra turns', () => {
    expect(estimate([30])).toBe(3);
    expect(estimate([30, 31, 32, 33])).toBe(4);
    expect(estimate([ARMAGEDDON])).toBe(4);
    expect(estimate([TIME_WARP, TEMPORAL_MASTERY])).toBe(2);
    expect(estimate([TIME_WARP, TEMPORAL_MASTERY, NEXUS_OF_FATE])).toBe(4);
  });

  it('counts a commander as a deck card', () => {
    expect(estimate([2], [30])).toBe(3);
  });

  it('reads a combo only when the deck holds every piece', () => {
    expect(estimate([40])).toBe(2);
    expect(estimate([40, 41])).toBe(4);
    expect(estimate([42, 43])).toBe(3);
  });

  it('needs a combo’s commander pieces among the commanders', () => {
    expect(estimate([44, 45])).toBe(2);
    expect(estimate([45], [44])).toBe(4);
  });

  it('skips combos with template pieces', () => {
    expect(estimate([46, 47])).toBe(2);
  });

  it('reads an extra-turn loop as bracket 4', () => {
    expect(estimate([TIME_WARP, 48])).toBe(4);
  });

  it('matches the eval estimator on every subset of the watched cards', () => {
    const pool = [30, 31, 32, 33, ARMAGEDDON, TIME_WARP, TEMPORAL_MASTERY, NEXUS_OF_FATE, 40, 41, 42, 43, 44, 45, 46, 47, 48];
    for (let mask = 0; mask < 1 << pool.length; mask += 7) {
      const deck = pool.filter((_, i) => mask & (1 << i));
      for (const commanders of [[1], [44], [30, 44]]) {
        expect(estimate(deck, commanders), `deck ${deck.join(',')} commanders ${commanders.join(',')}`).toBe(
          referenceEstimate(deck, commanders),
        );
      }
    }
  });
});

describe('comboIndex', () => {
  it('lists each combo once under each piece, with nothing missing', () => {
    const index = comboIndex([combo('5-5-6', [5, 5, 6], 3)]);
    expect(index.get(5)).toHaveLength(1);
    expect(index.get(6)?.[0]).toMatchObject({ variantId: '5-5-6', missing: null });
  });
});

describe('bandOf', () => {
  it('puts 1–2 low, 3 mid and 4–5 high', () => {
    expect([1, 2, 3, 4, 5].map(bandOf)).toEqual(['low', 'low', 'mid', 'high', 'high']);
    expect(COUNTED_BANDS).toEqual(['low', 'mid', 'high']);
  });

  it('keeps cedh last, beside the counted bands', () => {
    expect(BRACKET_BANDS).toEqual(['low', 'mid', 'high', 'cedh']);
  });
});

describe('askedBandOf', () => {
  it('reads cedh for bracket 5 and the counted band below it', () => {
    expect([1, 2, 3, 4, 5].map(askedBandOf)).toEqual(['low', 'low', 'mid', 'high', 'cedh']);
  });
});
