import { describe, expect, it } from 'vitest';
import type { CardId, CardSummary, IsoDateTime, OracleId, RecContext } from '../contract';
import { buildDeck, type BasicColour, type BuildInput } from './build';
import { bandMatchedRates, coveringBandCounts, type BracketBandCounts } from './corpus';
import { LEARNED_ADD_FEATURES_V2, type LearnedRanker, type LearnedV2Params } from './learned-adds';
import { blendPlayRates, learnedScorer, rankAdds, type CardPlayRates, type RankCard, type RankCorpus } from './rank';
import { parseScoringConfig, type ScoringConfig } from './config';
import { TEST_CORPUS_SETTINGS, TEST_SCORING } from './test-config';

/**
 * Bracket-matched play rates (T139). A learned row with `params.bandMatched`, or the blend with
 * `scoring.corpus.bandMatched`, reads the asked group's rates; without them every score stays exactly as it was.
 */

const W = 1;
const U = 2;
const WU = W | U;
const COMMANDER = 1000;
const RHYSTIC = 1;
const SORCERER = 2;
const FILLER_FIRST = 10;
const FILLER_COUNT = 40;
const MONTH = '2026-12';
const BRACKETS = [2, 3, 4, 5] as const;

function card(id: number, name: string, typeLine: string, identity: number, over: Partial<CardSummary> = {}): RankCard {
  const summary: CardSummary = {
    id: id as CardId,
    oracleId: `oracle-${id}` as OracleId,
    name,
    slug: name.toLowerCase().replace(/\W+/g, '-'),
    manaValue: (id % 6) + 1,
    manaCost: identity === U ? '{U}' : '{W}',
    typeLine,
    colorIdentity: identity === U ? 'U' : 'W',
    images: null,
    gameChanger: false,
    released: true,
    keywords: [],
    price: { usd: 1, finish: 'nonfoil', asOf: '2026-10-06T00:00:00Z' as IsoDateTime, source: 'scryfall' },
    ...over,
  };
  return { summary, colorIdentity: identity, legal: true, isBasicLand: typeLine.startsWith('Basic') };
}

/** The commanders' decks per band: a casual commander with a few tournament decks. */
const COMMANDER_BANDS: BracketBandCounts = [300, 150, 50, 35];
/** Corpus decks per band of each colour identity (white, blue, both), indexed by identity bitmask. */
const IDENTITY_BANDS: (BracketBandCounts | null)[] = Array.from({ length: 32 }, () => null);
IDENTITY_BANDS[W] = [15000, 10000, 5000, 10000];
IDENTITY_BANDS[U] = [20000, 10000, 10000, 30000];
IDENTITY_BANDS[WU] = [25000, 20000, 15000, 50000];
/** The decks a blue card's group rate is taken over: blue and white-blue decks. */
const BLUE_COVERING: BracketBandCounts = [45000, 30000, 25000, 80000];
/** Corpus decks per band, every identity. */
const GLOBAL_BANDS: BracketBandCounts = [60000, 40000, 30000, 90000];

function rates(
  inclusion: number,
  baseline: number,
  bandDecksWith: BracketBandCounts,
  globalBandDecksWith: BracketBandCounts,
): CardPlayRates {
  return {
    baseline,
    baselineDeckCount: 100000,
    commanderDeckCount: 500,
    commanderRate: { inclusion, synergy: inclusion - baseline },
    hasExternalPrior: false,
    evidence: {
      scope: 'commander',
      decksWith: Math.round(inclusion * 500),
      commanderDeckCount: 500,
      inclusionRate: inclusion,
      synergy: inclusion - baseline,
      limited: false,
    },
    bandDecksWith,
    globalBandDecksWith,
    releaseMonth: '2020-01',
  };
}

const commander = card(COMMANDER, 'Gwen', 'Legendary Creature — Spider Human', WU, { gameChanger: false });
/** Rarely run by the commander's decks overall, run by most of its tournament decks and of tournament decks at large. */
const rhystic = card(RHYSTIC, 'Rhystic Study', 'Enchantment', U, { gameChanger: true });
/** Run by most of the commander's casual decks, almost never in tournament play. */
const sorcerer = card(SORCERER, 'Wild-Magic Sorcerer', 'Creature — Human Wizard', U);
const fillers = Array.from({ length: FILLER_COUNT }, (_, i) =>
  card(FILLER_FIRST + i, `Filler ${String(i).padStart(2, '0')}`, i % 3 === 0 ? 'Instant' : 'Creature — Human', i % 2 === 0 ? W : U, {
    gameChanger: i % 7 === 0,
  }),
);
const plains = card(300, 'Plains', 'Basic Land — Plains', W, { manaCost: '', producedMana: 'W' });
const island = card(301, 'Island', 'Basic Land — Island', U, { manaCost: '', producedMana: 'U' });
const spells = [rhystic, sorcerer, ...fillers];
const cards = new Map([commander, ...spells, plains, island].map((c) => [c.summary.id as number, c]));

/** Filler rates spread over the bands in a fixed pattern, so every band reads differently. */
const fillerRates = (i: number): CardPlayRates => {
  const inclusion = 0.05 + ((i * 37) % 80) / 100;
  const tilt = (i % 5) / 4;
  const band = (n: number, share: number) => Math.round(n * share);
  return rates(
    inclusion,
    0.02 + ((i * 13) % 30) / 100,
    [
      band(COMMANDER_BANDS[0], inclusion * (1 - tilt / 2)),
      band(COMMANDER_BANDS[1], inclusion),
      band(COMMANDER_BANDS[2], Math.min(1, inclusion * (1 + tilt / 2))),
      band(COMMANDER_BANDS[3], ((i * 11) % 10) / 10),
    ],
    [
      band(GLOBAL_BANDS[0], 0.1 * (1 - tilt / 2)),
      band(GLOBAL_BANDS[1], 0.1),
      band(GLOBAL_BANDS[2], 0.1 * (1 + tilt / 2)),
      band(GLOBAL_BANDS[3], ((i * 7) % 10) / 20),
    ],
  );
};

const playRates = new Map<number, CardPlayRates>([
  [RHYSTIC, rates(0.08, 0.2, [2, 6, 8, 30], [5000, 10000, 22000, 70000])],
  [SORCERER, rates(0.6, 0.01, [200, 80, 15, 1], [3000, 1500, 400, 10])],
  ...fillers.map((c, i) => [c.summary.id as number, fillerRates(i)] as const),
]);

const corpus: RankCorpus = {
  settings: TEST_CORPUS_SETTINGS,
  confidence: 'full',
  effectiveDeckCount: 500,
  roleProfile: {},
  curveProfile: {},
  prior: null,
  landCount: 36,
  basicLandCount: 20,
  bandDeckCounts: COMMANDER_BANDS,
  globalBandDeckCounts: GLOBAL_BANDS,
  identityBandDeckCounts: IDENTITY_BANDS,
};

const PARAMS: LearnedV2Params = { tiltPriorDecks: 100, commanderBandPriorDecks: 20, newCardMonths: 6 };
const MATCHED: LearnedV2Params = { ...PARAMS, bandMatched: true };
const PRIOR = PARAMS.commanderBandPriorDecks;

/** A v2 row leaning on every play-rate column, the bracket columns and Game Changers. */
function rankerV2(params: LearnedV2Params = PARAMS): LearnedRanker {
  const dims = LEARNED_ADD_FEATURES_V2.length;
  const weights = new Array<number>(dims).fill(0);
  const weigh = (name: (typeof LEARNED_ADD_FEATURES_V2)[number], w: number) => (weights[LEARNED_ADD_FEATURES_V2.indexOf(name)] = w);
  weigh('commander rate (logit)', 1);
  weigh('colour baseline (logit)', 0.3);
  weigh('commander rate × decks', 0.05);
  weigh('baseline × decks', 0.02);
  weigh('bracket tilt', 0.5);
  weigh('commander bracket lift', 0.4);
  weigh('game changer × bracket', 0.2);
  return {
    version: 2,
    features: [...LEARNED_ADD_FEATURES_V2],
    weights,
    mean: new Array<number>(dims).fill(0),
    scale: new Array<number>(dims).fill(1),
    calibration: { slope: 1, intercept: 0 },
    params,
    fittedOn: 'test',
  };
}

const context = (bracket: (typeof BRACKETS)[number]): RecContext => ({
  deck: { commanders: [COMMANDER as CardId], cards: [] },
  bracket,
  bracketSource: 'user',
  includeGameChangers: true,
  ownership: null,
});

const poolIds = spells.map((c) => c.summary.id as number);

const learnedTotals = (ranker: LearnedRanker, bracket: number, over: Partial<RankCorpus> = {}, competitive = false) => {
  const scorer = learnedScorer(
    ranker,
    poolIds.map((cardId) => ({ cardId, rates: playRates.get(cardId) ?? null })),
    cards,
    { ...corpus, ...over },
    null,
    { bracket, competitive, month: MONTH },
  );
  return poolIds.map((id) => [id, scorer?.(id, null)?.total ?? null] as const);
};

const blendAdds = (bracket: (typeof BRACKETS)[number], scoring: ScoringConfig = TEST_SCORING, over: Partial<RankCorpus> = {}) =>
  rankAdds({
    context: context(bracket),
    poolIds,
    cards,
    rates: playRates,
    roles: new Map(),
    corpus: { ...corpus, ...over },
    roleTargets: [],
    roleTags: new Map(),
    ownedBoost: 0,
    scoring,
    availability: null,
    limitPerCategory: FILLER_COUNT,
  }).groups.flatMap((g) => g.suggestions.map((s) => [s.card.id, s.score.total] as const));

const basics = new Map<BasicColour, RankCard>([
  ['W', plains],
  ['U', island],
]);
const rules = {
  massLandDenialTagIds: [],
  extraTurnTagIds: [],
  massLandDenialFromBracket: 4,
  maxExtraTurnCards: { '1': 0, '2': 2, '3': 2 },
  extraTurnLoopResults: [],
  extraTurnLoopFromBracket: 4,
  gameChangerLimits: { '1': 0, '2': 0, '3': 3 },
  categoryLimits: {},
  twoCardComboFromBracket: 1,
};
const buildInput = (bracket: (typeof BRACKETS)[number], scoring: ScoringConfig, over: Partial<RankCorpus> = {}): BuildInput => ({
  context: context(bracket),
  poolIds,
  cards,
  rates: playRates,
  roles: new Map(),
  corpus: { ...corpus, ...over },
  roleTargets: [],
  roleTags: new Map(),
  scoring,
  availability: null,
  bracketFacts: { rules, cards: { massLandDenial: new Set(), extraTurns: new Set() }, combos: [] },
  affinity: null,
  basics,
  month: MONTH,
});
const buildPicks = (bracket: (typeof BRACKETS)[number], scoring: ScoringConfig, over: Partial<RankCorpus> = {}) =>
  buildDeck(buildInput(bracket, scoring, over)).groups.flatMap((g) => g.cards.map((c) => [c.card.id, c.score?.total ?? null] as const));

/** FNV-1a over the JSON of every value at full precision: any change to any score changes it. */
function digest(values: unknown): string {
  let h = 0x811c9dc5;
  for (const ch of JSON.stringify(values)) {
    h ^= ch.charCodeAt(0);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
}

describe('bracket-matched play rates: without the flags, scores as before', () => {
  it('scores every candidate exactly as before at brackets 2 to 5 (learned row, blend adds, blend and learned builds)', () => {
    const learnedScoring = { ...TEST_SCORING, learned: rankerV2() };
    const blendBuild = {
      ...TEST_SCORING,
      build: { ...TEST_SCORING.build, scorer: { allCards: 'blend' as const, collection: 'blend' as const } },
    };
    const fingerprint = Object.fromEntries(
      BRACKETS.map((b) => [
        b,
        {
          learned: digest(learnedTotals(rankerV2(), b)),
          adds: digest(blendAdds(b)),
          blendBuild: digest(buildPicks(b, blendBuild)),
          learnedBuild: digest(buildPicks(b, learnedScoring)),
        },
      ]),
    );
    expect(fingerprint).toMatchInlineSnapshot(`
      {
        "2": {
          "adds": "c1722327",
          "blendBuild": "6ee68025",
          "learned": "f49863db",
          "learnedBuild": "a8c2c3f0",
        },
        "3": {
          "adds": "c1722327",
          "blendBuild": "0acdb1ba",
          "learned": "f3d912bd",
          "learnedBuild": "2d286940",
        },
        "4": {
          "adds": "c1722327",
          "blendBuild": "ef0a92d1",
          "learned": "d9278490",
          "learnedBuild": "afac9d8e",
        },
        "5": {
          "adds": "c1722327",
          "blendBuild": "ef0a92d1",
          "learned": "6f93b252",
          "learnedBuild": "b3e46420",
        },
      }
    `);
  });
});

const logit = (p: number) => Math.log(p / (1 - p));
const rhysticRates = playRates.get(RHYSTIC)!;
const sorcererRates = playRates.get(SORCERER)!;
const counts = (r: CardPlayRates, over: Partial<Parameters<typeof bandMatchedRates>[0]> = {}) => ({
  bandDecksWith: r.bandDecksWith ?? null,
  bandDeckCounts: COMMANDER_BANDS,
  globalBandDecksWith: r.globalBandDecksWith ?? null,
  coveringBandDecks: BLUE_COVERING,
  ...over,
});

describe('coveringBandCounts', () => {
  it('sums the identities whose colours cover the card', () => {
    expect(coveringBandCounts(IDENTITY_BANDS, U)).toEqual(BLUE_COVERING);
    expect(coveringBandCounts(IDENTITY_BANDS, WU)).toEqual(IDENTITY_BANDS[WU]);
    expect(coveringBandCounts(IDENTITY_BANDS, 0)).toEqual(GLOBAL_BANDS);
    expect(coveringBandCounts([], U)).toEqual([0, 0, 0, 0]);
  });
});

describe('bandMatchedRates', () => {
  it("reads the asked group: the colours' rate, and the commander's shrunk toward it", () => {
    const high = bandMatchedRates(counts(rhysticRates), 'high', PRIOR);
    expect(high?.group).toBeCloseTo(22000 / 25000);
    expect(high?.commander).toBeCloseTo((8 + PRIOR * (22000 / 25000)) / (50 + PRIOR));
    const mid = bandMatchedRates(counts(rhysticRates), 'mid', PRIOR);
    expect(mid?.group).toBeCloseTo(10000 / 30000);
    expect(mid?.commander).toBeCloseTo((6 + PRIOR * (10000 / 30000)) / (150 + PRIOR));
  });

  it("reads the tournament decks in the cedh group, and the colours' cEDH rate for a commander without any", () => {
    const cedh = bandMatchedRates(counts(rhysticRates), 'cedh', PRIOR);
    expect(cedh?.group).toBeCloseTo(70000 / 80000);
    expect(cedh?.commander).toBeCloseTo((30 + PRIOR * (70000 / 80000)) / (35 + PRIOR));
    const none = bandMatchedRates(counts(rhysticRates, { bandDecksWith: [2, 6, 8, 0], bandDeckCounts: [300, 150, 50, 0] }), 'cedh', PRIOR);
    expect(none?.commander).toBeCloseTo(70000 / 80000);
  });

  it("leaves the commander's rate unknown when its band counts are (a derived pair)", () => {
    expect(bandMatchedRates(counts(rhysticRates, { bandDecksWith: null }), 'high', PRIOR)?.commander).toBeNull();
    expect(bandMatchedRates(counts(rhysticRates, { bandDeckCounts: null }), 'high', PRIOR)?.commander).toBeNull();
  });

  it('is null when the group is unknown or empty, so the card keeps its served rates', () => {
    expect(bandMatchedRates(counts(rhysticRates, { coveringBandDecks: null }), 'high', PRIOR)).toBeNull();
    expect(bandMatchedRates(counts(rhysticRates, { coveringBandDecks: undefined }), 'high', PRIOR)).toBeNull();
    expect(bandMatchedRates(counts(rhysticRates, { globalBandDecksWith: null }), 'high', PRIOR)).toBeNull();
    // Rows written before the cedh group read as no tournament decks.
    expect(bandMatchedRates(counts(rhysticRates, { coveringBandDecks: [45000, 30000, 25000, 0] }), 'cedh', PRIOR)).toBeNull();
  });

  it("never reads a group rate above every deck (a card off its decks' colours)", () => {
    expect(bandMatchedRates(counts(rhysticRates, { coveringBandDecks: [1, 1, 1, 1] }), 'cedh', PRIOR)?.group).toBe(1);
  });
});

describe('a learned row with params.bandMatched', () => {
  const total = (ranker: LearnedRanker, bracket: number, id: number, competitive = false) =>
    learnedTotals(ranker, bracket, {}, competitive).find(([cardId]) => cardId === id)?.[1] ?? Number.NaN;

  it('parses, and a row without it parses as before', () => {
    expect(parseScoringConfig({ ...structuredClone(TEST_SCORING), learned: rankerV2(MATCHED) }).learned).toMatchObject({
      params: { bandMatched: true },
    });
    expect(parseScoringConfig({ ...structuredClone(TEST_SCORING), learned: rankerV2() }).learned).not.toHaveProperty('params.bandMatched');
  });

  it("ranks the commander's tournament staple over its casual favourite at brackets 4 and 5 (Gwen-like)", () => {
    for (const bracket of [4, 5]) {
      expect(total(rankerV2(MATCHED), bracket, RHYSTIC)).toBeGreaterThan(total(rankerV2(MATCHED), bracket, SORCERER));
      // The flag moves the staple up against the favourite.
      const margin = (r: LearnedRanker) => total(r, bracket, RHYSTIC) - total(r, bracket, SORCERER);
      expect(margin(rankerV2(MATCHED))).toBeGreaterThan(margin(rankerV2()));
    }
    // At the low group the casual favourite still leads.
    expect(total(rankerV2(MATCHED), 2, SORCERER)).toBeGreaterThan(total(rankerV2(MATCHED), 2, RHYSTIC));
  });

  it('reads the asked group in the play-rate columns, and only there', () => {
    const at = (name: (typeof LEARNED_ADD_FEATURES_V2)[number]) => LEARNED_ADD_FEATURES_V2.indexOf(name);
    const one = (ranker: LearnedRanker, bracket: number, competitive = true) => {
      const r = rankerV2(ranker.version === 1 ? PARAMS : ranker.params);
      // Weight one column at a time and read it back through the calibration: σ(w·x) with w = 1, intercept 0.
      return (name: (typeof LEARNED_ADD_FEATURES_V2)[number]) => {
        const weights = new Array<number>(LEARNED_ADD_FEATURES_V2.length).fill(0);
        weights[at(name)] = 1;
        const t = total({ ...r, weights }, bracket, RHYSTIC, competitive);
        return logit(t);
      };
    };
    const matched = one(rankerV2(MATCHED), 5);
    const plain = one(rankerV2(), 5);
    const group = 70000 / 80000;
    expect(matched('commander rate (logit)')).toBeCloseTo(logit((30 + PRIOR * group) / (35 + PRIOR)));
    expect(matched('colour baseline (logit)')).toBeCloseTo(logit(group));
    expect(matched('commander rate × decks')).toBeCloseTo(logit((30 + PRIOR * group) / (35 + PRIOR)) * Math.log1p(500));
    expect(matched('baseline × decks')).toBeCloseTo(logit(group) * Math.log1p(500));
    expect(plain('commander rate (logit)')).toBeCloseTo(logit(0.08));
    for (const name of ['bracket tilt', 'commander bracket lift', 'game changer × bracket', 'card age (log months)'] as const)
      expect(matched(name)).toBeCloseTo(plain(name));
    // Unlimited (5 without the Tournament switch) reads the high group's play rates, as bracket 4 does.
    const unlimited = one(rankerV2(MATCHED), 5, false);
    const high = one(rankerV2(MATCHED), 4);
    for (const name of ['commander rate (logit)', 'colour baseline (logit)'] as const) expect(unlimited(name)).toBeCloseTo(high(name));
  });

  it('reads the rates as served without the colour totals (rows before the cedh group)', () => {
    for (const bracket of BRACKETS)
      expect(learnedTotals(rankerV2(MATCHED), bracket, { identityBandDeckCounts: null })).toEqual(learnedTotals(rankerV2(), bracket));
  });
});

describe('the blend with scoring.corpus.bandMatched', () => {
  const matchedScoring = parseScoringConfig({
    ...structuredClone(TEST_SCORING),
    corpus: { ...structuredClone(TEST_SCORING.corpus), bandMatched: true },
  });

  it("reads the asked group's rates, shrunk by the corpus's alpha, and keeps the evidence shown", () => {
    const r = blendPlayRates(rhystic, rhysticRates, corpus, 'cedh', matchedScoring);
    const group = 70000 / 80000;
    const inclusion = (30 + TEST_CORPUS_SETTINGS.shrinkAlpha * group) / (35 + TEST_CORPUS_SETTINGS.shrinkAlpha);
    expect(r?.baseline).toBeCloseTo(group);
    expect(r?.commanderRate?.inclusion).toBeCloseTo(inclusion);
    expect(r?.commanderRate?.synergy).toBeCloseTo(inclusion - group);
    expect(r?.evidence).toBe(rhysticRates.evidence);
    expect(r?.commanderDeckCount).toBe(rhysticRates.commanderDeckCount);
  });

  it('keeps the served rates without the setting, the colour totals, or a commander rate', () => {
    expect(blendPlayRates(rhystic, rhysticRates, corpus, 'cedh', TEST_SCORING)).toBe(rhysticRates);
    expect(blendPlayRates(rhystic, rhysticRates, { ...corpus, identityBandDeckCounts: null }, 'cedh', matchedScoring)).toBe(rhysticRates);
    expect(blendPlayRates(rhystic, { ...rhysticRates, commanderRate: null }, corpus, 'cedh', matchedScoring)?.commanderRate).toBeNull();
  });

  it("moves adds and builds at bracket 5, and the commander's tournament staple up against its casual favourite", () => {
    const score = (list: readonly (readonly [number, number | null])[], id: number) => list.find(([cardId]) => cardId === id)?.[1] ?? 0;
    const plain = blendAdds(5);
    const matched = blendAdds(5, matchedScoring);
    expect(matched).not.toEqual(plain);
    expect(score(matched, RHYSTIC) - score(matched, SORCERER)).toBeGreaterThan(score(plain, RHYSTIC) - score(plain, SORCERER));
    const blendBuild = (scoring: ScoringConfig) => ({
      ...scoring,
      build: { ...scoring.build, scorer: { allCards: 'blend' as const, collection: 'blend' as const } },
    });
    expect(buildPicks(5, blendBuild(matchedScoring))).not.toEqual(buildPicks(5, blendBuild(TEST_SCORING)));
  });
});
