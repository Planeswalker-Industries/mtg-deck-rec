import type { BracketRules } from '../formats/commander/bracket';
import { describe, expect, it } from 'vitest';
import { availability, type BuiltDeck } from '../collection/availability';
import type { CardId, CardSummary, DeckId, IsoDateTime, OracleId, RecContext, SwapSuggestion } from '../contract';
import { buyLines, type BuyLines } from '../journey/buy-for';
import {
  learnedScorer,
  learnedV2Input,
  rankAdds,
  rankCuts,
  rankSwapPool,
  rankSwaps,
  type CardPlayRates,
  type RankCard,
  type RankCorpus,
  type SwapPool,
  type SwapPoolCandidate,
  type SwapRankPool,
} from './rank';
import { pmiIndex } from './affinity';
import { comboResultWeight } from './combos';
import { rankCompanionOf } from './companion';
import {
  LEARNED_ADD_FEATURES_V2,
  LEARNED_ADD_FEATURES_V4,
  LEARNED_ADD_FEATURES_V5,
  LEARNED_GRADE_FEATURES,
  learnedAddBreakdown,
  learnedAddFeatures,
  neutralRateLogits,
  rateLogits,
  type LearnedGradeInput,
  type LearnedRanker,
} from './learned-adds';
import { TEST_CORPUS_SETTINGS, TEST_SCORING } from './test-config';
import type { ScoringConfig } from './config';

const WHITE = 1;
const COMMANDER = 100;

function card(id: number, name: string, typeLine: string, usd: number | null = 1): RankCard {
  const summary: CardSummary = {
    id: id as CardId,
    oracleId: `oracle-${id}` as OracleId,
    name,
    slug: name.toLowerCase().replace(/\W+/g, '-'),
    manaValue: 2,
    manaCost: '{1}{W}',
    typeLine,
    colorIdentity: 'W',
    images: null,
    gameChanger: false,
    keywords: [],
    price: usd === null ? null : { usd, finish: 'nonfoil', asOf: '2026-10-06T00:00:00Z' as IsoDateTime, source: 'scryfall' },
  };
  return { summary, colorIdentity: WHITE, legal: true, isBasicLand: typeLine.startsWith('Basic') };
}

/** Play rates whose score rises with `inclusion`: the commander's decks run the card that often. */
const rates = (inclusion: number): CardPlayRates => ({
  baseline: 0.05,
  baselineDeckCount: 5000,
  commanderDeckCount: 500,
  commanderRate: { inclusion, synergy: inclusion - 0.05 },
  hasExternalPrior: false,
  evidence: {
    scope: 'commander',
    decksWith: Math.round(inclusion * 500),
    commanderDeckCount: 500,
    inclusionRate: inclusion,
    synergy: inclusion - 0.05,
    limited: false,
  },
});

const corpus: RankCorpus = {
  settings: TEST_CORPUS_SETTINGS,
  confidence: 'full',
  effectiveDeckCount: 500,
  roleProfile: {},
  curveProfile: {},
  prior: null,
};

const context = (ownershipMode: 'only' | 'first' = 'only', deckCards: number[] = []): RecContext => ({
  deck: {
    commanders: [COMMANDER as CardId],
    cards: deckCards.map((id) => ({ cardId: id as CardId, quantity: 1, section: 'main' as const })),
  },
  bracket: 3,
  bracketSource: 'inferred',
  includeGameChangers: true,
  ownership: { kind: 'account' },
  ownershipMode,
});

const commander = card(COMMANDER, 'Liesa', 'Legendary Creature — Angel');
const ring = card(1, 'Sol Ring', 'Artifact', 2);
const signet = card(2, 'Orzhov Signet', 'Artifact', 0.5);
const vessel = card(3, 'Thought Vessel', 'Artifact', 0.05);
const talisman = card(4, 'Talisman of Hierarchy', 'Artifact', null);
const wilds = card(10, 'Evolving Wilds', 'Land');
const expanse = card(11, 'Terramorphic Expanse', 'Land');
const plains = card(20, 'Plains', 'Basic Land — Plains');
const twins = new Map([
  [wilds.summary.id as number, wilds.summary.id as number],
  [expanse.summary.id as number, wilds.summary.id as number],
]);
const all = [commander, ring, signet, vessel, talisman, wilds, expanse, plains];
const cards = new Map(all.map((c) => [c.summary.id as number, c]));
const playRates = new Map<number, CardPlayRates>([
  [1, rates(0.9)],
  [2, rates(0.5)],
  [3, rates(0.45)],
  [4, rates(0.95)],
  [10, rates(0.6)],
  [11, rates(0.2)],
]);
const otherDeck: BuiltDeck = {
  deck: { deckId: '00000000-0000-4000-8000-000000000001' as DeckId, code: 'abc', name: 'Other deck' },
  copies: new Map([[1, 1]]),
};

const addsWith = (owned: [number, number][], builtDecks: BuiltDeck[] = [], mode: 'only' | 'first' = 'only') =>
  rankAdds({
    context: context(mode),
    poolIds: [1, 2, 3, 4, 10, 11],
    cards,
    rates: playRates,
    roles: new Map(),
    corpus,
    roleTargets: [],
    roleTags: new Map(),
    ownedBoost: 0,
    scoring: TEST_SCORING,
    availability: availability({ owned: new Map(owned), builtDecks }, twins),
    standIns: cards,
    limitPerCategory: 10,
  });

describe('rankAdds pair gate (T146)', () => {
  const bandedCorpus: RankCorpus = { ...corpus, bandDeckCounts: [300, 150, 50, 50] };
  const lowBand: CardPlayRates = { ...rates(0.2), bandDecksWith: [100, 0, 0, 0] };
  const higherBands: CardPlayRates = { ...rates(0.2), bandDecksWith: [0, 0, 5, 20] };
  const anchors = new Map([
    [1, higherBands],
    [10, lowBand],
  ]);
  const pairs = pmiIndex([
    [1, 2, 20],
    [1, 3, 5],
    [10, 3, 20],
  ]);
  const emptyPairs = pmiIndex([]);
  const scoreByAffinity = {
    ...TEST_SCORING,
    weights: { ...TEST_SCORING.weights, add: { ...TEST_SCORING.weights.add, corpus: 0, role: 0, deck: 1 } },
  };
  const adds = (source: 'own' | 'global', overrides: Partial<Parameters<typeof rankAdds>[0]> = {}) =>
    rankAdds({
      context: { ...context('first', [1, 10]), ownership: null },
      poolIds: [3],
      cards,
      rates: new Map([
        [2, lowBand],
        [3, higherBands],
      ]),
      deckRates: anchors,
      roles: new Map(),
      corpus: bandedCorpus,
      roleTargets: [],
      roleTags: new Map(),
      ownedBoost: 0,
      scoring: { ...scoreByAffinity, affinity: { ...scoreByAffinity.affinity, addPairGatePlayedMin: 0.1 } },
      availability: null,
      affinity: {
        lifts: { own: source === 'own' ? pairs : emptyPairs, global: source === 'global' ? pairs : emptyPairs },
        weights: new Map([
          [1, { rate: 0.2, keyDecks: 50 }],
          [10, { rate: 0.2, keyDecks: 50 }],
        ]),
        neighbours: [2],
      },
      limitPerCategory: 10,
      ...overrides,
    }).groups.flatMap((group) => group.suggestions);

  it.each(['own', 'global'] as const)('gates both endpoints of %s pairs at the asked band and higher', (source) => {
    const suggestions = adds(source);
    expect(suggestions.map((s) => s.card.id)).toEqual([3, 2]);
    expect(suggestions[0]?.pairedWith).toEqual([1]);
    expect(suggestions[0]?.score.components.deck).toBeGreaterThan(0);
    expect(suggestions[1]?.pairedWith).toBeUndefined();
    expect(suggestions[1]?.score.components.deck).toBe(0);
  });

  it('keeps ungated scores when the threshold or deck rates are absent', () => {
    const ungated = adds('own', { scoring: scoreByAffinity });
    expect(ungated.find((s) => s.card.id === 2)?.pairedWith).toEqual([1]);
    expect(ungated.find((s) => s.card.id === 3)?.pairedWith).toEqual([10, 1]);
    expect(adds('own', { deckRates: null })).toEqual(ungated);
  });

  it('uses all-bracket rates for sparse bands and skips the gate for thin commanders', () => {
    const ungated = adds('global', { scoring: scoreByAffinity });
    const sparseBands: RankCorpus = { ...bandedCorpus, bandDeckCounts: [470, 10, 10, 10] };
    expect(adds('global', { corpus: sparseBands })).toEqual(ungated);
    expect(adds('global', { corpus: { ...bandedCorpus, effectiveDeckCount: 10 } }).map((s) => s.pairedWith)).toEqual(
      ungated.map((s) => s.pairedWith),
    );
  });
});

describe('rankAdds with a collection (T059)', () => {
  it("suggests only what the collection supplies in 'only' mode, and lists better unowned cards to buy", () => {
    const { groups, buyList } = addsWith([[2, 1]]);
    expect(groups.flatMap((g) => g.suggestions.map((s) => s.card.name))).toEqual(['Orzhov Signet']);
    // Sol Ring and Talisman beat the Signet by more than the margin, Thought Vessel doesn't. Nothing owned is a land, so
    // both lands gain their whole score at $1 and lead on value. Talisman has no price, so it comes last.
    expect(buyList?.map((s) => s.card.name)).toEqual(['Evolving Wilds', 'Terramorphic Expanse', 'Sol Ring', 'Talisman of Hierarchy']);
  });

  it('ranks the buy list by gain per dollar, cards without a price last', () => {
    const { buyList } = addsWith([[2, 1]]);
    const [wildsEntry, , ringEntry, talismanEntry] = buyList ?? [];
    // A land group with nothing owned compares against 0, so its whole score is the gain.
    expect(wildsEntry?.gain).toBeCloseTo(wildsEntry?.score.total ?? NaN, 3);
    expect(ringEntry?.valueScore).toBeCloseTo((ringEntry?.gain ?? 0) / 2, 3);
    expect(talismanEntry?.valueScore).toBeNull();
  });

  it('suggests a card held by a built deck, tagged with that deck', () => {
    const { groups, buyList } = addsWith([[1, 1]], [otherDeck]);
    const ring = groups.flatMap((g) => g.suggestions).find((s) => s.card.name === 'Sol Ring');
    expect(ring?.conflicts).toEqual([otherDeck.deck]);
    expect(buyList?.some((s) => s.card.name === 'Sol Ring')).toBe(false);
  });

  it('shows an owned twin standing in for the more played card, once', () => {
    const { groups } = addsWith([[11, 1]]);
    const lands = groups.find((g) => g.category === 'land')?.suggestions ?? [];
    expect(lands.map((s) => s.card.name)).toEqual(['Terramorphic Expanse']);
    expect(lands[0]?.owned).toEqual({ quantity: 1, standsInFor: { id: 10, name: 'Evolving Wilds' } });
    // Scored as Evolving Wilds, the name decks play.
    expect(lands[0]?.corpus?.inclusionRate).toBe(0.6);
  });

  it('never offers the owned twin the deck already holds as a stand-in', () => {
    // The deck runs the only Terramorphic Expanse; Evolving Wilds can't be offered as that same copy.
    const adds = rankAdds({
      context: context('first', [11]),
      poolIds: [1, 2, 3, 4, 10],
      cards,
      rates: playRates,
      roles: new Map(),
      corpus,
      roleTargets: [],
      roleTags: new Map(),
      ownedBoost: 0,
      scoring: TEST_SCORING,
      availability: availability({ owned: new Map([[11, 1]]), builtDecks: [] }, twins),
      standIns: cards,
      limitPerCategory: 10,
    });
    expect(adds.groups.flatMap((g) => g.suggestions.map((s) => s.card.name))).not.toContain('Terramorphic Expanse');
  });

  it("keeps every card and no buy list in 'first' mode", () => {
    const { groups, buyList } = addsWith([[2, 1]], [], 'first');
    expect(groups.flatMap((g) => g.suggestions)).toHaveLength(6);
    expect(buyList).toBeUndefined();
  });
});

describe('rankAdds staple tiebreak (T083)', () => {
  // Two artifacts the commander's decks never run, so they score the same: only their staple scores tell them apart.
  const unplayed = new Map<number, CardPlayRates>([
    [2, rates(0)],
    [3, rates(0)],
  ]);
  const staples = new Map([
    [2, 0.06],
    [3, 0.76],
  ]);
  const adds = (withStaples: boolean) =>
    rankAdds({
      context: { ...context('first'), ownership: null },
      poolIds: [2, 3],
      cards,
      rates: unplayed,
      roles: new Map(),
      corpus,
      roleTargets: [],
      roleTags: new Map(),
      ownedBoost: 0,
      scoring: TEST_SCORING,
      availability: null,
      staples: withStaples ? staples : null,
      limitPerCategory: 10,
    }).groups.flatMap((g) => g.suggestions);

  it('breaks a tie on the wider staple without moving the score', () => {
    const ranked = adds(true);
    expect(new Set(ranked.map((s) => s.score.total)).size).toBe(1);
    expect(ranked.map((s) => s.card.name)).toEqual(['Thought Vessel', 'Orzhov Signet']);
    expect(ranked.map((s) => s.score.components.staple)).toEqual([0.76, 0.06]);
  });

  it('keeps the pool order without staple scores', () => {
    expect(adds(false).map((s) => s.card.name)).toEqual(['Orzhov Signet', 'Thought Vessel']);
  });
});

describe('rankAdds with a learned ranker v2 (T114)', () => {
  const dims = LEARNED_ADD_FEATURES_V2.length;
  const weights = new Array<number>(dims).fill(0);
  weights[LEARNED_ADD_FEATURES_V2.indexOf('commander rate (logit)')] = 1;
  weights[LEARNED_ADD_FEATURES_V2.indexOf('game changer × bracket')] = 1;
  const learned: LearnedRanker = {
    version: 2,
    features: [...LEARNED_ADD_FEATURES_V2],
    weights,
    mean: new Array<number>(dims).fill(0),
    scale: new Array<number>(dims).fill(1),
    calibration: { slope: 1, intercept: 0 },
    params: { tiltPriorDecks: 100, commanderBandPriorDecks: 20, newCardMonths: 6 },
    fittedOn: 'test',
  };
  // The Signet is a Game Changer here, played a little less than the Vessel.
  const gcSignet: RankCard = { ...signet, summary: { ...signet.summary, gameChanger: true } };
  const v2Cards = new Map([...cards, [2, gcSignet]]);
  const v2Rates = new Map<number, CardPlayRates>([
    [2, rates(0.4)],
    [3, rates(0.45)],
  ]);
  const adds = (bracket: RecContext['bracket'], month: string | null = '2026-12') =>
    rankAdds({
      context: { ...context('first'), bracket, ownership: null },
      poolIds: [2, 3],
      cards: v2Cards,
      rates: v2Rates,
      roles: new Map(),
      corpus,
      roleTargets: [],
      roleTags: new Map(),
      ownedBoost: 0,
      scoring: { ...TEST_SCORING, learned },
      availability: null,
      month,
      limitPerCategory: 10,
    }).groups.flatMap((g) => g.suggestions.map((s) => s.card.name));

  it('ranks by the bracket asked for', () => {
    expect(adds(2)).toEqual(['Thought Vessel', 'Orzhov Signet']);
    expect(adds(5)).toEqual(['Orzhov Signet', 'Thought Vessel']);
  });

  it('needs the current month', () => {
    expect(() => adds(3, null)).toThrow(/month/);
  });
});

describe('the card grade in a learned ranker v5 (T131)', () => {
  const dims = LEARNED_ADD_FEATURES_V5.length;
  // Every column weighted, each differently, so a column read from the wrong input would move the score.
  const weights = Array.from({ length: dims }, (_, j) => (j % 3 === 0 ? 1 : -0.5) / (j + 1));
  const learned: LearnedRanker = {
    version: 5,
    features: [...LEARNED_ADD_FEATURES_V5],
    weights,
    mean: Array.from({ length: dims }, (_, j) => j / 10),
    scale: Array.from({ length: dims }, (_, j) => 1 + j / 7),
    calibration: { slope: 1.3, intercept: -0.2 },
    params: { tiltPriorDecks: 100, commanderBandPriorDecks: 20, newCardMonths: 6, bandMatched: true },
    fittedOn: 'test',
  };
  const MONTH = '2026-12';
  const pool = [ring, signet, vessel];
  const poolRates = new Map(pool.map((c, i) => [c.summary.id as number, rates(0.1 + i / 5)]));
  const cards = new Map(pool.map((c) => [c.summary.id as number, c]));
  /** A card's grade inputs as the fit reads them for this commander: distinct per card and per column. */
  const gradeOf = (cardId: number): LearnedGradeInput => {
    const values = LEARNED_GRADE_FEATURES.map((_, i) => (cardId + 1) * (i + 2) * 0.01);
    return {
      efficiencyBest: values[0]!,
      efficiencyMean: values[1]!,
      jobShare: values[2]!,
      jobsAtOnce: values[3]!,
      noJob: values[4]!,
      logPrice: values[5]!,
      noPrice: values[6]!,
      commanderTagProfile: values[7]!,
      commanderTagsCosine: values[8]!,
      untagged: values[9]!,
      commanderTribe: values[10]!,
      namesCommanderTribe: values[11]!,
      commanderKeywords: values[12]!,
      similarRateLogit: values[13]!,
      similarTags: values[14]!,
    };
  };
  const scorer = (grade: ((cardId: number) => LearnedGradeInput) | null) =>
    learnedScorer(
      learned,
      pool.map((c) => ({ cardId: c.summary.id as number, rates: poolRates.get(c.summary.id as number) ?? null })),
      cards,
      corpus,
      null,
      { bracket: 3, month: MONTH, grade },
    );

  it('needs the grade inputs', () => {
    expect(() => scorer(null)).toThrow(/grade/);
  });

  it("scores a card on the same columns the fit computed for it under the commander: Build's and the fit's are equal", () => {
    const score = scorer(gradeOf)!;
    const neutral = neutralRateLogits(pool.flatMap((c) => [rateLogits(poolRates.get(c.summary.id as number)!)!]));
    for (const c of pool) {
      const id = c.summary.id as number;
      const r = poolRates.get(id)!;
      // As the fit builds a candidate's row (`eval-ranker.ts`): the same v2 inputs, the same grade inputs.
      const fitted = learnedAddFeatures(
        {
          rates: rateLogits(r),
          neutral,
          effectiveDeckCount: corpus.effectiveDeckCount,
          affinity: 0.3,
          staple: 0,
          manaValue: c.summary.manaValue,
          typeLine: c.summary.typeLine,
          v2: learnedV2Input(c, r, corpus, { bracket: 3, month: MONTH }),
          grade: gradeOf(id),
        },
        learned,
      );
      expect(LEARNED_GRADE_FEATURES.map((_, i) => fitted[LEARNED_ADD_FEATURES_V2.length + i])).toEqual(
        LEARNED_GRADE_FEATURES.map((f) => gradeOf(id)[GRADE_KEYS[f]]),
      );
      expect(score(id, 0.3)).toEqual(learnedAddBreakdown(fitted, learned, null));
    }
  });

  it('ranks by the grade: a row weighting price alone orders the cards by the price the inputs give', () => {
    const priceOnly: LearnedRanker = {
      ...learned,
      weights: LEARNED_ADD_FEATURES_V5.map((f) => (f === 'price (log)' ? 1 : 0)),
      mean: new Array<number>(dims).fill(0),
      scale: new Array<number>(dims).fill(1),
    };
    const order = (logPrice: (cardId: number) => number) => {
      const score = learnedScorer(
        priceOnly,
        pool.map((c) => ({ cardId: c.summary.id as number, rates: null })),
        cards,
        corpus,
        null,
        { bracket: 3, month: MONTH, grade: (id) => ({ ...gradeOf(id), logPrice: logPrice(id) }) },
      )!;
      return pool.map((c) => c.summary.id as number).sort((a, b) => score(b, null)!.total - score(a, null)!.total);
    };
    expect(order((id) => id)).toEqual([3, 2, 1]);
    expect(order((id) => -id)).toEqual([1, 2, 3]);
  });
});

/** Each grade column's input, as `learned-adds.ts` maps them. */
const GRADE_KEYS: Record<(typeof LEARNED_GRADE_FEATURES)[number], keyof LearnedGradeInput> = {
  'efficiency, best job': 'efficiencyBest',
  'efficiency, mean over jobs': 'efficiencyMean',
  'job share at its mana value': 'jobShare',
  'separate jobs (log)': 'jobsAtOnce',
  'no job': 'noJob',
  'price (log)': 'logPrice',
  'no price': 'noPrice',
  'commander tag profile': 'commanderTagProfile',
  'commander tags cosine': 'commanderTagsCosine',
  untagged: 'untagged',
  'commander tribe': 'commanderTribe',
  'names commander tribe': 'namesCommanderTribe',
  'commander keywords': 'commanderKeywords',
  'similar commanders rate (logit)': 'similarRateLogit',
  'similar commanders tags': 'similarTags',
};

describe('deck suggestions with a learned ranker v4 (T125)', () => {
  const dims = LEARNED_ADD_FEATURES_V4.length;
  const weights = new Array<number>(dims).fill(0);
  weights[LEARNED_ADD_FEATURES_V4.indexOf('ease')] = 1;
  const learned: LearnedRanker = {
    version: 4,
    features: [...LEARNED_ADD_FEATURES_V4],
    weights,
    mean: new Array<number>(dims).fill(0),
    scale: new Array<number>(dims).fill(1),
    calibration: { slope: 1, intercept: 0 },
    params: { tiltPriorDecks: 100, commanderBandPriorDecks: 20, newCardMonths: 6 },
    ease: { ridgeShare: 0.25, maxItems: 1000, minSupport: 2, minDecks: 20 },
    fittedOn: 'test',
  };
  const adds = (favoured: number | null) =>
    rankAdds({
      context: { ...context('first'), bracket: 3, ownership: null },
      poolIds: [2, 3],
      cards,
      rates: new Map([
        [2, rates(0.4)],
        [3, rates(0.4)],
      ]),
      roles: new Map(),
      corpus,
      roleTargets: [],
      roleTags: new Map(),
      ownedBoost: 0,
      scoring: { ...TEST_SCORING, learned },
      availability: null,
      month: '2026-12',
      ...(favoured === null ? {} : { ease: { input: (id: number) => ({ own: id === favoured ? 1 : -1, colour: 0 }) } }),
      limitPerCategory: 10,
    }).groups.flatMap((g) => g.suggestions.map((s) => s.card.name));

  it("ranks by the deck's EASE scores", () => {
    expect(adds(2)).toEqual(['Orzhov Signet', 'Thought Vessel']);
    expect(adds(3)).toEqual(['Thought Vessel', 'Orzhov Signet']);
  });

  it('needs the EASE inputs', () => {
    expect(() => adds(null)).toThrow(/EASE/);
  });

  it('ranks Swap by EASE within each rung and leaves excluded cards out of its neutral pool', () => {
    const target = card(30, 'Mind Stone', 'Artifact');
    const pool: SwapPool = {
      target,
      corpus,
      candidates: [ring, signet, vessel, talisman].map((candidate) => ({
        cardId: candidate.summary.id,
        card: candidate,
        tagSimilarity: 0.9,
        stapleScore: 0,
        functionalTwin: false,
        matchedTags: [],
        rates: null,
        match: candidate === talisman ? 'role' : 'tags',
      })),
    };
    const result = rankSwaps(pool, {
      context: { ...context('only', [30]), ownership: null },
      limit: 5,
      ownedBoost: 0,
      scoring: TEST_SCORING,
      learned,
      month: '2026-12',
      excluded: new Set([ring.summary.id]),
      easeFor: (ids) => {
        expect(ids).toEqual([signet.summary.id, vessel.summary.id, talisman.summary.id]);
        const scores = new Map([
          [signet.summary.id as number, -1],
          [vessel.summary.id as number, 1],
          [talisman.summary.id as number, 2],
        ]);
        return { input: (id) => ({ own: scores.get(id) ?? 0, colour: 0 }) };
      },
    });
    expect(result.suggestions.map(({ card, match }) => [card.id, match])).toEqual([
      [vessel.summary.id, 'tags'],
      [signet.summary.id, 'tags'],
      [talisman.summary.id, 'role'],
    ]);
    expect(result.suggestions[0]?.score.components.deck).toBeGreaterThan(0);
  });

  it("keeps Swap's lands in the blend's places and reorders only the nonlands it scores", () => {
    const target = card(30, 'Mind Stone', 'Artifact');
    const highLand = card(41, 'Myriad Landscape', 'Land');
    const lowLand = card(42, 'Ash Barrens', 'Land');
    // Blend order by tag similarity: high land, signet, low land, vessel. The ranker prefers the vessel.
    const similarity = new Map<RankCard, number>([
      [highLand, 1],
      [signet, 0.8],
      [lowLand, 0.6],
      [vessel, 0.4],
    ]);
    const result = rankSwaps(
      {
        target,
        corpus,
        candidates: [...similarity].map(([candidate, tagSimilarity]) => ({
          cardId: candidate.summary.id,
          card: candidate,
          tagSimilarity,
          stapleScore: 0,
          functionalTwin: false,
          matchedTags: [],
          rates: null,
          match: 'tags' as const,
        })),
      },
      {
        context: { ...context('first', [30]), ownership: null },
        limit: 5,
        ownedBoost: 0,
        scoring: TEST_SCORING,
        learned,
        month: '2026-12',
        easeFor: () => ({ input: (id) => ({ own: id === vessel.summary.id ? 3 : -3, colour: 0 }) }),
      },
    );
    expect(result.suggestions.map(({ card }) => card.name)).toEqual(['Myriad Landscape', 'Thought Vessel', 'Ash Barrens', 'Orzhov Signet']);
  });

  it.each(['first', 'only'] as const)("keeps a Swap land's place when an owned twin shows as another candidate (%s)", (mode) => {
    const target = card(30, 'Mind Stone', 'Artifact');
    const original = card(61, 'Prized Amalgam', 'Artifact');
    const reprint = card(62, 'Prized Amalgam Reprint', 'Artifact');
    const land = card(63, 'Myriad Landscape', 'Land');
    const favoured = card(64, 'Thought Vessel', 'Artifact');
    const pool = [original, reprint, land, favoured];
    // Blend order 61, 62 (shown as its owned twin 61), 63, 64: once shown, the land is second.
    const similarity = [1, 0.8, 0.6, 0.4];
    const standIns = new Map(pool.map((c) => [c.summary.id as number, c]));
    const result = rankSwaps(
      {
        target,
        corpus,
        candidates: pool.map((candidate, i) => ({
          cardId: candidate.summary.id,
          card: candidate,
          tagSimilarity: similarity[i]!,
          stapleScore: 0,
          functionalTwin: false,
          matchedTags: [],
          rates: null,
          match: 'tags' as const,
        })),
      },
      {
        context: context(mode, [30]),
        limit: 5,
        ownedBoost: 0,
        scoring: TEST_SCORING,
        availability: availability(
          {
            owned: new Map([
              [61, 1],
              [63, 1],
              [64, 1],
            ]),
            builtDecks: [],
          },
          new Map([
            [61, 61],
            [62, 61],
          ]),
        ),
        standIns,
        learned,
        month: '2026-12',
        easeFor: () => ({ input: (id) => ({ own: id === favoured.summary.id ? 3 : -id, colour: 0 }) }),
      },
    );
    expect(result.suggestions.map(({ card }) => card.id)).toEqual([64, 63, 61]);
  });
});

describe('rankCuts with a collection (T059)', () => {
  it('never calls a basic land or a card an owned twin covers unowned', () => {
    const result = rankCuts({
      context: context('only', [20, 10, 3]),
      cards,
      rates: new Map([[3, rates(0.01)]]),
      roles: new Map(),
      corpus,
      roleTargets: [],
      scoring: TEST_SCORING,
      availability: availability({ owned: new Map([[11, 1]]), builtDecks: [] }, twins),
      limit: 10,
    });
    const reasons = new Map(result.suggestions.map((s) => [s.card.name, s.reasons]));
    expect(reasons.get('Thought Vessel')).toContain('NOT_OWNED');
    expect(reasons.get('Plains') ?? []).not.toContain('NOT_OWNED');
    expect(reasons.get('Evolving Wilds') ?? []).not.toContain('NOT_OWNED');
  });
});

const EVERY_DECK_RULES: BracketRules = {
  massLandDenialTagIds: [],
  extraTurnTagIds: [],
  massLandDenialFromBracket: 4,
  maxExtraTurnCards: {},
  extraTurnLoopResults: [],
  extraTurnLoopFromBracket: 4,
  gameChangerLimits: {},
  categoryLimits: {},
};

describe('cards every deck runs (`BracketCards.everyDeck`)', () => {
  // Thought Vessel stands in for Sol Ring: a card the ranking has every reason to cut.
  const cuts = (everyDeck: number[], over: Partial<Parameters<typeof rankCuts>[0]> = {}) =>
    rankCuts({
      context: context('first', [20, 10, 3]),
      cards,
      rates: new Map([[3, rates(0.01)]]),
      roles: new Map(),
      corpus,
      roleTargets: [],
      scoring: TEST_SCORING,
      availability: null,
      bracketFacts: { rules: EVERY_DECK_RULES, cards: { massLandDenial: new Set(), extraTurns: new Set(), everyDeck }, combos: [] },
      limit: 10,
      ...over,
    }).suggestions.map((s) => s.card.id as number);

  it('are never offered to come out, however little the ranking thinks of them', () => {
    expect(cuts([])).toContain(3);
    expect(cuts([3])).not.toContain(3);
    // Nor as a severe misfit, which is mandatory for any other card: Krenko's decks rarely run Command Tower.
    const severe = { corpus: { ...corpus, settings: { ...corpus.settings, severeSynergyScore: 1 } } };
    expect(cuts([], severe)).toContain(3);
    expect(cuts([3], severe)).not.toContain(3);
  });

  it('still come out when no deck under these commanders may hold them', () => {
    const illegal = new Map(cards).set(3, { ...cards.get(3)!, legal: false });
    expect(cuts([3], { cards: illegal })).toContain(3);
  });
});

describe('rankSwaps with a collection (T059)', () => {
  const candidate = (c: RankCard, tagSimilarity: number) => ({
    cardId: c.summary.id as number,
    card: c,
    tagSimilarity,
    stapleScore: 0.5,
    functionalTwin: false,
    matchedTags: [],
    rates: playRates.get(c.summary.id) ?? null,
  });
  const target = card(30, 'Mind Stone', 'Artifact');
  // Sol Ring does the target's job far better than Thought Vessel; Orzhov Signet a little better.
  const similarity = new Map([
    [1, 0.9],
    [2, 0.45],
    [3, 0.4],
  ]);
  const pool = (candidates: RankCard[]): SwapPool => ({
    target,
    corpus,
    candidates: candidates.map((c) => candidate(c, similarity.get(c.summary.id) ?? 0.5)),
  });

  it("ranks the collection's replacements and lists better unowned ones to buy", () => {
    const result = rankSwaps(pool([vessel]), {
      context: context('only', [30]),
      limit: 5,
      ownedBoost: 0,
      scoring: TEST_SCORING,
      availability: availability({ owned: new Map([[3, 1]]), builtDecks: [] }, twins),
      buyPool: pool([ring, signet, vessel]),
    });
    expect(result.suggestions.map((s) => s.card.name)).toEqual(['Thought Vessel']);
    expect(result.suggestions[0]?.costDelta.basis).toBe('owned_replacement');
    expect(result.buyList?.map((s) => s.card.name)).toEqual(['Sol Ring']);
    expect(result.buyList?.[0]?.gain).toBeGreaterThanOrEqual(TEST_SCORING.collection.buyMargin);
  });

  it('ranks a pool read without what only a screen shows the same way', () => {
    const lean = ({ summary: s, colorIdentity, isBasicLand }: RankCard) => ({
      summary: {
        id: s.id,
        name: s.name,
        typeLine: s.typeLine,
        manaValue: s.manaValue,
        manaCost: s.manaCost,
        keywords: s.keywords,
        gameChanger: s.gameChanger,
        price: s.price,
      },
      colorIdentity,
      isBasicLand,
    });
    const leanPool = ({ target: t, corpus: c, candidates }: SwapPool): SwapRankPool => ({
      target: lean(t),
      corpus: c,
      candidates: candidates.map(({ matchedTags: _, roles: __, ...rest }) => ({ ...rest, card: lean(rest.card) })),
    });
    const everyone = pool([ring, signet, vessel]);
    const options = {
      context: context('only', [30]),
      limit: 5,
      ownedBoost: 0,
      scoring: TEST_SCORING,
      availability: availability({ owned: new Map([[3, 1]]), builtDecks: [] }, twins),
    };
    const whole = rankSwaps(pool([vessel]), { ...options, buyPool: everyone });
    const ranked = rankSwapPool(leanPool(pool([vessel])), { ...options, buyPool: leanPool(everyone) });
    const read = (s: Pick<SwapSuggestion, 'score' | 'costDelta' | 'owned' | 'match'> & { card: { id: number } }) =>
      [s.card.id, s.score, s.costDelta, s.owned, s.match] as const;
    expect(ranked.suggestions.map(read)).toEqual(whole.suggestions.map(read));
    expect(ranked.buyList?.map(read)).toEqual(whole.buyList?.map(read));
    expect(ranked.suggestions.map((s) => s.candidate.cardId)).toEqual([vessel.summary.id]);
  });

  it('says nothing owned fits when the collection supplies no replacement', () => {
    const result = rankSwaps(pool([]), {
      context: context('only', [30]),
      limit: 5,
      ownedBoost: 0,
      scoring: TEST_SCORING,
      availability: availability({ owned: new Map(), builtDecks: [] }, twins),
      buyPool: pool([ring]),
    });
    expect(result.emptyReason).toBe('NOTHING_OWNED_FITS');
    expect(result.buyList?.map((s) => s.card.name)).toEqual(['Sol Ring']);
  });

  it('keeps the buy list on the tags rung (T088)', () => {
    const owned: SwapPoolCandidate = { ...candidate(vessel, 0), match: 'role' };
    const buy: SwapPool = { target, corpus, candidates: [candidate(ring, 0.9), { ...candidate(talisman, 0), match: 'role' }] };
    const result = rankSwaps(
      { target, corpus, candidates: [owned] },
      {
        context: context('only', [30]),
        limit: 5,
        ownedBoost: 0,
        scoring: { ...TEST_SCORING, collection: { ...TEST_SCORING.collection, buyMargin: 0 } },
        availability: availability({ owned: new Map([[3, 1]]), builtDecks: [] }, twins),
        buyPool: buy,
      },
    );
    expect(result.suggestions.map((s) => [s.card.name, s.match])).toEqual([['Thought Vessel', 'role']]);
    expect((result.buyList ?? []).every((s) => s.match === 'tags')).toBe(true);
    expect(result.buyList?.map((s) => s.card.name)).not.toContain('Talisman of Hierarchy');
  });
});

describe('rankSwaps ladder (T088)', () => {
  const target = card(30, 'Mind Stone', 'Artifact');
  const fellwar = card(5, 'Fellwar Stone', 'Artifact');
  const marble = card(6, 'Marble Diamond', 'Artifact');
  const candidate = (
    c: RankCard,
    match?: 'tags' | 'role' | 'slot',
    tagSimilarity = match === 'role' || match === 'slot' ? 0 : 0.6,
  ): SwapPoolCandidate => ({
    cardId: c.summary.id,
    card: c,
    tagSimilarity,
    stapleScore: 0.5,
    functionalTwin: false,
    matchedTags: [],
    rates: playRates.get(c.summary.id) ?? null,
    ...(match ? { match } : {}),
  });
  const run = (candidates: SwapPoolCandidate[]) =>
    rankSwaps(
      { target, corpus, candidates },
      { context: { ...context('only', [30]), ownership: null }, limit: 20, ownedBoost: 0, scoring: TEST_SCORING },
    );
  const rungs = (candidates: SwapPoolCandidate[]) => run(candidates).suggestions.map((s) => s.match);

  it('leaves the lower rungs out when the tags rung has enough', () => {
    const tagsOnly = run([candidate(ring, 'tags'), candidate(signet, 'tags'), candidate(vessel, 'tags')]);
    const withLower = run([
      candidate(ring, 'tags'),
      candidate(signet, 'tags'),
      candidate(vessel, 'tags'),
      candidate(talisman, 'role'),
      candidate(fellwar, 'slot'),
    ]);
    expect(withLower.suggestions.map((s) => s.match)).toEqual(['tags', 'tags', 'tags']);
    // Same cards, same order, same scores as a pool with no lower rung at all.
    expect(withLower.suggestions).toEqual(tagsOnly.suggestions);
  });

  it('adds the role rung after a short tags rung, and the slot rung only if still short', () => {
    expect(rungs([candidate(ring, 'tags'), candidate(talisman, 'role'), candidate(fellwar, 'role'), candidate(marble, 'slot')])).toEqual([
      'tags',
      'role',
      'role',
    ]);
    expect(rungs([candidate(ring, 'tags'), candidate(talisman, 'role'), candidate(marble, 'slot')])).toEqual(['tags', 'role', 'slot']);
    expect(rungs([candidate(marble, 'slot')])).toEqual(['slot']);
  });

  it('keeps a higher rung first whatever the scores', () => {
    // Thought Vessel (played in 45%) is on the tags rung; Talisman (95%) on the role rung scores higher and still follows.
    const result = run([candidate(talisman, 'role'), candidate(vessel, 'tags', 0.3)]);
    expect(result.suggestions.map((s) => s.card.name)).toEqual(['Thought Vessel', 'Talisman of Hierarchy']);
  });

  it('scores a lower rung without the tag component', () => {
    const [s] = run([candidate(talisman, 'role')]).suggestions;
    expect(s?.score.components.tag).toBeNull();
    expect(s?.score.effectiveWeights.tag).toBe(0);
    expect(s?.score.total).toBeGreaterThan(0);
  });

  it('reads a candidate with no rung as the tags rung, floor applied', () => {
    expect(rungs([candidate(ring, undefined, 0.6)])).toEqual(['tags']);
    expect(run([candidate(ring, undefined, 0.1)]).suggestions).toHaveLength(0);
    // The floor is the tags rung's alone.
    expect(rungs([candidate(ring, 'slot', 0)])).toEqual(['slot']);
  });

  it('never says the target has no tags', () => {
    expect(run([]).emptyReason).toBe('NO_CANDIDATES');
  });
});

describe('bracket rules and combos (T060)', () => {
  const rules = {
    massLandDenialTagIds: [],
    extraTurnTagIds: [],
    massLandDenialFromBracket: 4,
    maxExtraTurnCards: { '1': 0, '2': 2, '3': 2 },
    extraTurnLoopResults: ['Infinite turns'],
    extraTurnLoopFromBracket: 4,
    gameChangerLimits: { '1': 0, '2': 0, '3': 3 },
    categoryLimits: {},
    twoCardComboFromBracket: 1,
  };
  const armageddon = card(40, 'Armageddon', 'Sorcery');
  const timeWarp = card(41, 'Time Warp', 'Sorcery');
  const temporal = card(42, 'Temporal Mastery', 'Sorcery');
  const nexus = card(43, 'Nexus of Fate', 'Instant');
  const kiki = card(50, 'Kiki-Jiki, Mirror Breaker', 'Legendary Creature — Goblin Shaman');
  const exarch = card(51, 'Deceiver Exarch', 'Creature — Cleric');
  const oracle = card(52, "Thassa's Oracle", 'Creature — Merfolk Wizard');
  const consult = card(53, 'Demonic Consultation', 'Instant');
  const more = new Map([armageddon, timeWarp, temporal, nexus, kiki, exarch, oracle, consult].map((c) => [c.summary.id as number, c]));
  const allCards = new Map([...cards, ...more]);
  const bracketCards = { massLandDenial: new Set([40]), extraTurns: new Set([41, 42, 43]) };
  const combo = (variantId: string, pieces: number[], minBracket: number, missing: number | null, results: string[]) => ({
    variantId,
    pieces,
    minBracket,
    results,
    contextualResults: [],
    templateNames: [],
    missing,
  });
  const lowRates = new Map<number, CardPlayRates>([...allCards.keys()].map((id) => [id, rates(0.01)]));

  const cutsAt = (bracket: 2 | 3 | 4, deckCards: number[], combos: ReturnType<typeof combo>[]) =>
    rankCuts({
      context: { ...context('only', deckCards), ownership: null, bracket },
      cards: allCards,
      rates: lowRates,
      roles: new Map(),
      corpus,
      roleTargets: [],
      scoring: TEST_SCORING,
      availability: null,
      bracketFacts: { rules, cards: bracketCards, combos },
      limit: 20,
    });

  it('cuts mass land denial below bracket 4, and only flags an over-bracket combo', () => {
    const kikiCombo = combo('50-51', [50, 51], 4, null, ['Infinite creature tokens with haste']);
    const result = cutsAt(3, [40, 50, 51], [kikiCombo]);
    const byName = new Map(result.suggestions.map((s) => [s.card.name, s]));
    expect(byName.get('Armageddon')?.reasons).toContain('OVER_BRACKET_MLD');
    expect(byName.get('Armageddon')?.severity).toBe('mandatory');
    expect(byName.get('Deceiver Exarch')?.reasons).toContain('OVER_BRACKET_COMBO');
    expect(byName.get('Deceiver Exarch')?.severity).toBe('suggested');
    expect(byName.get('Deceiver Exarch')?.cutScore).toBe(TEST_SCORING.cuts.optionalCutCap);
    expect(cutsAt(4, [40, 50, 51], [kikiCombo]).suggestions.flatMap((s) => s.reasons)).not.toContain('OVER_BRACKET_COMBO');
  });

  it('protects the pieces of a combo the bracket allows from low play-rate cuts', () => {
    const allowed = combo('50-51', [50, 51], 3, null, ['Infinite creature tokens with haste']);
    const reasons = cutsAt(3, [50, 51], [allowed]).suggestions.flatMap((s) => s.reasons);
    expect(reasons).not.toContain('LOW_SYNERGY');
    expect(cutsAt(3, [50, 51], []).suggestions.flatMap((s) => s.reasons)).toContain('LOW_SYNERGY');
  });

  it('flags extra turns past the bracket limit', () => {
    const flagged = (bracket: 2 | 3 | 4, ids: number[]) =>
      cutsAt(bracket, ids, []).suggestions.filter((s) => s.reasons.includes('OVER_BRACKET_EXTRA_TURNS')).length;
    expect(flagged(3, [41, 42])).toBe(0);
    expect(flagged(3, [41, 42, 43])).toBe(3);
    expect(flagged(4, [41, 42, 43])).toBe(0);
  });

  const addsAt = (bracket: 3 | 4, deckCards: number[], combos: ReturnType<typeof combo>[]) =>
    rankAdds({
      context: { ...context('only', deckCards), ownership: null, bracket },
      poolIds: [1, 2, 40, 51],
      cards: allCards,
      rates: lowRates,
      roles: new Map(),
      corpus,
      roleTargets: [],
      roleTags: new Map(),
      ownedBoost: 0,
      scoring: TEST_SCORING,
      availability: null,
      bracketFacts: { rules, cards: bracketCards, combos },
      limitPerCategory: 10,
    });

  it('keeps mass land denial out of adds below bracket 4', () => {
    const names = (bracket: 3 | 4) => addsAt(bracket, [], []).groups.flatMap((g) => g.suggestions.map((s) => s.card.name));
    expect(names(3)).not.toContain('Armageddon');
    expect(names(4)).toContain('Armageddon');
  });

  it('offers the combos one card short that the bracket allows, the best result first', () => {
    const win = combo('52-53', [52, 53], 3, 53, ['Win the game']);
    const tokens = combo('50-51', [50, 51], 3, 51, ['Infinite creature tokens with haste']);
    const { combos } = addsAt(3, [50, 52], [tokens, win]);
    expect(combos?.map((c) => c.card.name)).toEqual(['Demonic Consultation', 'Deceiver Exarch']);
    expect(combos?.[0]).toMatchObject({ pieceIds: [52], url: 'https://commanderspellbook.com/combo/52-53/', minBracket: 3 });
  });

  it('puts the result that matters most first, and caps owned and unowned combo cards apart', () => {
    const lifegain = combo('52-53', [52, 53], 3, 53, ['Near-infinite lifegain', 'Target opponent loses the game']);
    const tokens = combo('50-51', [50, 51], 3, 51, ['Infinite creature tokens with haste']);
    const kept = combo('40-41', [40, 41], 3, 41, ['Infinite turns']);
    const result = rankAdds({
      context: { ...context('only', [40, 50, 52]), bracket: 3 },
      poolIds: [1, 2],
      cards: allCards,
      rates: lowRates,
      roles: new Map(),
      corpus,
      roleTargets: [],
      roleTags: new Map(),
      ownedBoost: 0,
      scoring: { ...TEST_SCORING, combos: { ...TEST_SCORING.combos, maxSuggestions: 1 } },
      availability: availability({ owned: new Map([[51, 1]]), builtDecks: [] }, twins),
      standIns: allCards,
      bracketFacts: { rules, cards: bracketCards, combos: [lifegain, tokens, kept] },
      limitPerCategory: 10,
    });
    // One owned (Exarch) and one to buy (Consultation beats Time Warp on what it does), even in 'only' mode.
    expect(result.combos?.map((c) => [c.card.name, c.owned !== null])).toEqual([
      ['Demonic Consultation', false],
      ['Deceiver Exarch', true],
    ]);
    expect(result.combos?.[0]?.results).toEqual(['Target opponent loses the game', 'Near-infinite lifegain']);
  });

  it('says when an add would complete a combo above the bracket, and leaves that combo out of the group', () => {
    const over = combo('50-51', [50, 51], 4, 51, ['Infinite creature tokens with haste']);
    const result = addsAt(3, [50], [over]);
    const exarchAdd = result.groups.flatMap((g) => g.suggestions).find((s) => s.card.name === 'Deceiver Exarch');
    expect(exarchAdd?.completesOverBracket?.map((c) => c.id)).toEqual(['50-51']);
    expect(result.combos).toEqual([]);
  });
});

describe('comboResultWeight', () => {
  it('ranks winning over infinite mana over other results over contextual ones', () => {
    const weight = (results: string[], contextualResults: string[] = []) =>
      comboResultWeight({ results, contextualResults }, TEST_SCORING.combos);
    expect(weight(['Infinite colored mana', 'Win the game'])).toBe(1);
    expect(weight(['Infinite colorless mana'])).toBe(0.8);
    expect(weight(['Infinite lifegain'])).toBe(0.5);
    expect(weight([], ['Infinite lifegain triggers'])).toBe(0.2);
  });
});

describe('lines opened to buying (T086)', () => {
  // The player owns the Signet alone and opened the artifact line to unowned cards.
  const artifacts = buyLines(['artifact'], 'W');
  const adds = (lines: BuyLines | null) =>
    rankAdds({
      context: context('only'),
      poolIds: [1, 2, 3, 4, 10, 11],
      cards,
      rates: playRates,
      roles: new Map(),
      corpus,
      roleTargets: [],
      roleTags: new Map(),
      ownedBoost: 0,
      scoring: TEST_SCORING,
      availability: availability({ owned: new Map([[2, 1]]), builtDecks: [] }, twins),
      standIns: cards,
      buyLines: lines,
      limitPerCategory: 10,
    });

  it("lists an unowned card for an opened line with the collection's, as not owned, and keeps it off the buy list", () => {
    const result = adds(artifacts);
    const listed = result.groups.find((g) => g.category === 'artifact')?.suggestions ?? [];
    expect(listed.map((s) => s.card.name).sort()).toEqual(['Orzhov Signet', 'Sol Ring', 'Talisman of Hierarchy', 'Thought Vessel']);
    expect(listed.find((s) => s.card.name === 'Sol Ring')?.owned).toBeNull();
    expect(listed.find((s) => s.card.name === 'Orzhov Signet')?.owned).toEqual({ quantity: 1 });
    // Lands weren't opened: an unowned land is still only a card to buy.
    expect(result.groups.some((g) => g.category === 'land')).toBe(false);
    expect((result.buyList ?? []).some((s) => s.category === 'artifact')).toBe(false);
  });

  it('changes nothing without an opened line', () => {
    expect(adds(null)).toEqual(addsWith([[2, 1]]));
  });

  it("never opens a line outside 'only' mode", () => {
    const first = rankAdds({
      context: context('first'),
      poolIds: [1, 2],
      cards,
      rates: playRates,
      roles: new Map(),
      corpus,
      roleTargets: [],
      roleTags: new Map(),
      ownedBoost: 0,
      scoring: TEST_SCORING,
      availability: availability({ owned: new Map([[2, 1]]), builtDecks: [] }, twins),
      buyLines: artifacts,
      limitPerCategory: 10,
    });
    expect(first.buyList).toBeUndefined();
    expect(first.groups.flatMap((g) => g.suggestions)).toHaveLength(2);
  });

  it('does not flag a card for an opened line as not owned', () => {
    const cuts = (lines: BuyLines | null) =>
      rankCuts({
        context: context('only', [3, 10]),
        cards,
        rates: new Map([
          [3, rates(0.01)],
          [10, rates(0.01)],
        ]),
        roles: new Map(),
        corpus,
        roleTargets: [],
        scoring: TEST_SCORING,
        availability: availability({ owned: new Map(), builtDecks: [] }, twins),
        buyLines: lines,
        limit: 10,
      });
    const reasons = (lines: BuyLines | null) => new Map(cuts(lines).suggestions.map((s) => [s.card.name, s.reasons]));
    expect(reasons(null).get('Thought Vessel')).toContain('NOT_OWNED');
    expect(reasons(artifacts).get('Thought Vessel')).not.toContain('NOT_OWNED');
    // The land is on no opened line.
    expect(reasons(artifacts).get('Evolving Wilds')).toContain('NOT_OWNED');
  });
});

describe('budgets (T091)', () => {
  const budgetAdds = (owned: [number, number][] | null, budget: RecContext['budget'], mode: 'only' | 'first' = 'first') =>
    rankAdds({
      context: { ...context(mode), ...(owned === null ? { ownership: null } : {}), ...(budget === undefined ? {} : { budget }) },
      poolIds: [1, 2, 3, 4, 10, 11, 20],
      cards,
      rates: playRates,
      roles: new Map(),
      corpus,
      roleTargets: [],
      roleTags: new Map(),
      ownedBoost: 0,
      scoring: TEST_SCORING,
      availability: owned === null ? null : availability({ owned: new Map(owned), builtDecks: [] }, twins),
      standIns: cards,
      limitPerCategory: 10,
    });
  const names = (r: ReturnType<typeof budgetAdds>) => r.groups.flatMap((g) => g.suggestions.map((s) => s.card.name));

  it('cap filters unowned only', () => {
    // Sol Ring ($2) is owned, Orzhov Signet ($0.50) and Thought Vessel ($0.05) aren't; the lands cost $1.
    const shown = names(budgetAdds([[1, 1]], { cardCapUsd: 0.5 }));
    expect(shown).toEqual(expect.arrayContaining(['Sol Ring', 'Orzhov Signet', 'Thought Vessel']));
    expect(shown).not.toContain('Evolving Wilds');
    expect(shown).not.toContain('Terramorphic Expanse');
  });

  it('owned over-cap cards stay', () => {
    const owned = budgetAdds([[1, 1]], { cardCapUsd: 0 })
      .groups.flatMap((g) => g.suggestions)
      .find((s) => s.card.name === 'Sol Ring');
    expect(owned?.owned).toEqual({ quantity: 1 });
  });

  it('keeps basic lands under any budget', () => {
    expect(names(budgetAdds(null, { spendLeftUsd: 0 }))).toEqual(['Plains']);
  });

  it('unpriced dropped only with a budget', () => {
    const none = budgetAdds(null, undefined);
    expect(names(none)).toContain('Talisman of Hierarchy');
    expect(none.unpricedSkipped).toBeUndefined();
    const capped = budgetAdds(null, { cardCapUsd: 100 });
    expect(names(capped)).not.toContain('Talisman of Hierarchy');
    expect(capped.unpricedSkipped).toBe(1);
  });

  it('takes the lower of the card cap and the spend left', () => {
    expect(names(budgetAdds(null, { cardCapUsd: 5, spendLeftUsd: 0.5 }))).not.toContain('Sol Ring');
    expect(names(budgetAdds(null, { cardCapUsd: 5, spendLeftUsd: 2 }))).toContain('Sol Ring');
  });

  it('next same-role card fills', () => {
    // Talisman (unpriced) leads the artifacts, then Sol Ring ($2), then Orzhov Signet ($0.50).
    const lead = (budget: RecContext['budget']) =>
      budgetAdds(null, budget).groups.find((g) => g.category === 'artifact')?.suggestions[0]?.card.name;
    expect(lead(undefined)).toBe('Talisman of Hierarchy');
    expect(lead({ cardCapUsd: 2 })).toBe('Sol Ring');
    expect(lead({ cardCapUsd: 1 })).toBe('Orzhov Signet');
  });

  it('filters the buy list too', () => {
    const buying = (budget: RecContext['budget']) => budgetAdds([[2, 1]], budget, 'only').buyList?.map((s) => s.card.name);
    expect(buying(undefined)).toEqual(['Sol Ring', 'Talisman of Hierarchy']);
    expect(buying({ cardCapUsd: 2 })).toEqual(['Sol Ring']);
  });

  it('combo with an over-cap missing piece is not offered', () => {
    const oracle = card(52, 'Thassa’s Oracle', 'Creature — Merfolk Wizard');
    const consult = card(53, 'Demonic Consultation', 'Instant', 30);
    const comboCards = new Map([...cards, [52, oracle], [53, consult]]);
    const combos = (budget: RecContext['budget']) =>
      rankAdds({
        context: { ...context('first', [52]), ownership: null, ...(budget ? { budget } : {}) },
        poolIds: [1, 2],
        cards: comboCards,
        rates: playRates,
        roles: new Map(),
        corpus,
        roleTargets: [],
        roleTags: new Map(),
        ownedBoost: 0,
        scoring: TEST_SCORING,
        availability: null,
        bracketFacts: {
          rules: {
            massLandDenialTagIds: [],
            extraTurnTagIds: [],
            massLandDenialFromBracket: 4,
            maxExtraTurnCards: {},
            extraTurnLoopResults: [],
            extraTurnLoopFromBracket: 4,
            gameChangerLimits: { '1': 0, '2': 0, '3': 3 },
            categoryLimits: {},
            twoCardComboFromBracket: 1,
          },
          cards: { massLandDenial: new Set(), extraTurns: new Set() },
          combos: [
            {
              variantId: '52-53',
              pieces: [52, 53],
              minBracket: 3,
              results: ['Win the game'],
              contextualResults: [],
              templateNames: [],
              missing: 53,
            },
          ],
        },
        limitPerCategory: 10,
      }).combos?.map((c) => c.card.name);
    expect(combos(undefined)).toEqual(['Demonic Consultation']);
    expect(combos({ cardCapUsd: 30 })).toEqual(['Demonic Consultation']);
    expect(combos({ cardCapUsd: 29.99 })).toEqual([]);
  });

  it('no budget is identical', () => {
    const without = budgetAdds([[2, 1]], undefined, 'only');
    const explicit = rankAdds({
      context: { ...context('only'), budget: undefined },
      poolIds: [1, 2, 3, 4, 10, 11, 20],
      cards,
      rates: playRates,
      roles: new Map(),
      corpus,
      roleTargets: [],
      roleTags: new Map(),
      ownedBoost: 0,
      scoring: TEST_SCORING,
      availability: availability({ owned: new Map([[2, 1]]), builtDecks: [] }, twins),
      standIns: cards,
      limitPerCategory: 10,
    });
    expect(explicit).toStrictEqual(without);
  });

  describe('in swaps', () => {
    const target = card(30, 'Mind Stone', 'Artifact');
    const candidate = (c: RankCard, tagSimilarity: number): SwapPoolCandidate => ({
      cardId: c.summary.id,
      card: c,
      tagSimilarity,
      stapleScore: 0.5,
      functionalTwin: false,
      matchedTags: [],
      rates: playRates.get(c.summary.id) ?? null,
    });
    const pool: SwapPool = {
      target,
      corpus,
      candidates: [candidate(ring, 0.9), candidate(signet, 0.6), candidate(vessel, 0.5), candidate(talisman, 0.6)],
    };
    const swaps = (budget: RecContext['budget'], owned: [number, number][] | null = null) =>
      rankSwaps(pool, {
        context: {
          ...context(owned ? 'first' : 'only', [30]),
          ...(owned ? {} : { ownership: null }),
          ...(budget === undefined ? {} : { budget }),
        },
        limit: 10,
        ownedBoost: 0,
        scoring: TEST_SCORING,
        availability: owned ? availability({ owned: new Map(owned), builtDecks: [] }, twins) : null,
      });

    it('leaves out unowned cards over the cap and unpriced ones, and the next card leads', () => {
      expect(swaps(undefined).suggestions[0]?.card.name).toBe('Sol Ring');
      const capped = swaps({ cardCapUsd: 1 }).suggestions.map((s) => s.card.name);
      expect(capped[0]).toBe('Orzhov Signet');
      expect(capped).not.toContain('Sol Ring');
      expect(capped).not.toContain('Talisman of Hierarchy');
    });

    it('keeps an owned card over the cap', () => {
      expect(swaps({ cardCapUsd: 0 }, [[1, 1]]).suggestions.map((s) => s.card.name)).toEqual(['Sol Ring']);
    });

    it('filters the buy pool', () => {
      const result = rankSwaps(
        { target, corpus, candidates: [candidate(vessel, 0.4)] },
        {
          context: { ...context('only', [30]), budget: { cardCapUsd: 1 } },
          limit: 5,
          ownedBoost: 0,
          scoring: TEST_SCORING,
          availability: availability({ owned: new Map([[3, 1]]), builtDecks: [] }, twins),
          buyPool: pool,
        },
      );
      expect(result.buyList?.map((s) => s.card.name)).not.toContain('Sol Ring');
    });

    it('no budget is identical', () => {
      const explicit = rankSwaps(pool, {
        context: { ...context('only', [30]), ownership: null, budget: undefined },
        limit: 10,
        ownedBoost: 0,
        scoring: TEST_SCORING,
      });
      expect(explicit).toStrictEqual(swaps(undefined));
    });
  });
});

describe('the companion (T126)', () => {
  const at = (c: RankCard, manaValue: number, over: Partial<CardSummary> = {}): RankCard => ({
    ...c,
    summary: { ...c.summary, manaValue, ...over },
  });
  const companion = (id: number, name: string) => at(card(id, name, 'Legendary Creature — Beast'), 3, { keywords: ['Companion'] });
  const lurrus = companion(60, 'Lurrus of the Dream-Den');
  const umori = companion(61, 'Umori, the Collector');
  const zirda = companion(67, 'Zirda, the Dawnwaker');
  const bear = at(card(62, 'Grizzly Bears', 'Creature — Bear'), 2);
  const giant = at(card(63, 'Hill Giant', 'Creature — Giant'), 4);
  const wrath = at(card(64, 'Wrath of God', 'Sorcery'), 4);
  const jewel = at(card(65, 'Coveted Jewel', 'Artifact'), 6);
  const angel = at(card(66, 'Serra Angel', 'Creature — Angel'), 5);
  const allCards = new Map([
    ...cards,
    ...[lurrus, umori, zirda, bear, giant, wrath, jewel, angel].map((c) => [c.summary.id as number, c] as const),
  ]);
  const noRules = {
    massLandDenialTagIds: [],
    extraTurnTagIds: [],
    massLandDenialFromBracket: 4,
    maxExtraTurnCards: {},
    extraTurnLoopResults: [],
    extraTurnLoopFromBracket: 4,
    gameChangerLimits: { '1': 0, '2': 0, '3': 3 },
    categoryLimits: {},
    twoCardComboFromBracket: 1,
  };
  const combo = (pieces: number[], missing: number) => ({
    variantId: pieces.join('-'),
    pieces,
    minBracket: 3,
    results: ['Win the game'],
    contextualResults: [],
    templateNames: [],
    missing,
  });

  /** A collection-less deck with these main cards and, when given, this card in the companion section. */
  const deckWith = (main: number[], companionId: number | null): RecContext => {
    const base = { ...context('only', main), ownership: null };
    if (companionId === null) return base;
    return {
      ...base,
      deck: { ...base.deck, cards: [...base.deck.cards, { cardId: companionId as CardId, quantity: 1, section: 'companion' as const }] },
    };
  };
  const addsFor = (ctx: RecContext, poolIds: number[], withCompanion = true) =>
    rankAdds({
      context: ctx,
      poolIds,
      cards: allCards,
      rates: playRates,
      roles: new Map(),
      corpus,
      roleTargets: [],
      roleTags: new Map(),
      ownedBoost: 0,
      scoring: TEST_SCORING,
      availability: null,
      bracketFacts: {
        rules: noRules,
        cards: { massLandDenial: new Set(), extraTurns: new Set() },
        combos: [combo([1, 63], 63), combo([1, 64], 64)],
      },
      ...(withCompanion ? { companion: rankCompanionOf(ctx, allCards) } : {}),
      limitPerCategory: 10,
    });
  const names = (result: ReturnType<typeof addsFor>) => result.groups.flatMap((g) => g.suggestions.map((s) => s.card.name)).sort();

  const swapPool: SwapPool = {
    target: at(card(30, 'Mind Stone', 'Artifact'), 2),
    corpus,
    candidates: [bear, giant, wrath, jewel].map((c) => ({
      cardId: c.summary.id,
      card: c,
      tagSimilarity: 0.8,
      stapleScore: 0.5,
      functionalTwin: false,
      matchedTags: [],
      rates: null,
    })),
  };
  const swapsFor = (ctx: RecContext, withCompanion = true) =>
    rankSwaps(swapPool, {
      context: ctx,
      limit: 10,
      ownedBoost: 0,
      scoring: TEST_SCORING,
      ...(withCompanion ? { companion: rankCompanionOf(ctx, allCards) } : {}),
    });

  const cutsFor = (ctx: RecContext, withCompanion = true) =>
    rankCuts({
      context: ctx,
      cards: allCards,
      rates: playRates,
      roles: new Map(),
      corpus,
      roleTargets: [],
      scoring: TEST_SCORING,
      availability: null,
      ...(withCompanion ? { companion: rankCompanionOf(ctx, allCards) } : {}),
      limit: 20,
    });

  it('keeps every permanent above mana value 2 out of adds and combo completions under Lurrus', () => {
    const result = addsFor(deckWith([1], 60), [62, 63, 64, 65]);
    expect(names(result)).toEqual(['Grizzly Bears', 'Wrath of God']);
    expect(result.combos?.map((c) => c.card.name)).toEqual(['Wrath of God']);
  });

  it('keeps them out of swaps under Lurrus', () => {
    expect(
      swapsFor(deckWith([30], 60))
        .suggestions.map((s) => s.card.name)
        .sort(),
    ).toEqual(['Grizzly Bears', 'Wrath of God']);
  });

  it("cuts the 99's breaking cards first, as mandatory", () => {
    const [first, second, ...rest] = cutsFor(deckWith([62, 63, 64, 65], 60)).suggestions;
    expect([first?.card.name, second?.card.name].sort()).toEqual(['Coveted Jewel', 'Hill Giant']);
    for (const s of [first, second]) {
      expect(s?.reasons).toContain('COMPANION_CONDITION');
      expect(s?.severity).toBe('mandatory');
      expect(s?.cutScore).toBe(1);
    }
    expect(rest.flatMap((s) => s.reasons)).not.toContain('COMPANION_CONDITION');
  });

  it("drops what doesn't share Umori's type, read from the deck, and keeps lands", () => {
    // The commander and most of the 99 are creatures, so Umori's type is Creature.
    const result = addsFor(deckWith([62, 63, 1], 61), [64, 65, 66, 10]);
    expect(names(result)).toEqual(['Evolving Wilds', 'Serra Angel']);
  });

  it("reads Zirda's activated abilities from the rules text it was given", () => {
    const ctx = deckWith([1], 67);
    const rulesText = new Map([
      [62, '{T}: Add {G}.'],
      [63, 'Hill Giant has "{T}: Draw a card." (Granted abilities don\'t count.)'],
    ]);
    const result = rankAdds({
      context: ctx,
      poolIds: [62, 63, 64],
      cards: allCards,
      rates: playRates,
      roles: new Map(),
      corpus,
      roleTargets: [],
      roleTags: new Map(),
      ownedBoost: 0,
      scoring: TEST_SCORING,
      availability: null,
      companion: rankCompanionOf(ctx, allCards, rulesText),
      limitPerCategory: 10,
    });
    expect(names(result)).toEqual(['Grizzly Bears', 'Wrath of God']);
  });

  it('changes nothing without a companion, or with a card that is not one in its place', () => {
    for (const companionId of [null, 62]) {
      const ctx = deckWith([62, 63, 64, 65], companionId);
      expect(rankCompanionOf(ctx, allCards)).toBeNull();
      expect(addsFor(ctx, [1, 2, 63, 66])).toStrictEqual(addsFor(ctx, [1, 2, 63, 66], false));
      expect(swapsFor(ctx)).toStrictEqual(swapsFor(ctx, false));
      expect(cutsFor(ctx)).toStrictEqual(cutsFor(ctx, false));
    }
  });
});

describe("the card grade's Build row stays out of Add, Fix, Swap and Cuts (T131)", () => {
  const dims = LEARNED_ADD_FEATURES_V5.length;
  /** A v5 row: read without the grade's inputs, it throws, so a caller that read it would fail here. */
  const buildLearned: LearnedRanker = {
    version: 5,
    features: [...LEARNED_ADD_FEATURES_V5],
    weights: new Array<number>(dims).fill(1),
    mean: new Array<number>(dims).fill(0),
    scale: new Array<number>(dims).fill(1),
    calibration: { slope: 1, intercept: 0 },
    params: { tiltPriorDecks: 100, commanderBandPriorDecks: 20, newCardMonths: 6, grade: { shrinkAlpha: 20, minDecks: 50 } },
    fittedOn: 'test',
  };
  const graded = { ...TEST_SCORING, buildLearned, build: { ...TEST_SCORING.build, grade: { collection: true, allCards: true } } };
  const owned = availability({ owned: new Map([[3, 1]]), builtDecks: [] }, twins);
  const adds = (scoring: ScoringConfig, limitPerCategory: number) =>
    rankAdds({
      context: context(),
      poolIds: [1, 2, 3, 4, 10, 11],
      cards,
      rates: playRates,
      roles: new Map(),
      corpus,
      roleTargets: [],
      roleTags: new Map(),
      ownedBoost: 0,
      scoring,
      availability: owned,
      standIns: cards,
      month: '2026-12',
      limitPerCategory,
    });
  const swapPool: SwapPool = {
    target: card(30, 'Mind Stone', 'Artifact'),
    corpus,
    candidates: [ring, signet, vessel].map((c) => ({
      cardId: c.summary.id as number,
      card: c,
      tagSimilarity: 0.5,
      stapleScore: 0.5,
      functionalTwin: false,
      matchedTags: [],
      rates: playRates.get(c.summary.id) ?? null,
    })),
  };

  it('Add ranks as without it', () => {
    expect(adds(graded, 10)).toStrictEqual(adds(TEST_SCORING, 10));
  });

  it("Fix (Add's every card, the learned row off) ranks as without it", () => {
    expect(adds({ ...graded, learned: null }, Number.MAX_SAFE_INTEGER)).toStrictEqual(
      adds({ ...TEST_SCORING, learned: null }, Number.MAX_SAFE_INTEGER),
    );
  });

  it('Swap ranks as without it', () => {
    const swaps = (scoring: ScoringConfig) =>
      rankSwaps(swapPool, { context: context('only', [30]), limit: 5, ownedBoost: 0, scoring, month: '2026-12' });
    expect(swaps(graded)).toStrictEqual(swaps(TEST_SCORING));
  });

  it('Cuts rank as without it', () => {
    const cuts = (scoring: ScoringConfig) =>
      rankCuts({
        context: context('only', [1, 2, 3, 10]),
        cards,
        rates: playRates,
        roles: new Map(),
        corpus,
        roleTargets: [],
        scoring,
        availability: owned,
        limit: 10,
      });
    expect(cuts(graded)).toStrictEqual(cuts(TEST_SCORING));
  });
});
