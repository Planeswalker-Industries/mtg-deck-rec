import { describe, expect, it } from 'vitest';
import { availability } from '../collection/availability';
import type { CardId, CardSummary, IsoDateTime, OracleId, RecContext, StatTargets, TagId } from '../contract';
import { buildTally, CURVE_LINE, gradeDeck, STAT_TOLERANCE_SHARE, toTallyCard } from '../journey/deck-tally';
import { planFixes, type FixCard } from '../journey/fix';
import { affinityTracker, deckAffinity, gatePairs, pmiIndex } from './affinity';
import {
  buildDeck,
  buildScorerOf,
  gatedLifts,
  landTargets,
  manaSymbols,
  pairGateRate,
  splitBasics,
  type BasicColour,
  type BuildInput,
} from './build';
import { LEARNED_ADD_FEATURES_V2, LEARNED_ADD_FEATURES_V5, type LearnedGradeInput, type LearnedRanker } from './learned-adds';
import { rankAdds, type CardPlayRates, type RankCard, type RankCorpus } from './rank';
import type { BracketBandCounts } from './corpus';
import { scoringConfigSchema, type ScoringConfig } from './config';
import { askedBandOf, type BracketRules, type WinRole } from '../formats/commander/bracket';
import { TEST_CORPUS_SETTINGS, TEST_SCORING } from './test-config';
import { storePricing } from '../shop/store-pricing';

const WU = 3;
const COMMANDER = 1000;
const RAMP = 'ramp-role';
/** A stored pair's lift in the fixtures: any lift above 1 is a pair the commander's decks play together. */
const PLAYED_LIFT = 2;

function card(id: number, name: string, typeLine: string, opts: Partial<CardSummary> & { identity?: number } = {}): RankCard {
  const { identity = 1, ...rest } = opts;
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
    price: { usd: 1, finish: 'nonfoil', asOf: '2026-10-06T00:00:00Z' as IsoDateTime, source: 'scryfall' },
    ...rest,
  };
  return { summary, colorIdentity: identity, legal: true, isBasicLand: typeLine.startsWith('Basic') };
}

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
  roleProfile: { [RAMP]: 10 },
  curveProfile: {},
  prior: null,
  landCount: 36,
  basicLandCount: 20,
};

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

// Unpriced, so it takes nothing from a budget; the tests of the commander's price give it one.
const commander = card(COMMANDER, 'Hanna', 'Legendary Creature — Human', {
  manaCost: '{1}{W}{U}',
  identity: WU,
  colorIdentity: 'WU',
  price: null,
});
/** 80 spells, white and blue, scoring from high to low by id; every tenth is ramp. */
const spells = Array.from({ length: 80 }, (_, i) =>
  card(i + 1, `Spell ${String(i + 1).padStart(2, '0')}`, i % 2 === 0 ? 'Creature — Human' : 'Instant', {
    manaCost: i % 2 === 0 ? '{W}{W}' : '{U}',
    manaValue: (i % 6) + 1,
    identity: i % 2 === 0 ? 1 : 2,
  }),
);
const lands = Array.from({ length: 30 }, (_, i) =>
  card(200 + i, `Land ${String(i + 1).padStart(2, '0')}`, 'Land', { manaCost: '', identity: WU }),
);
const plains = card(300, 'Plains', 'Basic Land — Plains', { manaCost: '', producedMana: 'W' });
const island = card(301, 'Island', 'Basic Land — Island', { manaCost: '', identity: 2, producedMana: 'U' });
const all = [commander, ...spells, ...lands, plains, island];
const cards = new Map(all.map((c) => [c.summary.id as number, c]));
const playRates = new Map<number, CardPlayRates>([
  ...spells.map((c, i) => [c.summary.id as number, rates(0.9 - i * 0.01)] as const),
  ...lands.map((c, i) => [c.summary.id as number, rates(0.8 - i * 0.02)] as const),
]);
const roles = new Map(spells.map((c, i) => [c.summary.id as number, i % 10 === 5 ? [RAMP] : []]));
const basics = new Map<BasicColour, RankCard>([
  ['W', plains],
  ['U', island],
]);
const roleTag = { id: RAMP as TagId, slug: 'ramp', label: 'Ramp' };

const context = (over: Partial<RecContext> = {}): RecContext => ({
  deck: { commanders: [COMMANDER as CardId], cards: [] },
  bracket: 3,
  bracketSource: 'user',
  includeGameChangers: true,
  ownership: null,
  ...over,
});

const input = (over: Partial<BuildInput> = {}): BuildInput => ({
  context: context(),
  poolIds: [...spells, ...lands].map((c) => c.summary.id as number),
  cards,
  rates: playRates,
  roles,
  corpus,
  roleTargets: [{ roleId: RAMP, label: 'Ramp', target: 10 }],
  roleTags: new Map([[RAMP, roleTag]]),
  scoring: TEST_SCORING,
  availability: null,
  bracketFacts: { rules, cards: { massLandDenial: new Set(), extraTurns: new Set() }, combos: [] },
  affinity: null,
  basics,
  ...over,
});

/** Deck stats' targets with these card types (and this curve, by mana value). */
const statTargets = (types: Record<string, number>, curve: number[] = []): StatTargets => ({
  source: 'commander',
  label: 'Hanna decks (500)',
  lands: 36,
  basicLands: 20,
  roles: [{ roleId: RAMP, label: 'Ramp', target: 10 }],
  curve,
  types: Object.entries(types).map(([cardType, target]) => ({ cardType, label: cardType, target })),
  colourSourceCap: null,
  bracketLimits: {
    massLandDenialFromBracket: 4,
    maxExtraTurnCards: { '1': 0, '2': 2, '3': 2 },
    extraTurnLoopResults: [],
    extraTurnLoopFromBracket: 4,
    gameChangerLimits: { '1': 0, '2': 0, '3': 3 },
    categoryLimits: {},
    twoCardComboFromBracket: 1,
    gameChangerCategories: [],
  },
});

const deckIds = (result: ReturnType<typeof buildDeck>) => result.groups.flatMap((g) => g.cards.map((c) => c.card.id as number));
const basicCount = (result: ReturnType<typeof buildDeck>) => result.basics.reduce((n, b) => n + b.quantity, 0);

describe('Build competitive share', () => {
  it('rejects equality at the next cut and rechecks the cumulative share', () => {
    const result = buildDeck(
      input({
        poolIds: [1, 2, 3],
        powerLimit: { ceiling: 0.5, rate: (id) => (id === 1 ? 0.25 : 0.625) },
      }),
    );
    expect(deckIds(result).sort()).toEqual([1, 2]);
  });

  it('prefers a card that reaches the target without treating the target as a hard minimum', () => {
    const result = buildDeck(
      input({
        powerLimit: { ceiling: 0.75, target: 0.5, rate: (id) => (id === 80 ? 0.5 : 0) },
      }),
    );
    expect(deckIds(buildDeck(input()))).not.toContain(80);
    expect(deckIds(result)).toContain(80);
    expect(deckIds(result)).toContain(1);
  });

  it('keeps the deck and permits corrective picks while already over', () => {
    const result = buildDeck(
      input({
        context: context({ deck: { commanders: [COMMANDER as CardId], cards: [{ cardId: 1 as CardId, quantity: 1, section: 'main' }] } }),
        poolIds: [2, 3],
        powerLimit: { ceiling: 0.5, rate: (id) => (id === 2 ? 0.625 : 0.75) },
      }),
    );
    expect(deckIds(result).sort()).toEqual([1, 2]);
  });
});

describe('cards every deck runs (`BracketCards.everyDeck`)', () => {
  // The worst spell and the worst land of the pool: nothing but the rule would pick them.
  const RING = 80;
  const TOWER = lands.at(-1)!.summary.id as number;
  const everyDeck = [RING, TOWER];
  const watched = { rules, cards: { massLandDenial: new Set<number>(), extraTurns: new Set<number>(), everyDeck }, combos: [] };

  it('go in on a small budget too, at several times the price of the rest, while the deck can still be finished', () => {
    const usdOf = (id: number) => (everyDeck.includes(id) ? 1.2 : 0.1);
    const priced = new Map(
      [...cards].map(([id, c]) => [id, { ...c, summary: { ...c.summary, price: { ...c.summary.price!, usd: usdOf(id) } } }] as const),
    );
    const result = buildDeck(input({ context: context({ budget: { spendLeftUsd: 12 } }), bracketFacts: watched, cards: priced }));
    expect(deckIds(result)).toEqual(expect.arrayContaining(everyDeck));
    expect(result.feasibility.open).toBe(0);
  });

  it('go in whatever they score, at every bracket', () => {
    for (const bracket of [1, 2, 3, 4, 5] as const) {
      const plain = buildDeck(input({ context: context({ bracket }) }));
      const result = buildDeck(input({ context: context({ bracket }), bracketFacts: watched }));
      expect(deckIds(plain)).not.toEqual(expect.arrayContaining(everyDeck));
      expect(deckIds(result)).toEqual(expect.arrayContaining(everyDeck));
      expect(result.feasibility).toMatchObject({ open: 0, filled: plain.feasibility.filled });
      expect(result.basics.reduce((n, b) => n + b.quantity, 0)).toBeLessThanOrEqual(plain.basics.reduce((n, b) => n + b.quantity, 0));
    }
  });

  it("leave out what only makes the commander's colours when there are none", () => {
    // Command Tower and Arcane Signet give a colourless commander nothing; Sol Ring still does.
    const colourless = new Map(
      [...cards].map(([id, c]) => {
        const producedMana = id === RING ? 'C' : id === TOWER ? 'WUBRG' : undefined;
        return [id, { ...c, colorIdentity: 0, summary: { ...c.summary, ...(producedMana ? { producedMana } : {}) } }] as const;
      }),
    );
    const ids = deckIds(buildDeck(input({ cards: colourless, bracketFacts: watched })));
    expect(ids).toContain(RING);
    expect(ids).not.toContain(TOWER);
  });

  it('never push out a card the player brought, nor take a slot there is none of', () => {
    const brought = (ids: readonly number[]) =>
      context({
        deck: {
          commanders: [COMMANDER as CardId],
          cards: ids.map((cardId) => ({ cardId: cardId as CardId, quantity: 1, section: 'main' as const })),
        },
      });
    const plain = buildDeck(input());
    const nonland = plain.groups.flatMap((g) => g.cards).filter((c) => c.category !== 'land').length;
    const spellIds = spells.map((c) => c.summary.id as number).filter((id) => id !== RING);
    // Every spell slot taken: Sol Ring stays out and the lands keep their count.
    const full = buildDeck(input({ bracketFacts: watched, context: brought(spellIds.slice(0, nonland)) }));
    expect(deckIds(full)).not.toContain(RING);
    expect(deckIds(full)).toContain(TOWER);
    expect(full.feasibility.open).toBe(0);
    expect(full.feasibility.filled).toBe(99);
  });

  it('only when the player has them, or can pay for them', () => {
    const owned = new Map([...cards.keys()].filter((id) => id !== RING).map((id) => [id, 1] as const));
    const own = availability({ owned, builtDecks: [] }, new Map());
    const ask = (spendLeftUsd: number) =>
      deckIds(
        buildDeck(
          input({
            bracketFacts: watched,
            availability: own,
            fillIds: [RING],
            context: context({ budget: { spendLeftUsd } }),
          }),
        ),
      );
    expect(ask(0)).not.toContain(RING);
    expect(ask(0)).toContain(TOWER);
    expect(ask(1000)).toContain(RING);
  });
});

describe('manaSymbols and splitBasics', () => {
  it('counts coloured symbols, hybrid split between its colours', () => {
    expect(Object.fromEntries(manaSymbols('{2}{W}{W}'))).toEqual({ W: 2 });
    expect(Object.fromEntries(manaSymbols('{W/U}{G/P}{2/B}{C}{X}'))).toEqual({ W: 0.5, U: 0.5, G: 1, B: 1 });
    expect(Object.fromEntries(manaSymbols('{1}{R} // {1}{U}'))).toEqual({ R: 1, U: 1 });
  });

  it('splits basics by symbol share, none for a colour no spell asks for', () => {
    expect(
      Object.fromEntries(
        splitBasics(
          20,
          WU,
          new Map([
            ['W', 3],
            ['U', 1],
          ]),
        ),
      ),
    ).toEqual({ W: 15, U: 5 });
    expect(Object.fromEntries(splitBasics(10, WU, new Map([['W', 4]])))).toEqual({ W: 10 });
    expect(
      Object.fromEntries(
        splitBasics(
          7,
          WU,
          new Map([
            ['W', 1],
            ['U', 1],
          ]),
        ),
      ),
    ).toEqual({ W: 4, U: 3 });
  });

  it('splits evenly without symbols, and gives a colourless deck Wastes', () => {
    expect(Object.fromEntries(splitBasics(9, WU, new Map()))).toEqual({ W: 5, U: 4 });
    expect(Object.fromEntries(splitBasics(8, 0, new Map()))).toEqual({ C: 8 });
  });
});

describe('landTargets', () => {
  it("uses the commander's decks once they count, a typical count for its colours before", () => {
    expect(landTargets(corpus, WU, TEST_SCORING)).toEqual({ lands: 36, basics: 20 });
    expect(landTargets({ ...corpus, effectiveDeckCount: 0 }, WU, TEST_SCORING)).toEqual({ lands: 35, basics: 18 });
    expect(landTargets({ ...corpus, landCount: null, basicLandCount: null }, 31, TEST_SCORING)).toEqual({ lands: 36, basics: 11 });
  });
});

describe('Build aims at the asked bracket group (T143)', () => {
  // The high group runs 39 lands and 14 ramp, the low one 33 and 6, both with enough decks to count fully.
  const groupProfile = (lands: number, ramp: number) => ({
    deckCount: 200,
    effectiveDeckCount: 200,
    roleProfile: { [RAMP]: ramp },
    curveProfile: {},
    typeProfile: {},
    landCount: lands,
    basicLandCount: 20,
  });
  const grouped: RankCorpus = { ...corpus, groups: { high: groupProfile(39, 14), low: groupProfile(33, 6) } };
  const on: ScoringConfig = { ...TEST_SCORING, corpus: { ...TEST_SCORING.corpus, bandTargets: true } };
  const landsAt = (bracket: RecContext['bracket'], scoring: ScoringConfig) =>
    buildDeck(input({ corpus: grouped, scoring, context: context({ bracket }) })).landTarget;
  const rampAt = (bracket: RecContext['bracket'], scoring: ScoringConfig) => {
    const result = buildDeck(input({ corpus: grouped, scoring, context: context({ bracket }) }));
    return deckIds(result).filter((id) => roles.get(id)?.includes(RAMP)).length;
  };

  it("aims at the group's lands and role quotas with the switch on", () => {
    expect(landsAt(4, on)).toBe(39);
    expect(landsAt(2, on)).toBe(33);
    expect(landsAt(4, on)).toBeGreaterThan(landsAt(2, on));
    expect(rampAt(4, on)).toBeGreaterThan(rampAt(2, on));
    // No mid group: bracket 3 reads the overall corpus.
    expect(landsAt(3, on)).toBe(36);
  });
  it('builds exactly as without groups with the switch off', () => {
    for (const bracket of [2, 3, 4] as const) {
      expect(buildDeck(input({ corpus: grouped, context: context({ bracket }) }))).toEqual(
        buildDeck(input({ context: context({ bracket }) })),
      );
    }
  });
});

describe('affinityTracker', () => {
  it('gives every candidate the affinity deckAffinity gives against the deck so far', () => {
    const lifts = {
      own: pmiIndex([
        [1, 2, 3],
        [1, 3, 1.5],
        [2, 3, 0.5],
      ]),
      global: pmiIndex([
        [1, 4, 2],
        [3, 4, 4],
      ]),
    };
    const weights = new Map([
      [1, { rate: 0.2, keyDecks: 40 }],
      [2, { rate: 0.5, keyDecks: 100 }],
      [3, { rate: 0.05, keyDecks: 5 }],
      [4, { rate: 0.3, keyDecks: 0 }],
    ]);
    const tracker = affinityTracker(lifts, weights, TEST_SCORING.affinity);
    const deck: number[] = [];
    for (const next of [1, 3]) {
      tracker.add(next);
      deck.push(next);
      for (const candidate of [2, 4, 9])
        expect(tracker.of(candidate)).toEqual(deckAffinity(candidate, deck, lifts, weights, TEST_SCORING.affinity));
    }
  });
});

describe('buildDeck', () => {
  it('fills every slot: the learned lands, the rest spells, deterministically', () => {
    const result = buildDeck(input());
    const ids = deckIds(result);
    const landIds = ids.filter((id) => id >= 200);
    expect(ids.length + basicCount(result)).toBe(99);
    expect(landIds.length + basicCount(result)).toBe(36);
    expect(landIds.length).toBe(16);
    expect(result.feasibility).toMatchObject({ slots: 99, filled: 99, filledByValue: 0, open: 0, collectionGaps: [] });
    expect(new Set(ids).size).toBe(ids.length);
    expect(buildDeck(input())).toEqual(result);
  });

  it('scores with a learned ranker v2 against the month passed in (T114)', () => {
    const dims = LEARNED_ADD_FEATURES_V2.length;
    const weights = new Array<number>(dims).fill(0);
    weights[LEARNED_ADD_FEATURES_V2.indexOf('commander rate (logit)')] = 1;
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
    const scoring = { ...TEST_SCORING, learned };
    expect(() => buildDeck(input({ scoring }))).toThrow(/month/);
    expect(buildDeck(input({ scoring, month: '2026-12' })).feasibility.filled).toBe(99);
  });

  describe('with a learned ranker v5, the card grade (T131)', () => {
    const dims = LEARNED_ADD_FEATURES_V5.length;
    /** A row that reads price alone: the build follows whatever price the grade inputs give. */
    const learned: LearnedRanker = {
      version: 5,
      features: [...LEARNED_ADD_FEATURES_V5],
      weights: LEARNED_ADD_FEATURES_V5.map((f) => (f === 'price (log)' ? 1 : 0)),
      mean: new Array<number>(dims).fill(0),
      scale: new Array<number>(dims).fill(1),
      calibration: { slope: 1, intercept: 0 },
      params: { tiltPriorDecks: 100, commanderBandPriorDecks: 20, newCardMonths: 6 },
      fittedOn: 'test',
    };
    const scoring = { ...TEST_SCORING, learned };
    const month = '2026-12';
    const LAST_SPELL = 80;
    /** Grade inputs that say nothing about a card: no job, no price, no fit to the commander. */
    const nothing: LearnedGradeInput = {
      efficiencyBest: 0,
      efficiencyMean: 0,
      jobShare: 0,
      jobsAtOnce: 0,
      noJob: 1,
      logPrice: 0,
      noPrice: 1,
      commanderTagProfile: 0,
      commanderTagsCosine: 0,
      untagged: 1,
      commanderTribe: 0,
      namesCommanderTribe: 0,
      commanderKeywords: 0,
      similarRateLogit: 0,
      similarTags: 0,
    };
    const asked: number[] = [];
    const priced =
      (logPrice: (id: number) => number) =>
      (id: number): LearnedGradeInput => {
        asked.push(id);
        return { ...nothing, logPrice: logPrice(id), noPrice: 0 };
      };

    it('needs the grade inputs when the mode scores with the row, and never reads them under the blend', () => {
      expect(() => buildDeck(input({ scoring, month }))).toThrow(/grade/);
      const blend = { ...scoring, build: { ...scoring.build, scorer: { collection: 'blend', allCards: 'blend' } } } as ScoringConfig;
      asked.length = 0;
      expect(buildDeck(input({ scoring: blend, month, gradeInputs: priced((id) => id) }))).toEqual(
        buildDeck(input({ scoring: { ...blend, learned: null }, month })),
      );
      expect(asked).toEqual([]);
    });

    it("builds from the grade: the inputs decide which spells make it, and only the pool's cards are asked", () => {
      asked.length = 0;
      const high = deckIds(buildDeck(input({ scoring, month, gradeInputs: priced((id) => id) })));
      const pool = new Set([...spells, ...lands].map((c) => c.summary.id as number));
      expect(asked.length).toBeGreaterThan(0);
      for (const id of asked) expect(pool.has(id)).toBe(true);
      const low = deckIds(buildDeck(input({ scoring, month, gradeInputs: priced((id) => -id) })));
      expect(high).toContain(LAST_SPELL);
      expect(low).not.toContain(LAST_SPELL);
    });

    describe("Build's switch: the grade's row per mode (`build.grade`)", () => {
      /** Today's scorer is the blend; the grade's row sits beside it, as the loader folds it in. */
      const switched = (grade: { collection: boolean; allCards: boolean }): ScoringConfig => ({
        ...TEST_SCORING,
        buildLearned: learned,
        build: { ...TEST_SCORING.build, grade },
      });
      const today = (over: Partial<BuildInput> = {}) => buildDeck(input({ scoring: TEST_SCORING, month, ...over }));

      it('builds from the row when the mode is switched on and the inputs came', () => {
        const on = switched({ collection: false, allCards: true });
        expect(deckIds(buildDeck(input({ scoring: on, month, gradeInputs: priced((id) => id) })))).toContain(LAST_SPELL);
        expect(deckIds(buildDeck(input({ scoring: on, month, gradeInputs: priced((id) => -id) })))).not.toContain(LAST_SPELL);
        expect(buildDeck(input({ scoring: on, month, gradeInputs: priced((id) => id) }))).toEqual(
          buildDeck(input({ scoring, month, gradeInputs: priced((id) => id) })),
        );
      });

      it("keeps the mode's scorer without the inputs, and never asks for them with the mode switched off", () => {
        expect(buildDeck(input({ scoring: switched({ collection: true, allCards: true }), month }))).toEqual(today());
        asked.length = 0;
        expect(
          buildDeck(input({ scoring: switched({ collection: true, allCards: false }), month, gradeInputs: priced((id) => id) })),
        ).toEqual(today());
        expect(asked).toEqual([]);
      });

      it('names the scorer each mode builds with (`buildScorerOf`)', () => {
        const live = {
          ...TEST_SCORING,
          learned,
          buildLearned: learned,
          build: {
            ...TEST_SCORING.build,
            grade: { collection: true, allCards: true },
            scorer: { collection: 'blend', allCards: 'learned' },
          },
        } as ScoringConfig;
        const scorers = (scoring: ScoringConfig, hasInputs: boolean) => [
          buildScorerOf(scoring, 'collection', hasInputs),
          buildScorerOf(scoring, 'allCards', hasInputs),
        ];
        expect(scorers(live, true)).toEqual(['grade', 'grade']);
        // Each mode's fallback: without the inputs, without the row, and with the switch off or absent.
        expect(scorers(live, false)).toEqual(['blend', 'learned']);
        expect(scorers({ ...live, buildLearned: null }, true)).toEqual(['blend', 'learned']);
        expect(scorers({ ...live, build: { ...live.build, grade: { collection: true, allCards: false } } }, true)).toEqual([
          'grade',
          'learned',
        ]);
        expect(scorers({ ...live, build: { ...live.build, grade: undefined } }, true)).toEqual(['blend', 'learned']);
        // No scorer named is the learned row, and without one the blend.
        expect(scorers({ ...live, build: { ...live.build, scorer: undefined } }, false)).toEqual(['learned', 'learned']);
        expect(scorers({ ...live, learned: null }, false)).toEqual(['blend', 'blend']);
      });

      it('reads the switch of the mode the build is in', () => {
        const owned = availability(
          { owned: new Map([...spells, ...lands].map((c) => [c.summary.id as number, 1])), builtDecks: [] },
          new Map(),
        );
        const fromCollection = (grade: { collection: boolean; allCards: boolean }, logPrice: (id: number) => number) =>
          deckIds(buildDeck(input({ scoring: switched(grade), month, availability: owned, gradeInputs: priced(logPrice) })));
        expect(fromCollection({ collection: true, allCards: false }, (id) => id)).toContain(LAST_SPELL);
        expect(fromCollection({ collection: true, allCards: false }, (id) => -id)).not.toContain(LAST_SPELL);
        expect(fromCollection({ collection: false, allCards: true }, (id) => id)).toEqual(
          fromCollection({ collection: false, allCards: true }, (id) => -id),
        );
      });
    });
  });

  describe('role quotas to the low edge (T122)', () => {
    /** 100 spells: every fourth is ramp and rarely played, the rest well played, so only the quota takes ramp. */
    const many = Array.from({ length: 100 }, (_, i) => card(400 + i, `Many ${String(i).padStart(3, '0')}`, 'Creature — Human'));
    const isRamp = (i: number) => i % 4 === 0;
    const manyInput = (over: Partial<BuildInput> = {}) =>
      input({
        poolIds: [...many, ...lands].map((c) => c.summary.id as number),
        cards: new Map([...cards, ...many.map((c) => [c.summary.id as number, c] as const)]),
        rates: new Map([...playRates, ...many.map((c, i) => [c.summary.id as number, rates(isRamp(i) ? 0.01 : 0.6)] as const)]),
        roles: new Map(many.map((c, i) => [c.summary.id as number, isRamp(i) ? [RAMP] : []])),
        roleTargets: [{ roleId: RAMP, label: 'Ramp', target: 20 }],
        corpus: { ...corpus, roleProfile: { [RAMP]: 20 } },
        ...over,
      });
    const rampIn = (result: ReturnType<typeof buildDeck>) => deckIds(result).filter((id) => id >= 400 && isRamp(id - 400)).length;

    it("fills a role to its rounded target by default, and only to its band's low edge with 'lowEdge'", () => {
      expect(buildDeck(manyInput({ roleFill: 'target' }))).toEqual(buildDeck(manyInput()));
      expect(rampIn(buildDeck(manyInput()))).toBe(20);
      // The band's low edge for a target of 20: 20 less a fifth.
      expect(rampIn(buildDeck(manyInput({ roleFill: 'lowEdge' })))).toBe(16);
    });
  });

  it('breaks ties between equal scores on the wider staple, then the name (T083)', () => {
    // Every spell unplayed, so equal on play data: without staples the build takes them by name, with them by staple.
    const unplayed = new Map([...playRates].map(([id, r]) => [id, id <= spells.length ? rates(0) : r]));
    const widerLater = new Map(spells.map((c) => [c.summary.id as number, (c.summary.id as number) / 100]));
    const byName = deckIds(buildDeck(input({ rates: unplayed })));
    const byStapleIds = deckIds(buildDeck(input({ rates: unplayed, staples: widerLater })));
    expect(byName).toContain(2);
    expect(byName).not.toContain(80);
    expect(byStapleIds).toContain(80);
    expect(byStapleIds).not.toContain(2);
  });

  it('splits basics by the spells and the commander', () => {
    const result = buildDeck(input());
    const plainsCount = result.basics.find((b) => b.card.name === 'Plains')?.quantity ?? 0;
    const islandCount = result.basics.find((b) => b.card.name === 'Island')?.quantity ?? 0;
    expect(plainsCount + islandCount).toBe(20);
    expect(plainsCount).toBeGreaterThan(islandCount);
  });

  it('fills each role to its target before anything else, as far as the pool allows', () => {
    const result = buildDeck(input());
    const ids = deckIds(result);
    // Ramp's target is 10 and the pool holds 8: every one goes in, Spell 76 too, which play rate alone would leave out.
    expect(ids).toContain(76);
    expect(ids.filter((id) => roles.get(id)?.includes(RAMP))).toHaveLength(8);
  });

  it("keeps each card type inside Deck stats' band, and brings a short one up to it", () => {
    // Creatures are the even spells, which score higher: by play rate the build would run 32 creatures and 31 instants.
    const result = buildDeck(input({ statTargets: statTargets({ creature: 20, instant: 40 }) }));
    const types = deckIds(result)
      .filter((id) => id < 200)
      .map((id) => cards.get(id)!.summary.typeLine);
    const creatures = types.filter((t) => t.startsWith('Creature')).length;
    expect(creatures).toBeLessThanOrEqual(24);
    expect(types.length - creatures).toBeGreaterThanOrEqual(32);
  });

  it('keeps every curve bar inside its band when the pool allows', () => {
    // Spells cost 1 to 6, about eleven each; ask for few 1-drops and many 2-drops.
    const curve = [0, 2, 20, 11, 11, 11, 11, 0];
    const result = buildDeck(input({ statTargets: statTargets({}, curve) }));
    const ones = deckIds(result).filter((id) => id < 200 && cards.get(id)!.summary.manaValue === 1).length;
    expect(ones).toBeLessThanOrEqual(3);
  });

  it('picks lands that make a colour the deck is short of before better lands that make none', () => {
    // Land 30 is the worst by play rate but makes blue; the others make nothing.
    const blueLand = lands[29]!.summary.id as number;
    const fixing = new Map(cards);
    fixing.set(blueLand, card(blueLand, 'Land 30', 'Land', { manaCost: '', identity: WU, producedMana: 'U' }));
    const ids = deckIds(buildDeck(input({ cards: fixing })));
    expect(ids).toContain(blueLand);
  });

  describe('lands by how they enter (T144)', () => {
    const landIds = lands.map((c) => c.summary.id as number);
    const nonbasicLands = (result: ReturnType<typeof buildDeck>) => deckIds(result).filter((id) => landIds.includes(id));
    const entry = (tapped: readonly number[], mayTap: readonly number[] = []) => ({ tapped: new Set(tapped), mayTap: new Set(mayTap) });

    it('leaves a slot to a basic rather than a land that always enters tapped and fixes no short colour', () => {
      // The fixture lands make no mana: they fill slots only through the best-land phases.
      expect(nonbasicLands(buildDeck(input())).length).toBeGreaterThan(0);
      const result = buildDeck(input({ landEntry: entry(landIds) }));
      expect(nonbasicLands(result)).toEqual([]);
    });

    it('still fills those slots with lands that may enter untapped', () => {
      const plain = nonbasicLands(buildDeck(input()));
      expect(nonbasicLands(buildDeck(input({ landEntry: entry([], landIds) })))).toEqual(plain);
    });

    it('holds to the same order from a collection', () => {
      const owned = new Map(landIds.map((id) => [id, 1]));
      const fromCollection = {
        context: context({ ownership: { kind: 'account' }, ownershipMode: 'only' }),
        availability: availability({ owned, builtDecks: [] }, new Map()),
        poolIds: [...spells, ...lands].map((c) => c.summary.id as number),
      };
      expect(nonbasicLands(buildDeck(input(fromCollection))).length).toBeGreaterThan(0);
      expect(nonbasicLands(buildDeck(input({ ...fromCollection, landEntry: entry(landIds) })))).toEqual([]);
    });

    it('still takes a tapped land that makes a colour the deck is short of', () => {
      const blueLand = lands[29]!.summary.id as number;
      const fixing = new Map(cards);
      fixing.set(blueLand, card(blueLand, 'Land 30', 'Land', { manaCost: '', identity: WU, producedMana: 'U' }));
      const ids = deckIds(buildDeck(input({ cards: fixing, landEntry: entry(landIds) })));
      expect(ids).toContain(blueLand);
    });

    describe('best played first, an always-tapped land only where it makes more of the short colours', () => {
      const [TAPPED_BEST, MAY_TAP, UNTAPPED, TAPPED_NEXT] = landIds as [number, number, number, number];
      /** These lands make these colours; the fixture's others make none. */
      const making = (made: Record<number, string>) =>
        new Map([
          ...cards,
          ...Object.entries(made).map(
            ([id, producedMana]) =>
              [Number(id), card(Number(id), `Dual ${id}`, 'Land', { manaCost: '', identity: WU, producedMana })] as const,
          ),
        ]);
      /** The play rates with these lands' own. */
      const played = (over: Record<number, CardPlayRates>) =>
        new Map([...playRates, ...Object.entries(over).map(([id, r]) => [Number(id), r] as const)]);
      const slotsFor = (nonbasic: number): RankCorpus => ({ ...corpus, basicLandCount: corpus.landCount! - nonbasic });
      const taken = (over: Partial<BuildInput>) => nonbasicLands(buildDeck(input(over))).sort((a, b) => a - b);
      /** A commander of these colours, one mana of each. */
      const led = (colours: string, identity: number, made: Record<number, string>) => {
        const manaCost = [...colours].map((c) => `{${c}}`).join('');
        const head = card(COMMANDER, 'Hanna', 'Legendary Creature — Human', { manaCost, identity, colorIdentity: colours as never });
        return new Map([...making(made)].map(([id, c]) => [id, { ...c, colorIdentity: c.colorIdentity & identity }] as const)).set(
          COMMANDER,
          head,
        );
      };

      it('takes a land that may enter tapped by its score', () => {
        const landEntry = entry([], [MAY_TAP]);
        expect(taken({ cards: making({ [MAY_TAP]: 'U', [UNTAPPED]: 'U' }), corpus: slotsFor(1), landEntry })).toEqual([MAY_TAP]);
      });

      it('puts a better played tapped land first only when it makes more of the short colours', () => {
        const landEntry = entry([TAPPED_BEST], [MAY_TAP]);
        const ask = (made: Record<number, string>) => taken({ cards: making(made), corpus: slotsFor(1), landEntry });
        expect(ask({ [TAPPED_BEST]: 'WU', [MAY_TAP]: 'U', [UNTAPPED]: 'U' })).toEqual([TAPPED_BEST]);
        // A tapped dual is no better than an untapped one, however much more it is played.
        expect(ask({ [TAPPED_BEST]: 'WU', [MAY_TAP]: 'WU' })).toEqual([MAY_TAP]);
        expect(ask({ [TAPPED_BEST]: 'WU', [UNTAPPED]: 'WU' })).toEqual([UNTAPPED]);
        // It is held to the best scoring land, the one Build would take, not to the one that makes the most.
        expect(ask({ [TAPPED_BEST]: 'WU', [MAY_TAP]: 'U', [UNTAPPED]: 'WU' })).toEqual([TAPPED_BEST]);
      });

      it('leaves a tapped land that makes more behind a better played one that can enter untapped', () => {
        const made = making({ [UNTAPPED]: 'U', [TAPPED_NEXT]: 'WU' });
        expect(taken({ cards: made, corpus: slotsFor(1), landEntry: entry([TAPPED_NEXT]) })).toEqual([UNTAPPED]);
      });

      it('takes a three-colour land over a dual while three colours are short', () => {
        const landEntry = entry([TAPPED_BEST]);
        const made = { [TAPPED_BEST]: 'WUB', [UNTAPPED]: 'WU' };
        expect(taken({ cards: led('WUB', 7, made), corpus: slotsFor(1), landEntry })).toEqual([TAPPED_BEST]);
        // Under a commander of two colours it makes no more than the dual.
        expect(taken({ cards: led('WU', WU, made), corpus: slotsFor(1), landEntry })).toEqual([UNTAPPED]);
      });

      it('never puts a tapped utility land ahead of an untapped land in a one-colour deck', () => {
        const made = led('W', 1, { [TAPPED_BEST]: 'W', [MAY_TAP]: 'W', [UNTAPPED]: 'W', [TAPPED_NEXT]: 'W' });
        const landEntry = entry([TAPPED_BEST, TAPPED_NEXT]);
        const white = {
          cards: made,
          poolIds: [...spells.filter((_, i) => i % 2 === 0), ...lands].map((c) => c.summary.id as number),
          landEntry,
        };
        expect(taken({ ...white, corpus: slotsFor(1) })).toEqual([MAY_TAP]);
        expect(taken({ ...white, corpus: slotsFor(2) })).toEqual([MAY_TAP, UNTAPPED]);
      });

      it('stops at the count the decks run, then takes the best of the rest', () => {
        const landEntry = entry([TAPPED_BEST, MAY_TAP]);
        const all = making({ [TAPPED_BEST]: 'WU', [MAY_TAP]: 'WU', [UNTAPPED]: 'U', [TAPPED_NEXT]: 'U' });
        // 0.8 + 0.4 of a tapped land a deck rounds to one: the second waits behind a land played less.
        const one = played({ [MAY_TAP]: rates(0.4), [UNTAPPED]: rates(0.3), [TAPPED_NEXT]: rates(0.2) });
        expect(taken({ cards: all, rates: one, corpus: slotsFor(2), landEntry })).toEqual([TAPPED_BEST, UNTAPPED]);
        // 0.8 + 0.78 rounds to two.
        expect(taken({ cards: all, corpus: slotsFor(2), landEntry })).toEqual([TAPPED_BEST, MAY_TAP]);
      });

      it('from a collection, holds a tapped dual to the owned land it would replace, one under the floor being none', () => {
        const held = [...spells.map((c) => c.summary.id as number), UNTAPPED, TAPPED_NEXT];
        const own = {
          context: context({ ownership: { kind: 'account' }, ownershipMode: 'only' }),
          availability: availability({ owned: new Map(held.map((id) => [id, 1])), builtDecks: [] }, new Map()),
          poolIds: held,
          landEntry: entry([TAPPED_NEXT]),
          corpus: slotsFor(1),
        };
        const ask = (untapped: string, untappedRate: number, tappedRate: number) =>
          taken({
            ...own,
            cards: making({ [UNTAPPED]: untapped, [TAPPED_NEXT]: 'WU' }),
            rates: played({ [UNTAPPED]: rates(untappedRate), [TAPPED_NEXT]: rates(tappedRate) }),
          });
        expect(ask('U', 0.6, 0.7)).toEqual([TAPPED_NEXT]);
        expect(ask('WU', 0.6, 0.7)).toEqual([UNTAPPED]);
        // Under the floor Build wouldn't take the untapped land, so nothing stands in the tapped one's way.
        expect(ask('WU', 0, 0.7)).toEqual([TAPPED_NEXT]);
      });

      it('counts lands alone toward the count, not a spell with a tapped land on its back', () => {
        // Spell 1 goes in first; production lists such a spell among the tapped cards too.
        const spell = 1;
        const made = making({ [TAPPED_BEST]: 'WU', [UNTAPPED]: 'U' });
        const result = buildDeck(input({ cards: made, corpus: slotsFor(1), landEntry: entry([TAPPED_BEST, spell]) }));
        expect(deckIds(result)).toContain(spell);
        expect(nonbasicLands(result)).toEqual([TAPPED_BEST]);
      });

      it('holds to the count under the floor too, where a land goes in because basics leave a colour short', () => {
        const held = [...spells.map((c) => c.summary.id as number), TAPPED_BEST, UNTAPPED, TAPPED_NEXT];
        const ask = (tappedNextRate: number) =>
          taken({
            context: context({ ownership: { kind: 'account' }, ownershipMode: 'only' }),
            availability: availability({ owned: new Map(held.map((id) => [id, 1])), builtDecks: [] }, new Map()),
            poolIds: held,
            cards: making({ [TAPPED_BEST]: 'WU', [UNTAPPED]: 'U', [TAPPED_NEXT]: 'WU' }),
            rates: played({ [TAPPED_BEST]: rates(0.8), [TAPPED_NEXT]: rates(tappedNextRate), [UNTAPPED]: rates(0.3) }),
            landEntry: entry([TAPPED_BEST, TAPPED_NEXT]),
            corpus: slotsFor(2),
            // No land reaches this floor, and 34 basics can't give white and blue 25 sources each.
            scoring: { ...TEST_SCORING, build: { ...TEST_SCORING.build, qualityFloor: 1, colourSourceCaps: [null, null, 25] } },
          });
        // 0.8 + 0.4 a deck is one tapped land, so the better played second one waits; 0.8 + 0.75 is two.
        expect(ask(0.4)).toEqual([TAPPED_BEST, UNTAPPED]);
        expect(ask(0.75)).toEqual([TAPPED_BEST, TAPPED_NEXT]);
      });

      it('goes past the count when nothing else makes a colour still short', () => {
        const landEntry = entry([TAPPED_BEST, TAPPED_NEXT]);
        const rare = played({ [TAPPED_BEST]: rates(0.1), [TAPPED_NEXT]: rates(0.1) });
        expect(taken({ cards: making({ [TAPPED_BEST]: 'U', [TAPPED_NEXT]: 'U' }), rates: rare, corpus: slotsFor(2), landEntry })).toEqual([
          TAPPED_BEST,
          TAPPED_NEXT,
        ]);
      });

      it('with no colour short takes the best land that can enter untapped, never a tapped one', () => {
        // A cap of one source a colour: basics-worth of blue and white from two lands leaves neither short.
        const scoring = { ...TEST_SCORING, build: { ...TEST_SCORING.build, colourSourceCaps: [1, 1, 1, 1, 1, 1] } };
        const dual = card(UNTAPPED, 'Dual', 'Land', { manaCost: '', identity: WU, producedMana: 'WU' });
        const made = new Map(cards).set(UNTAPPED, dual);
        const ids = taken({ cards: made, scoring, corpus: slotsFor(2), landEntry: entry([TAPPED_BEST], [MAY_TAP]) });
        expect(ids).toEqual([MAY_TAP, UNTAPPED]);
      });

      it('counts the tapped lands the player kept', () => {
        const landEntry = entry([TAPPED_BEST, TAPPED_NEXT]);
        const all = making({ [TAPPED_BEST]: 'WU', [UNTAPPED]: 'U', [TAPPED_NEXT]: 'WU' });
        // 0.8 + 0.4 a deck: one, and the kept land is it.
        const one = played({ [TAPPED_BEST]: rates(0.8), [TAPPED_NEXT]: rates(0.4), [UNTAPPED]: rates(0.3) });
        const kept = context({
          deck: { commanders: [COMMANDER as CardId], cards: [{ cardId: TAPPED_NEXT as CardId, quantity: 1, section: 'main' }] },
        });
        expect(taken({ cards: all, rates: one, corpus: slotsFor(2), landEntry })).toEqual([TAPPED_BEST, UNTAPPED]);
        expect(taken({ cards: all, rates: one, corpus: slotsFor(2), landEntry, context: kept })).toEqual([UNTAPPED, TAPPED_NEXT]);
      });

      it("reads the colours' rates until the commander's decks count, and nothing for a card with no rate", () => {
        const landEntry = entry([TAPPED_BEST]);
        const all = making({ [TAPPED_BEST]: 'WU', [UNTAPPED]: 'U' });
        const typical = (baseline: number): CardPlayRates => ({ ...rates(0), baseline, commanderDeckCount: 0, commanderRate: null });
        const ask = (tapped: CardPlayRates | null) => {
          const over = played({ [UNTAPPED]: typical(0.1) });
          if (tapped) over.set(TAPPED_BEST, tapped);
          else over.delete(TAPPED_BEST);
          // With no decks the land counts are the typical ones: one nonbasic land here too.
          const build = { ...TEST_SCORING.build, landCounts: Array(6).fill(36), basicLandCounts: Array(6).fill(35) };
          return taken({
            cards: all,
            rates: over,
            corpus: { ...corpus, effectiveDeckCount: 0 },
            scoring: { ...TEST_SCORING, build },
            landEntry,
          });
        };
        expect(ask(typical(0.7))).toEqual([TAPPED_BEST]);
        expect(ask(typical(0.4))).toEqual([UNTAPPED]);
        // A few decks of its own say nothing yet: the land still reads the colours' rate.
        expect(ask({ ...typical(0.4), commanderDeckCount: 5, commanderRate: { inclusion: 0.9, synergy: 0.5 } })).toEqual([UNTAPPED]);
        // No rate scores like a typical card, over the untapped land, and adds nothing to the count.
        expect(ask(null)).toEqual([UNTAPPED]);
      });

      it('counts what the decks run, not what the budget or the collection leaves', () => {
        const landEntry = entry([TAPPED_BEST, TAPPED_NEXT]);
        const made = making({ [TAPPED_BEST]: 'WU', [UNTAPPED]: 'U', [TAPPED_NEXT]: 'WU' });
        const half = played({ [TAPPED_BEST]: rates(0.4), [TAPPED_NEXT]: rates(0.4), [UNTAPPED]: rates(0.3) });
        // 0.4 + 0.4 a deck is one tapped land, though the dear one is over the card cap.
        const dear = made.get(TAPPED_BEST)!;
        const priced = new Map(made).set(TAPPED_BEST, {
          ...dear,
          summary: { ...dear.summary, price: { ...dear.summary.price!, usd: 50 } },
        });
        const capped = context({ budget: { cardCapUsd: 5 } });
        expect(taken({ cards: priced, rates: half, corpus: slotsFor(1), landEntry, context: capped })).toEqual([TAPPED_NEXT]);
        // The same from a collection that holds one of them.
        const held = [...spells.map((c) => c.summary.id as number), UNTAPPED, TAPPED_NEXT];
        const own = {
          context: context({ ownership: { kind: 'account' }, ownershipMode: 'only' }),
          availability: availability({ owned: new Map(held.map((id) => [id, 1])), builtDecks: [] }, new Map()),
          poolIds: held,
          scoring: { ...TEST_SCORING, build: { ...TEST_SCORING.build, qualityFloor: 0 } },
        };
        expect(taken({ ...own, cards: made, rates: half, corpus: slotsFor(1), landEntry, fillIds: landIds })).toEqual([TAPPED_NEXT]);
      });

      it('holds lands bought for a colour to the same rule', () => {
        const landEntry = entry([TAPPED_BEST, MAY_TAP]);
        const made = making({ [TAPPED_BEST]: 'WU', [MAY_TAP]: 'WU', [UNTAPPED]: 'U' });
        const one = played({ [MAY_TAP]: rates(0.4), [UNTAPPED]: rates(0.3) });
        const held = spells.map((c) => c.summary.id as number);
        const result = taken({
          context: context({ ownership: { kind: 'account' }, ownershipMode: 'only', buyFor: ['sources:U'] }),
          availability: availability({ owned: new Map(held.map((id) => [id, 1])), builtDecks: [] }, new Map()),
          poolIds: held,
          fillIds: landIds,
          cards: made,
          rates: one,
          corpus: slotsFor(2),
          landEntry,
        });
        expect(result).toEqual([TAPPED_BEST, UNTAPPED]);
      });

      it('reads a build that says nothing of how lands enter as every land untapped', () => {
        const made = making(Object.fromEntries(landIds.slice(0, 5).map((id) => [id, 'U'])));
        const plain = buildDeck(input({ cards: made }));
        expect(nonbasicLands(plain).length).toBeGreaterThan(0);
        expect(buildDeck(input({ cards: made, landEntry: null }))).toEqual(plain);
        expect(buildDeck(input({ cards: made, landEntry: entry([]) }))).toEqual(plain);
        expect(buildDeck(input({ cards: made, landEntry: entry([], landIds) }))).toEqual(plain);
      });

      it('builds the same deck every time within the budget, whatever the tries', () => {
        const usdOf = (id: number) => (id % 5 === 0 ? 4 : 0.1);
        const priced = new Map(
          [...making(Object.fromEntries(landIds.map((id, i) => [id, i < 10 ? 'WU' : 'U'])))].map(
            ([id, c]) => [id, { ...c, summary: { ...c.summary, price: { ...cards.get(1)!.summary.price!, usd: usdOf(id) } } }] as const,
          ),
        );
        const ask = () =>
          buildDeck(input({ context: context({ budget: { spendLeftUsd: 20 } }), cards: priced, landEntry: entry(landIds.slice(0, 10)) }));
        const result = ask();
        expect(ask()).toEqual(result);
        expect(result.feasibility.open).toBe(0);
        expect(deckIds(result).reduce((sum, id) => sum + usdOf(id), 0)).toBeLessThanOrEqual(20);
      });
    });
  });

  it("doesn't give one demanding card the basics of the many", () => {
    // A blue 3-drop needing {U}{U}{U} sets a blue target no split can meet beside white's. Evening the two shortfalls
    // out would favour blue, though most of the deck's cards need {W}{W}.
    const hungry = card(150, 'Blue Hunger', 'Sorcery', { manaCost: '{U}{U}{U}', manaValue: 3, identity: 2 });
    const mostlyWhite = new Map(cards).set(150, hungry);
    for (const c of spells.slice(0, 60)) {
      mostlyWhite.set(c.summary.id, { ...c, colorIdentity: 1, summary: { ...c.summary, manaCost: '{W}{W}' } });
    }
    const result = buildDeck(
      input({
        cards: mostlyWhite,
        context: context({ deck: { commanders: [COMMANDER as CardId], cards: [{ cardId: 150 as CardId, quantity: 1, section: 'main' }] } }),
      }),
    );
    const held = (name: string) => result.basics.find((b) => b.card.name === name)?.quantity ?? 0;
    expect(held('Plains')).toBeGreaterThanOrEqual(held('Island'));
    // Hanna costs {1}{W}{U}: however few the blue cards, the commander keeps its Islands.
    expect(held('Island')).toBeGreaterThan(0);
  });

  it("never pays for one partner's lands with the other's", () => {
    // By the targets it's 12 Plains and 8 Islands, neither partner quite at its own. A 13th Plains would cast more of
    // the deck and lift the white partner, the one further under, at the blue one's cost.
    const [white, blue] = [1001 as CardId, 1002 as CardId];
    const partners = new Map(cards)
      .set(white, card(white, 'White Partner', 'Legendary Creature', { manaCost: '{W}{W}', manaValue: 2 }))
      .set(blue, card(blue, 'Blue Partner', 'Legendary Creature', { manaCost: '{2}{U}{U}', manaValue: 4, identity: 2 }));
    for (const [i, c] of spells.entries()) {
      const cost = i % 2 === 0 ? { manaCost: '{W}{W}', manaValue: 2 } : { manaCost: '{U}', manaValue: 1 };
      partners.set(c.summary.id, { ...c, summary: { ...c.summary, ...cost } });
    }
    for (const c of lands.slice(0, 10)) partners.set(c.summary.id, { ...c, summary: { ...c.summary, producedMana: 'WU' } });
    const result = buildDeck(input({ cards: partners, context: context({ deck: { commanders: [white, blue], cards: [] } }) }));
    expect(result.basics.map((b) => `${b.card.name}:${b.quantity}`)).toEqual(['Plains:12', 'Island:8']);
  });

  it('caps the colour source targets: past the cap, basics follow the mana symbols', () => {
    // With a cap of 1, one basic of each colour meets both targets; the rest split by symbols as before.
    const scoring = { ...TEST_SCORING, build: { ...TEST_SCORING.build, colourSourceCaps: [1, 1, 1, 1, 1, 1] } };
    const result = buildDeck(input({ scoring }));
    const symbols = new Map<string, number>();
    for (const id of [COMMANDER, ...deckIds(result).filter((id) => id < 200)]) {
      for (const [colour, n] of manaSymbols(cards.get(id)!.summary.manaCost ?? '')) symbols.set(colour, (symbols.get(colour) ?? 0) + n);
    }
    const rest = splitBasics(basicCount(result) - 2, WU, symbols);
    expect(Object.fromEntries(result.basics.map((b) => [b.card.name, b.quantity]))).toEqual({
      Plains: (rest.get('W') ?? 0) + 1,
      Island: (rest.get('U') ?? 0) + 1,
    });
  });

  it('keeps the cards it is given and scores them against the rest', () => {
    const kept = spells[79]!.summary.id;
    const result = buildDeck(
      input({ context: context({ deck: { commanders: [COMMANDER as CardId], cards: [{ cardId: kept, quantity: 1, section: 'main' }] } }) }),
    );
    const keptCard = result.groups.flatMap((g) => g.cards).find((c) => c.card.id === kept);
    expect(keptCard?.origin).toBe('kept');
    expect(deckIds(result).length + basicCount(result)).toBe(99);
  });

  it("takes the bracket's Game Changers before card types can crowd them out (T144)", () => {
    // Two mid-ranked instants are Game Changers; asking for nearly every spell to be a creature fills the deck with
    // creatures before the best-by-score fill reaches them.
    const gameChangers = [40, 42];
    const gcCards = new Map(cards);
    for (const id of gameChangers) gcCards.set(id, { ...cards.get(id)!, summary: { ...cards.get(id)!.summary, gameChanger: true } });
    const ids = deckIds(buildDeck(input({ cards: gcCards, statTargets: statTargets({ creature: 60 }) })));
    expect(ids).toEqual(expect.arrayContaining(gameChangers));
    // Below bracket 3 none go in first.
    const atTwo = deckIds(
      buildDeck(input({ cards: gcCards, context: context({ bracket: 2 }), statTargets: statTargets({ creature: 60 }) })),
    );
    expect(atTwo.filter((id) => gameChangers.includes(id))).toEqual([]);
  });

  it('never breaks a bracket rule: Game Changers, mass land denial, extra turns, combos above the bracket', () => {
    const gameChangers = [1, 3, 5, 7, 9];
    const gcCards = new Map(cards);
    for (const id of gameChangers) {
      const c = cards.get(id)!;
      gcCards.set(id, { ...c, summary: { ...c.summary, gameChanger: true } });
    }
    const facts = {
      rules,
      cards: { massLandDenial: new Set([2]), extraTurns: new Set([4, 6, 8]) },
      combos: [
        {
          variantId: 'c1',
          pieces: [10, 11],
          minBracket: 4,
          results: ['Win the game'],
          contextualResults: [],
          templateNames: [],
          missing: null,
        },
        {
          variantId: 'c2',
          pieces: [12, 13],
          minBracket: 3,
          results: ['Win the game'],
          contextualResults: [],
          templateNames: [],
          missing: null,
        },
      ],
    };
    const result = buildDeck(input({ cards: gcCards, bracketFacts: facts }));
    const ids = new Set(deckIds(result));
    expect(gameChangers.filter((id) => ids.has(id))).toHaveLength(3);
    expect(ids.has(2)).toBe(false);
    expect([4, 6, 8].filter((id) => ids.has(id))).toHaveLength(2);
    expect(ids.has(10) && ids.has(11)).toBe(false);
    expect(ids.has(12) && ids.has(13)).toBe(true);
    expect(result.estimatedBracket).toBeLessThanOrEqual(3);
    expect(result.bracketSignals.comboBracket).toBe(3);

    const bracket4 = buildDeck(input({ cards: gcCards, bracketFacts: facts, context: context({ bracket: 4 }) }));
    const ids4 = new Set(deckIds(bracket4));
    expect(gameChangers.every((id) => ids4.has(id)) && ids4.has(2) && ids4.has(10) && ids4.has(11)).toBe(true);
  });

  it('keeps each Game Changer category within its limit, kept cards counted', () => {
    // Bracket 4 under the December 2026 limits; spells 1 to 5 are Permanent Fast Mana, 7 to 11 tutors.
    const fastMana = [1, 2, 3, 4, 5];
    const tutors = [7, 8, 9, 10, 11];
    const gcCards = new Map(cards);
    for (const id of [...fastMana, ...tutors]) {
      const c = cards.get(id)!;
      gcCards.set(id, { ...c, summary: { ...c.summary, gameChanger: true } });
    }
    const facts = {
      rules: {
        ...rules,
        gameChangerLimits: { '1': 0, '2': 0, '3': 3, '4': 6 },
        categoryLimits: { permanent_fast_mana: { '1': 0, '2': 0, '3': 0, '4': 3 } },
      },
      cards: {
        massLandDenial: new Set<number>(),
        extraTurns: new Set<number>(),
        gameChangerCategories: new Map<number, string>([
          ...fastMana.map((id) => [id, 'permanent_fast_mana'] as const),
          ...tutors.map((id) => [id, 'tutors'] as const),
        ]),
      },
      combos: [],
    };
    const at = (bracket: 3 | 4, kept: number[] = []) => {
      const result = buildDeck(
        input({
          cards: gcCards,
          bracketFacts: facts,
          context: context({
            bracket,
            deck: {
              commanders: [COMMANDER as CardId],
              cards: kept.map((id) => ({ cardId: id as CardId, section: 'main' as const, quantity: 1 })),
            },
          }),
        }),
      );
      const ids = new Set(deckIds(result));
      return {
        result,
        fastMana: fastMana.filter((id) => ids.has(id)).length,
        gameChangers: [...fastMana, ...tutors].filter((id) => ids.has(id)).length,
      };
    };
    expect(at(4).fastMana).toBe(3);
    expect(at(4).gameChangers).toBe(6);
    expect(at(3).fastMana).toBe(0);
    expect(at(3).gameChangers).toBe(3);
    // Four kept fast mana: the build adds no more of them and reads over bracket 4.
    const over = at(4, fastMana.slice(0, 4));
    expect(over.fastMana).toBe(4);
    expect(over.result.estimatedBracket).toBe(5);
  });

  it('leaves out kept cards no deck under these commanders may hold', () => {
    const red = card(400, 'Red Card', 'Instant', { identity: 4, colorIdentity: 'R' });
    const banned = { ...card(401, 'Banned Card', 'Instant', { identity: WU }), legal: false };
    const keptCards = new Map([...cards, [400, red], [401, banned]]);
    const kept = context({
      deck: {
        commanders: [COMMANDER as CardId],
        cards: [400, 401, 1].map((id) => ({ cardId: id as CardId, quantity: 1, section: 'main' as const })),
      },
    });
    const ids = deckIds(buildDeck(input({ cards: keptCards, context: kept })));
    expect(ids).toContain(1);
    expect(ids).not.toContain(400);
    expect(ids).not.toContain(401);
  });

  it('lists the combos the build is one card short of that the bracket allows', () => {
    const facts = {
      rules,
      cards: { massLandDenial: new Set<number>(), extraTurns: new Set<number>() },
      combos: [
        {
          variantId: 'near',
          pieces: [1, 79],
          minBracket: 2,
          results: ['Win the game'],
          contextualResults: [],
          templateNames: [],
          missing: 79,
        },
      ],
    };
    const result = buildDeck(input({ bracketFacts: facts }));
    expect(result.combos.map((c) => [c.id, c.card.id])).toEqual([['near', 79]]);
  });

  it('passes Deck stats on roles, card types and colours when every card is available', () => {
    // Half the lands make both colours, as a real pool's duals do; card types and the curve asked for as Deck stats would.
    const duals = new Map(cards);
    for (const l of lands.slice(0, 15))
      duals.set(
        l.summary.id as number,
        card(l.summary.id as number, l.summary.name, 'Land', { manaCost: '', identity: WU, producedMana: 'WU' }),
      );
    const targets = statTargets({ creature: 30, instant: 30 }, [0, 11, 11, 11, 10, 10, 10, 0]);
    const result = buildDeck(input({ cards: duals, statTargets: targets }));
    const main = [
      ...deckIds(result).map((id) => ({ card: toTallyCard(duals.get(id)!.summary, roles.get(id) ?? []), quantity: 1 })),
      ...result.basics.map((b) => ({ card: toTallyCard(b.card, []), quantity: b.quantity })),
    ];
    const report = gradeDeck(buildTally(main, [toTallyCard(commander.summary, [])]), targets, {
      chosen: 3,
      signals: {
        gameChangerCount: 0,
        gameChangerCategoryIds: {},
        massLandDenialIds: [],
        extraTurnIds: [],
        comboBracket: null,
        powerBracket: null,
        competitiveShare: null,
        liftIds: [],
        extraTurnLoop: false,
      },
      combos: [],
      overBracketAdds: new Map(),
    });
    const off = report.stats.filter((line) => line.group !== 'mana' && !line.ok).map((line) => `${line.key} ${line.value}/${line.target}`);
    expect(off).toEqual([]);
  });

  it('leaves Fix nothing to do: a fresh build is in line on every line Fix counts', () => {
    const duals = new Map(cards);
    for (const l of lands.slice(0, 15))
      duals.set(
        l.summary.id as number,
        card(l.summary.id as number, l.summary.name, 'Land', { manaCost: '', identity: WU, producedMana: 'WU' }),
      );
    const targets = statTargets({ creature: 30, instant: 30 }, [0, 11, 11, 11, 10, 10, 10, 0]);
    const result = buildDeck(input({ cards: duals, statTargets: targets }));
    const picked = result.groups.flatMap((g) => g.cards);
    const fixCard = (summary: CardSummary, score: number): FixCard => ({
      card: summary,
      roles: roles.get(summary.id) ?? [],
      score,
      owned: null,
    });
    const deck = [...picked.map((c) => fixCard(c.card, c.score.total)), ...result.basics.map((b) => fixCard(b.card, 0))];
    const inDeck = new Set(deck.map((c) => c.card.id as number));
    const main = [
      ...picked.map((c) => ({ card: toTallyCard(c.card, roles.get(c.card.id) ?? []), quantity: 1 })),
      ...result.basics.map((b) => ({ card: toTallyCard(b.card, []), quantity: b.quantity })),
    ];
    // Every card the build passed over may come in, and so may the basic lands.
    const ins = [
      ...[...spells, ...lands]
        .filter((c) => !inDeck.has(c.summary.id))
        .map((c) => fixCard(duals.get(c.summary.id)!.summary, playRates.get(c.summary.id)?.commanderRate?.inclusion ?? 0)),
      ...[plains, island].map((c) => fixCard(c.summary, 0)),
    ];
    const moves = planFixes({
      tally: buildTally(main, [toTallyCard(commander.summary, [])]),
      targets,
      bracket: { chosen: 3, signals: result.bracketSignals, combos: [], overBracketAdds: new Map() },
      pool: { ins, deck },
      skipped: [],
      choices: {},
      addedIds: [],
      protectedIds: [],
      illegalIds: [],
    });
    expect(moves.map((m) => `${m.line}: ${m.in.name} for ${m.out.name}`)).toEqual([]);
  });

  it('counts a land that draws cards toward the role: the role stays inside its band', () => {
    // Every land cycles and a fifth of the spells draw: by play rate the lands alone would put 16 more in the role.
    const DRAW = 'draw-role';
    const drawSpells = spells.filter((_, i) => i % 5 === 1).map((c) => c.summary.id as number);
    const landIds = lands.map((c) => c.summary.id as number);
    const withDraw = new Map<number, readonly string[]>([
      ...roles,
      ...[...drawSpells, ...landIds].map((id): [number, string[]] => [id, [DRAW]]),
    ]);
    const target = 7;
    const result = buildDeck(
      input({
        roles: withDraw,
        roleTargets: [
          { roleId: RAMP, label: 'Ramp', target: 10 },
          { roleId: DRAW, label: 'Draw', target },
        ],
      }),
    );
    const drawing = deckIds(result).filter((id) => withDraw.get(id)?.includes(DRAW)).length;
    expect(drawing).toBeLessThanOrEqual(target * (1 + STAT_TOLERANCE_SHARE));
  });

  describe('from a collection', () => {
    const owned = new Map([...spells.slice(0, 30), ...lands.slice(0, 5)].map((c) => [c.summary.id as number, 1]));
    const available = availability({ owned, builtDecks: [] }, new Map());
    const collection = context({ ownership: { kind: 'account' }, ownershipMode: 'only' });
    const ownedPool = [...owned.keys()];
    const openPool = [...spells, ...lands].map((c) => c.summary.id as number);

    it('picks only owned cards and says what stays open', () => {
      const result = buildDeck(input({ context: collection, availability: available, poolIds: ownedPool }));
      // The 30 owned spells hold three ramp cards against a target of 10.
      expect(result.feasibility.collectionGaps).toContain(RAMP);
      const ids = deckIds(result);
      expect(ids.every((id) => owned.has(id))).toBe(true);
      expect(ids.filter((id) => id < 200)).toHaveLength(30);
      expect(result.feasibility).toMatchObject({ slots: 99, filled: 30 + 5 + basicCount(result), filledByValue: 0, open: 33 });
      expect(basicCount(result)).toBe(31);
      expect(result.fillCost).toBeUndefined();
    });

    it('names the curve as a gap only when the curve line is off (T144)', () => {
      // The 30 owned spells cost 1 to 6, five each. Asking for 8 six-drops leaves that bar short with 1.5 cards out of
      // place: the line is in line. Asking for 25 puts 10 out of place.
      const gaps = (sixes: number) =>
        buildDeck(
          input({
            context: collection,
            availability: available,
            poolIds: ownedPool,
            statTargets: statTargets({}, [0, 5, 5, 5, 5, 5, sixes, 0]),
          }),
        ).feasibility.collectionGaps;
      expect(gaps(8)).not.toContain(CURVE_LINE);
      expect(gaps(25)).toContain(CURVE_LINE);
    });

    it('never shows one owned copy twice through a twin standing in', () => {
      // Lands 200 and 201 are twins and the player owns one copy of 200: it can fill one slot, for either card.
      const twinned = availability(
        { owned, builtDecks: [] },
        new Map([
          [200, 200],
          [201, 200],
        ]),
      );
      const result = buildDeck(input({ context: collection, availability: twinned, standIns: cards, poolIds: [...ownedPool, 201] }));
      expect(deckIds(result).filter((id) => id === 200)).toHaveLength(1);
    });

    it('fills spell slots past the quality floor, but leaves weak nonbasic lands to basics while basics stay in their band', () => {
      const scoring = { ...TEST_SCORING, build: { ...TEST_SCORING.build, qualityFloor: 1 } };
      // These decks run 34 basics: 36 of them is inside the band.
      const result = buildDeck(
        input({ context: collection, availability: available, poolIds: ownedPool, scoring, corpus: { ...corpus, basicLandCount: 34 } }),
      );
      const ids = deckIds(result);
      expect(ids.filter((id) => id < 200)).toHaveLength(30);
      expect(ids.filter((id) => id >= 200)).toHaveLength(0);
      expect(basicCount(result)).toBe(result.landTarget);
      expect(result.feasibility.collectionGaps).not.toContain('basicLands');
    });

    it('takes owned lands under the floor rather than push basics over their band, as Fix would', () => {
      const scoring = { ...TEST_SCORING, build: { ...TEST_SCORING.build, qualityFloor: 1 } };
      // 20 basics is the target and 24 the top of the band: every owned land goes in, and five are not enough.
      const result = buildDeck(input({ context: collection, availability: available, poolIds: ownedPool, scoring }));
      expect(deckIds(result).filter((id) => id >= 200)).toHaveLength(5);
      expect(basicCount(result)).toBe(31);
      expect(result.feasibility.collectionGaps).toContain('basicLands');
    });

    it('takes an owned land under the floor that makes a colour basics leave short', () => {
      const scoring = { ...TEST_SCORING, build: { ...TEST_SCORING.build, qualityFloor: 1, colourSourceCaps: [null, null, 25] } };
      // 34 basics are fine by their band, but 36 land slots can't give white and blue 25 sources each without duals.
      const duals = lands.slice(0, 5).map((c) => ({ ...c, summary: { ...c.summary, producedMana: 'WU' } }));
      const withDuals = new Map([...cards, ...duals.map((c) => [c.summary.id as number, c] as const)]);
      const result = buildDeck(
        input({
          context: collection,
          availability: available,
          poolIds: ownedPool,
          scoring,
          cards: withDuals,
          corpus: { ...corpus, basicLandCount: 34 },
        }),
      );
      expect(deckIds(result).filter((id) => id >= 200).length).toBeGreaterThan(0);
    });

    it('buys for a line the player opened once the owned cards run out, best first', () => {
      const buying = context({ ownership: { kind: 'account' }, ownershipMode: 'only', buyFor: [RAMP] });
      const result = buildDeck(input({ context: buying, availability: available, poolIds: ownedPool, fillIds: openPool }));
      const bought = result.groups.flatMap((g) => g.cards).filter((c) => c.origin === 'fill');
      // Three of the eight ramp spells are owned; the other five are bought, and nothing else is.
      expect(bought.map((c) => c.card.id as number).sort((a, b) => a - b)).toEqual([36, 46, 56, 66, 76]);
      expect(bought.every((c) => c.owned === null)).toBe(true);
      expect(result.feasibility.collectionGaps).not.toContain(RAMP);
      expect(result.feasibility.filledByValue).toBe(5);
      expect(result.fillCost).toEqual({ usd: 5, cards: 5, asOf: '2026-10-06T00:00:00Z' });
    });

    it('buys nothing for a line the collection fills, or without the open pool', () => {
      const buying = context({ ownership: { kind: 'account' }, ownershipMode: 'only', buyFor: [RAMP] });
      const filled = buildDeck(
        input({
          context: buying,
          availability: available,
          poolIds: ownedPool,
          fillIds: openPool,
          corpus: { ...corpus, roleProfile: { [RAMP]: 3 } },
        }),
      );
      expect(filled.feasibility.filledByValue).toBe(0);
      expect(buildDeck(input({ context: buying, availability: available, poolIds: ownedPool })).feasibility.filledByValue).toBe(0);
    });

    it('does not call a line over its band a gap: more cards would not help', () => {
      // A target of one ramp card; the collection's spells all go in, three ramp cards among them.
      const result = buildDeck(
        input({ context: collection, availability: available, poolIds: ownedPool, corpus: { ...corpus, roleProfile: { [RAMP]: 1 } } }),
      );
      expect(deckIds(result).filter((id) => (roles.get(id) ?? []).includes(RAMP))).toHaveLength(3);
      expect(result.feasibility.collectionGaps).not.toContain(RAMP);
    });

    it('fills the open slots with unowned cards by value, with a running total', () => {
      const result = buildDeck(
        input({ context: collection, availability: available, poolIds: ownedPool, fillIds: openPool, fill: 'value' }),
      );
      const fills = result.groups.flatMap((g) => g.cards).filter((c) => c.origin === 'fill');
      expect(fills.length).toBe(result.feasibility.filledByValue);
      expect(fills.every((c) => !owned.has(c.card.id))).toBe(true);
      expect(result.fillCost).toEqual({ usd: fills.length, cards: fills.length, asOf: '2026-10-06T00:00:00Z' });
      expect(result.feasibility.open).toBe(99 - result.feasibility.filled - result.feasibility.filledByValue);
    });
  });
});

describe('buildDeck with a budget (T091)', () => {
  const owned = new Map([...spells.slice(0, 30), ...lands.slice(0, 5)].map((c) => [c.summary.id as number, 1]));
  const available = availability({ owned, builtDecks: [] }, new Map());
  const ownedPool = [...owned.keys()];
  const openPool = [...spells, ...lands].map((c) => c.summary.id as number);
  const collection = (budget: RecContext['budget'], over: Partial<RecContext> = {}) =>
    context({ ownership: { kind: 'account' }, ownershipMode: 'first', ...(budget ? { budget } : {}), ...over });
  const spent = (result: ReturnType<typeof buildDeck>) =>
    result.groups.flatMap((g) => g.cards).reduce((sum, c) => sum + (c.owned === null ? (c.card.price?.usd ?? 0) : 0), 0);

  it('build spend decrements and total stays within spend', () => {
    // Every card costs $1 without a collection: $10 places ten cards, basics take the land slots, the rest stays open.
    const result = buildDeck(input({ context: context({ budget: { spendLeftUsd: 10 } }) }));
    expect(deckIds(result)).toHaveLength(10);
    expect(spent(result)).toBe(10);
    expect(result.feasibility.open).toBeGreaterThan(0);
    // From a collection, owned cards cost nothing and $3 buys three more.
    const fromCollection = buildDeck(
      input({ context: collection({ spendLeftUsd: 3 }), availability: available, poolIds: ownedPool, fillIds: openPool }),
    );
    expect(fromCollection.feasibility.filledByValue).toBe(3);
    expect(fromCollection.fillCost).toEqual({ usd: 3, cards: 3, asOf: '2026-10-06T00:00:00Z' });
  });

  it("spends the chosen store's prices, scoring every card as at TCGplayer", () => {
    // A store asking $2 for the odd-numbered cards: the same $10 buys a different deck.
    const usd = new Map([...cards.keys()].map((id) => [id, id % 2 === 1 ? 2 : 1]));
    const pricing = storePricing('cardkingdom', { asOf: '2026-10-06T00:00:00Z' as IsoDateTime, usd });
    const budgeted = context({ budget: { spendLeftUsd: 10 } });
    const atTcgplayer = buildDeck(input({ context: budgeted }));
    const atStore = buildDeck(input({ context: budgeted, cards: pricing.ranks(cards) }));
    expect(spent(atStore)).toBeLessThanOrEqual(10);
    expect(deckIds(atStore)).not.toEqual(deckIds(atTcgplayer));
    const scores = (result: ReturnType<typeof buildDeck>) =>
      new Map(result.groups.flatMap((g) => g.cards).map((c) => [c.card.id as number, c.score.total]));
    const tcgplayer = scores(atTcgplayer);
    for (const [id, score] of scores(atStore)) if (tcgplayer.has(id)) expect(score).toBe(tcgplayer.get(id));
    // Without a budget the store changes no pick at all.
    expect(deckIds(buildDeck(input({ cards: pricing.ranks(cards) })))).toEqual(deckIds(buildDeck(input())));
  });

  describe('pays for the commander', () => {
    const priced = new Map(cards).set(
      COMMANDER,
      card(COMMANDER, 'Hanna', 'Legendary Creature — Human', { manaCost: '{1}{W}{U}', identity: WU, colorIdentity: 'WU' }),
    );

    it('takes its price off the money to spend when the player has to buy it', () => {
      // $10 less the commander's $1 places nine $1 cards.
      const result = buildDeck(input({ context: context({ budget: { spendLeftUsd: 10 } }), cards: priced }));
      expect(deckIds(result)).toHaveLength(9);
      expect(spent(result)).toBe(9);
    });

    it('takes nothing for a commander the collection holds', () => {
      const held = availability({ owned: new Map([...owned, [COMMANDER, 1]]), builtDecks: [] }, new Map());
      const result = buildDeck(
        input({ context: collection({ spendLeftUsd: 3 }), cards: priced, availability: held, poolIds: ownedPool, fillIds: openPool }),
      );
      expect(result.feasibility.filledByValue).toBe(3);
    });

    it('takes its price from a collection that lacks it', () => {
      const result = buildDeck(
        input({ context: collection({ spendLeftUsd: 3 }), cards: priced, availability: available, poolIds: ownedPool, fillIds: openPool }),
      );
      expect(result.feasibility.filledByValue).toBe(2);
    });

    it('never holds the commander to the card cap, and never spends below nothing', () => {
      const result = buildDeck(input({ context: context({ budget: { spendLeftUsd: 0.5, cardCapUsd: 0.25 } }), cards: priced }));
      expect(deckIds(result)).toHaveLength(0);
    });
  });

  describe('is for a whole deck', () => {
    const NONLAND_SLOTS = 63;
    /** The best cards cost $5 and the rest 10 cents, so buying best first runs out of money long before the deck is full. */
    const priced = (usdOf: (id: number) => number | null) =>
      new Map(
        [...cards].map(([id, c]) => {
          // The commander stays unpriced: these are the prices of what the money buys.
          const usd = id === COMMANDER ? null : usdOf(id);
          return [id, { ...c, summary: { ...c.summary, price: usd === null ? null : { ...c.summary.price!, usd } } }] as const;
        }),
      );
    const steep = priced((id) => (id <= 20 ? 5 : 0.1));
    const spellIds = (result: ReturnType<typeof buildDeck>) => deckIds(result).filter((id) => id <= 80);

    it('keeps enough back to fill every slot, and spends the rest on the best cards', () => {
      const result = buildDeck(input({ context: context({ budget: { spendLeftUsd: 30 } }), cards: steep }));
      expect(result.feasibility.open).toBe(0);
      expect(spellIds(result)).toHaveLength(NONLAND_SLOTS);
      expect(spent(result)).toBeLessThanOrEqual(30);
      // 63 spells of which 60 are 10 cents: at least three must be $5 ones, and $30 less the rest's 10 cents buys four.
      expect(spellIds(result).filter((id) => id <= 20)).toHaveLength(4);
    });

    it('fills as many slots as it can when the money is too little for a deck', () => {
      const result = buildDeck(input({ context: context({ budget: { spendLeftUsd: 2 } }), cards: steep }));
      expect(spellIds(result)).toHaveLength(20);
      expect(spent(result)).toBeCloseTo(2);
      expect(result.feasibility.open).toBe(NONLAND_SLOTS - 20);
    });

    it('still buys when every card costs more than a few fair shares', () => {
      // $6 over 79 slots is 8 cents a slot, and nothing costs under $1.
      const result = buildDeck(input({ context: context({ budget: { spendLeftUsd: 6 } }) }));
      expect(deckIds(result)).toHaveLength(6);
    });

    it('never counts on a card with no price', () => {
      const unpriced = priced((id) => (id > 70 ? null : id <= 20 ? 5 : 0.1));
      const result = buildDeck(input({ context: context({ budget: { spendLeftUsd: 100 } }), cards: unpriced }));
      expect(result.feasibility.open).toBe(0);
      expect(spellIds(result).every((id) => id <= 70)).toBe(true);
    });

    it('fills a collection build with owned cards for free before it holds money back', () => {
      const result = buildDeck(
        input({
          context: collection({ spendLeftUsd: 10 }),
          availability: available,
          poolIds: ownedPool,
          fillIds: openPool,
          cards: steep,
        }),
      );
      expect(result.feasibility.open).toBe(0);
      expect(spent(result)).toBeLessThanOrEqual(10);
    });

    it('buys many good cards rather than a few best ones and filler', () => {
      // Cards 1-10 are the best at $8; 11-60 nearly as good at $1; 61-80 the worst at 2 cents.
      const spread = priced((id) => (id <= 10 ? 8 : id <= 60 ? 1 : 0.02));
      const result = buildDeck(input({ context: context({ budget: { spendLeftUsd: 60 } }), cards: spread }));
      expect(result.feasibility.open).toBe(0);
      expect(spent(result)).toBeLessThanOrEqual(60);
      expect(spellIds(result).filter((id) => id > 10 && id <= 60).length).toBeGreaterThan(40);
    });

    it('is the build without a limit when the money never runs short', () => {
      const plenty = buildDeck(input({ context: context({ budget: { spendLeftUsd: 5000 } }), cards: steep }));
      expect(deckIds(plenty)).toEqual(deckIds(buildDeck(input({ cards: steep }))));
    });

    it('keeps back what the nonbasic lands need too', () => {
      const landsToo = priced((id) => (id <= 20 ? 5 : id >= 200 ? 0.2 : 0.1));
      const result = buildDeck(input({ context: context({ budget: { spendLeftUsd: 30 } }), cards: landsToo }));
      expect(result.feasibility.open).toBe(0);
      expect(spent(result)).toBeLessThanOrEqual(30);
      // 36 lands with 20 basics: sixteen nonbasic slots, which the money for spells alone would have left to basics.
      expect(deckIds(result).filter((id) => id >= 200 && id < 300)).toHaveLength(16);
    });

    it('leaves a build without a spend limit as it was', () => {
      const capped = (over: Partial<BuildInput>) => deckIds(buildDeck(input({ context: context({ budget: { cardCapUsd: 5 } }), ...over })));
      expect(capped({ cards: steep })).toEqual(capped({}));
    });
  });

  it('build owned over-cap cards stay', () => {
    const pricey = { ...spells[0]!, summary: { ...spells[0]!.summary, price: { ...spells[0]!.summary.price!, usd: 50 } } };
    const result = buildDeck(
      input({
        context: collection({ cardCapUsd: 0 }),
        availability: available,
        poolIds: ownedPool,
        fillIds: openPool,
        cards: new Map([...cards, [1, pricey]]),
      }),
    );
    expect(deckIds(result)).toContain(1);
    expect(deckIds(result).every((id) => owned.has(id))).toBe(true);
  });

  it('build with spend 0 places no unowned card', () => {
    // The budget stands in for the lines opened to buying: with $0, Ramp stays a gap.
    const result = buildDeck(
      input({
        context: collection({ spendLeftUsd: 0 }, { buyFor: [RAMP] }),
        availability: available,
        poolIds: ownedPool,
        fillIds: openPool,
      }),
    );
    expect(result.feasibility.filledByValue).toBe(0);
    expect(result.feasibility.collectionGaps).toContain(RAMP);
    const none = buildDeck(input({ context: context({ budget: { spendLeftUsd: 0 } }) }));
    expect(deckIds(none)).toEqual([]);
    expect(basicCount(none)).toBe(none.landTarget);
  });

  it('fills the gaps from unowned cards within a card cap', () => {
    const result = buildDeck(
      input({ context: collection({ cardCapUsd: 1 }), availability: available, poolIds: ownedPool, fillIds: openPool }),
    );
    expect(result.feasibility.collectionGaps).not.toContain(RAMP);
    expect(result.feasibility.filledByValue).toBeGreaterThan(0);
    const over = buildDeck(
      input({ context: collection({ cardCapUsd: 0.5 }), availability: available, poolIds: ownedPool, fillIds: openPool }),
    );
    expect(over.feasibility.filledByValue).toBe(0);
  });

  it('build combos count against spend', () => {
    const facts = {
      rules,
      cards: { massLandDenial: new Set<number>(), extraTurns: new Set<number>() },
      combos: [
        {
          variantId: 'near',
          pieces: [1, 79],
          minBracket: 2,
          results: ['Win the game'],
          contextualResults: [],
          templateNames: [],
          missing: 79,
        },
      ],
    };
    const offered = (budget: RecContext['budget']) => buildDeck(input({ context: context(budget ? { budget } : {}), bracketFacts: facts }));
    expect(offered({ cardCapUsd: 1 }).combos.map((c) => c.card.id)).toEqual([79]);
    // $10 goes on ten cards, Spell 01 among them; nothing is left for Spell 79.
    const broke = offered({ spendLeftUsd: 10 });
    expect(deckIds(broke)).toContain(1);
    expect(broke.combos).toEqual([]);
  });

  it('no budget is identical', () => {
    expect(buildDeck(input({ context: context({ budget: undefined }) }))).toStrictEqual(buildDeck(input()));
    const buying = context({ ownership: { kind: 'account' }, ownershipMode: 'only', buyFor: [RAMP] });
    const opened = (ctx: RecContext) => buildDeck(input({ context: ctx, availability: available, poolIds: ownedPool, fillIds: openPool }));
    expect(opened({ ...buying, budget: undefined })).toStrictEqual(opened(buying));
  });
});

describe("Build's scorer per mode and the pair gate (T127)", () => {
  // The live shape: a commander's own rates count in full from minDecks, and the EDHREC prior is on.
  const liveCorpus: RankCorpus = { ...corpus, settings: { ...TEST_CORPUS_SETTINGS, fullDecks: TEST_CORPUS_SETTINGS.minDecks } };
  const LIVE: ScoringConfig = { ...TEST_SCORING, skeleton: { ...TEST_SCORING.skeleton, edhrecPrior: true } };
  const month = '2026-12';
  const withBuild = (scoring: ScoringConfig, build: Partial<ScoringConfig['build']>): ScoringConfig => ({
    ...scoring,
    build: { ...scoring.build, ...build },
  });

  /** A v2 row that prefers the least played cards, so its build differs from the blend's. */
  const contrary = (): LearnedRanker => {
    const features = [...LEARNED_ADD_FEATURES_V2];
    const weights = features.map((f) => (f === 'commander rate (logit)' ? -1 : 0));
    return {
      version: 2,
      features,
      weights,
      mean: weights.map(() => 0),
      scale: weights.map(() => 1),
      calibration: { slope: 1, intercept: 0 },
      params: { tiltPriorDecks: 100, commanderBandPriorDecks: 20, newCardMonths: 6 },
      fittedOn: 'test',
    };
  };

  // A rarely played spell that pairs strongly with the ten most played ones, and pair weights for every spell.
  const RARE = 90;
  const rare = card(RARE, 'Rare Partner', 'Creature — Human');
  const GATE_MIN = 0.005;
  const RARE_RATE = 0.001;
  const STRONG_LIFT = 50;
  /** Deck cards weighted this heavily lean on the commander's own pairs alone. */
  const OWN_KEY_DECKS = 1_000_000;
  const pairRows = Array.from({ length: 10 }, (_, i) => [RARE, i + 1, STRONG_LIFT] as const);
  const pairCards = new Map([...cards, [RARE, rare]]);
  const pairRates = new Map([...playRates, [RARE, rates(RARE_RATE)]]);
  const pairWeights = (keyDecks: number) => new Map([...spells, rare].map((c) => [c.summary.id as number, { rate: 0.3, keyDecks }]));
  /** Scores led by pairs, so a strong pair puts the rare spell in. */
  const PAIR_LED: ScoringConfig = {
    ...LIVE,
    weights: { ...LIVE.weights, add: { ...LIVE.weights.add, corpus: 0.2, role: 0, deck: 0.8 } },
  };
  const paired = (over: Partial<BuildInput> = {}, own = false): BuildInput =>
    input({
      cards: pairCards,
      rates: pairRates,
      corpus: liveCorpus,
      poolIds: [...spells, rare, ...lands].map((c) => c.summary.id as number),
      affinity: {
        lifts: own ? { own: pmiIndex(pairRows), global: pmiIndex([]) } : { own: pmiIndex([]), global: pmiIndex(pairRows) },
        weights: pairWeights(own ? OWN_KEY_DECKS : 0),
      },
      scoring: PAIR_LED,
      ...over,
    });
  const gated = withBuild(PAIR_LED, { pairGatePlayedMin: GATE_MIN });

  it('parses a scoring row with or without the new keys, and refuses an unknown scorer', () => {
    expect(scoringConfigSchema.parse(TEST_SCORING).build).not.toHaveProperty('scorer');
    const set = withBuild(TEST_SCORING, { scorer: { collection: 'blend', allCards: 'learned' }, pairGatePlayedMin: GATE_MIN });
    expect(scoringConfigSchema.parse(set).build).toMatchObject({ scorer: { collection: 'blend', allCards: 'learned' } });
    expect(() =>
      scoringConfigSchema.parse(withBuild(TEST_SCORING, { scorer: { collection: 'v3', allCards: 'learned' } as never })),
    ).toThrow();
  });

  it('builds exactly as before with the keys absent, a learned scorer named or a gate every card passes', () => {
    const scoring = { ...LIVE, learned: contrary() };
    const absent = buildDeck(paired({ scoring, month }));
    expect(buildDeck(paired({ scoring: withBuild(scoring, { scorer: { collection: 'learned', allCards: 'learned' } }), month }))).toEqual(
      absent,
    );
    expect(buildDeck(paired({ scoring: withBuild(scoring, { pairGatePlayedMin: 0 }), month }))).toEqual(absent);
  });

  describe('per mode', () => {
    const owned = new Map([...spells, ...lands.slice(0, 10)].map((c) => [c.summary.id as number, 1]));
    const fromCollection = {
      context: context({ ownership: { kind: 'account' }, ownershipMode: 'only' }),
      availability: availability({ owned, builtDecks: [] }, new Map()),
      poolIds: [...owned.keys()],
    };
    const learned = { ...LIVE, learned: contrary() };
    const build = (scoring: ScoringConfig, collection: boolean) =>
      deckIds(buildDeck(input({ scoring, corpus: liveCorpus, month, ...(collection ? fromCollection : {}) })));
    const blendOnly = { ...LIVE, learned: null };

    it('the learned row and the blend build differently here, so the switch shows', () => {
      expect(build(learned, false)).not.toEqual(build(blendOnly, false));
      expect(build(learned, true)).not.toEqual(build(blendOnly, true));
    });

    it('a collection build takes the blend while an all-card build keeps the learned row, and the reverse', () => {
      const collectionBlend = withBuild(learned, { scorer: { collection: 'blend', allCards: 'learned' } });
      expect(build(collectionBlend, true)).toEqual(build(blendOnly, true));
      expect(build(collectionBlend, false)).toEqual(build(learned, false));
      const allCardsBlend = withBuild(learned, { scorer: { collection: 'learned', allCards: 'blend' } });
      expect(build(allCardsBlend, true)).toEqual(build(learned, true));
      expect(build(allCardsBlend, false)).toEqual(build(blendOnly, false));
    });

    it('rankAdds reads neither setting', () => {
      const adds = (scoring: ScoringConfig) =>
        rankAdds({
          context: context(),
          poolIds: [...spells, rare].map((c) => c.summary.id as number),
          cards: pairCards,
          rates: pairRates,
          roles,
          corpus: liveCorpus,
          roleTargets: [{ roleId: RAMP, label: 'Ramp', target: 10 }],
          roleTags: new Map([[RAMP, roleTag]]),
          ownedBoost: 0,
          scoring,
          availability: null,
          affinity: { lifts: { own: pmiIndex([]), global: pmiIndex(pairRows) }, weights: pairWeights(0), neighbours: [] },
          month,
          limitPerCategory: 20,
        });
      const scoring = { ...PAIR_LED, learned: contrary() };
      const both = withBuild(scoring, { scorer: { collection: 'blend', allCards: 'blend' }, pairGatePlayedMin: GATE_MIN });
      expect(adds(both)).toEqual(adds(scoring));
    });
  });

  describe('the pair gate', () => {
    it('drops an all-deck pair with a card under the threshold', () => {
      expect(deckIds(buildDeck(paired()))).toContain(RARE);
      expect(deckIds(buildDeck(paired({ scoring: gated })))).not.toContain(RARE);
    });

    it("keeps the commander's own pairs", () => {
      expect(deckIds(buildDeck(paired({ scoring: gated }, true)))).toContain(RARE);
      expect(buildDeck(paired({ scoring: gated }, true))).toEqual(buildDeck(paired({}, true)));
    });

    it('does nothing for a commander under minDecks', () => {
      const thin = { ...liveCorpus, effectiveDeckCount: liveCorpus.settings.minDecks - 1 };
      const open = buildDeck(paired({ corpus: thin }));
      expect(deckIds(open)).toContain(RARE);
      expect(buildDeck(paired({ corpus: thin, scoring: gated }))).toEqual(open);
    });

    it("picks what the evaluation's own gate picked: pairs pre-gated among the pool's played cards", () => {
      // T122's gate, before Build had one: the all-deck pairs among the pool whose two cards both pass.
      const pool = paired().poolIds;
      const kept = new Set(pool.filter((id) => (pairRates.get(id)?.commanderRate?.inclusion ?? 0) >= GATE_MIN));
      const all = pmiIndex(pairRows);
      const before = new Map(
        [...kept].flatMap((a) => {
          const partners = new Map([...(all.get(a) ?? [])].filter(([b]) => kept.has(b)));
          return partners.size > 0 ? [[a, partners] as const] : [];
        }),
      );
      const evalGated = paired({ affinity: { lifts: { own: pmiIndex([]), global: before }, weights: pairWeights(0) } });
      expect(buildDeck(paired({ scoring: gated }))).toEqual(buildDeck(evalGated));
    });

    it('gates pairs as the evaluation did: both cards at the threshold or more', () => {
      const rate = new Map([
        [1, 0.3],
        [2, 0.05],
        [3, GATE_MIN],
        [4, RARE_RATE],
        [5, RARE_RATE],
      ]);
      const global = pmiIndex([
        [1, 2, 1.5],
        [1, 4, 2],
        [2, 5, 3],
        [3, 4, 1.2],
        [1, 3, 2.5],
      ]);
      const out = gatePairs(global, (id) => (rate.get(id) ?? 0) >= GATE_MIN);
      expect(out.get(1)?.get(2)).toBe(global.get(1)?.get(2));
      expect(out.get(3)?.get(1)).toBe(global.get(3)?.get(1));
      expect(out.get(1)?.has(4)).toBe(false);
      expect(out.has(4)).toBe(false);
      expect(out.has(5)).toBe(false);
      const open = gatePairs(global, () => true);
      for (const a of [1, 2, 3, 4, 5]) for (const b of [1, 2, 3, 4, 5]) expect(open.get(a)?.get(b)).toBe(global.get(a)?.get(b));
    });
  });

  describe('the pair gate by bracket (T145)', () => {
    /** The commander's decks per band [low, mid, high, cedh]. */
    const BAND_DECKS: BracketBandCounts = [300, 150, 50, 35];
    /** Played at every band in proportion to its decks. */
    const EVEN = 0.2;
    /** Played only in casual (low band) decks, at this many: well over the gate across every bracket. */
    const CASUAL_DECKS = 30;
    /** Played in high and tournament decks only. */
    const HIGH_DECKS = 5;
    /** Every deck of the commander's, over the four bands. */
    const ALL_DECKS = BAND_DECKS.reduce((a, b) => a + b, 0);
    const TOURNAMENT_DECKS = 2;
    const banded = (inclusion: number, bands: BracketBandCounts | null): CardPlayRates => ({ ...rates(inclusion), bandDecksWith: bands });
    const bandRates = new Map<number, CardPlayRates>([
      [1, banded(EVEN, BAND_DECKS.map((n) => n * EVEN) as BracketBandCounts)],
      [2, banded(CASUAL_DECKS / ALL_DECKS, [CASUAL_DECKS, 0, 0, 0])],
      [3, banded(0.01, [0, 0, HIGH_DECKS, TOURNAMENT_DECKS])],
      [4, banded(0.3, null)],
    ]);
    const bandCorpus = { ...liveCorpus, bandDeckCounts: BAND_DECKS };
    const bandGate = withBuild(gated, { pairGateBands: 'askedOrHigher' });
    const at = (bracket: number, competitive = false, corpusOver: Partial<RankCorpus> = {}, scoring = bandGate) =>
      pairGateRate(bandRates, { ...bandCorpus, ...corpusOver }, scoring.build.pairGateBands, askedBandOf(bracket, competitive));
    const sum = (from: number) => BAND_DECKS.slice(from).reduce((a, b) => a + b, 0);

    it('reads the asked band and every band above it, tournament decks included', () => {
      expect(at(3)(2)).toBe(0);
      expect(at(3)(1)).toBeCloseTo(EVEN);
      expect(at(3)(3)).toBeCloseTo((HIGH_DECKS + TOURNAMENT_DECKS) / sum(1));
      expect(at(4)(3)).toBeCloseTo((HIGH_DECKS + TOURNAMENT_DECKS) / sum(2));
      // Bracket 5 with the Tournament switch off reads high and cedh; with it on, cedh alone.
      expect(at(5)(3)).toBe(at(4)(3));
      expect(at(5, true, { bandDeckCounts: [300, 150, 50, 60] })(3)).toBeCloseTo(TOURNAMENT_DECKS / 60);
    });

    it('reads every band at brackets 1 and 2', () => {
      for (const bracket of [1, 2]) expect(at(bracket)(2)).toBeCloseTo(CASUAL_DECKS / sum(0));
    });

    it("falls back to every bracket's inclusion under minDecks decks or with unknown counts", () => {
      const inclusion = (id: number) => bandRates.get(id)?.commanderRate?.inclusion;
      // Bracket 5 off reads high + cedh: 85 decks, over minDecks; 40 is under.
      expect(at(5, false, { bandDeckCounts: [300, 150, 25, 15] })(2)).toBe(inclusion(2));
      expect(at(3, false, { bandDeckCounts: null })(2)).toBe(inclusion(2));
      expect(at(3)(4)).toBe(inclusion(4));
      expect(at(3)(99)).toBe(0);
    });

    it('reads a new card over the decks that could have run it, and every bracket when none could', () => {
      const counted = BAND_DECKS[0] + BAND_DECKS[1] + BAND_DECKS[2];
      // The prior's strength inflates the rates' own count; the evidence holds the decks that could have run the card.
      const sinceRelease = (r: CardPlayRates, decks: number): CardPlayRates => ({
        ...r,
        commanderDeckCount: counted,
        evidence: { ...r.evidence, scope: 'commander', commanderDeckCount: decks },
      });
      /** Played in 12 decks at bracket 3 and up, released after half the commander's decks were last updated. */
      const recent = sinceRelease(banded(0.02, [0, 6, 4, 2]), counted / 2);
      /** Released so lately that a tenth of the decks could have run it: still read over those decks. */
      const latest = sinceRelease(banded(0.03, [0, 0, 1, 1]), counted / 10);
      /** No deck of the commander's was updated since its release. */
      const unseen = sinceRelease(banded(0.04, [0, 0, 0, 0]), 0);
      const newRates = new Map<number, CardPlayRates>([
        [5, recent],
        [6, latest],
        [7, unseen],
      ]);
      const read = (bracket: number) => pairGateRate(newRates, bandCorpus, 'askedOrHigher', askedBandOf(bracket, false));
      expect(read(3)(5)).toBeCloseTo(12 / (sum(1) / 2));
      expect(read(4)(6)).toBeCloseTo(2 / (sum(2) / 10));
      expect(read(4)(7)).toBe(unseen.commanderRate?.inclusion);
    });

    it("reads every bracket's inclusion when the asked bands hold no decks, even with minDecks 0", () => {
      const empty = { bandDeckCounts: [300, 150, 0, 0] as BracketBandCounts, settings: { ...liveCorpus.settings, minDecks: 0 } };
      expect(at(4, false, empty)(2)).toBe(bandRates.get(2)?.commanderRate?.inclusion);
    });

    it('reads every bracket with the keys absent or set to all', () => {
      for (const scoring of [gated, withBuild(gated, { pairGateBands: 'all' })])
        for (const id of [1, 2, 3, 4]) expect(at(3, false, {}, scoring)(id)).toBe(bandRates.get(id)?.commanderRate?.inclusion);
    });

    const lifts = {
      own: pmiIndex([
        [1, 2, 3],
        [1, 3, 2],
      ]),
      global: pmiIndex([
        [1, 2, 1.5],
        [1, 4, 2],
      ]),
    };
    const gate = (scoring: ScoringConfig, bracket = 3) => gatedLifts(lifts, bandRates, bandCorpus, scoring, askedBandOf(bracket, false));

    it("returns today's pairs with the keys absent: own pairs untouched, the global ones by every bracket's inclusion", () => {
      const today = gate(gated);
      expect(today.own).toBe(lifts.own);
      expect(today.global).toEqual(gatePairs(lifts.global, (id) => (bandRates.get(id)?.commanderRate?.inclusion ?? 0) >= GATE_MIN));
      expect(today.global.get(1)?.has(2)).toBe(true);
      expect(gate(withBuild(gated, { pairGateBands: 'all', pairGateOwnPairs: false }))).toEqual(today);
    });

    it('drops a casual-only card at bracket 3, keeps it at bracket 2, and gates own pairs when asked', () => {
      expect(gate(bandGate).global.get(1)?.has(2)).toBe(false);
      expect(gate(bandGate).own).toBe(lifts.own);
      expect(gate(bandGate, 2).global.get(1)?.has(2)).toBe(true);
      const own = gate(withBuild(bandGate, { pairGateOwnPairs: true })).own;
      expect(own.get(1)?.has(2)).toBe(false);
      expect(own.get(1)?.get(3)).toBe(lifts.own.get(1)?.get(3));
      expect(
        gate(withBuild(gated, { pairGateOwnPairs: true }))
          .own.get(1)
          ?.has(2),
      ).toBe(true);
    });

    it('a set-mate pair no longer lifts a card only casual decks play into a bracket 3 build', () => {
      // Every spell played evenly across the bands; the rare one, over the gate across brackets, by casual decks only.
      const spread = (r: CardPlayRates): CardPlayRates => {
        const inclusion = r.commanderRate?.inclusion ?? 0;
        return { ...r, bandDecksWith: BAND_DECKS.map((n) => n * inclusion) as BracketBandCounts };
      };
      const casualRare = new Map([...playRates].map(([id, r]) => [id, spread(r)] as const));
      casualRare.set(RARE, banded(CASUAL_DECKS / ALL_DECKS, [CASUAL_DECKS, 0, 0, 0]));
      for (const own of [false, true]) {
        const build = (scoring: ScoringConfig) => deckIds(buildDeck(paired({ rates: casualRare, corpus: bandCorpus, scoring }, own)));
        expect(build(gated)).toContain(RARE);
        expect(build(withBuild(bandGate, { pairGateOwnPairs: true }))).not.toContain(RARE);
      }
    });
  });
});

describe('win plans', () => {
  const line: BuildInput['bracketFacts']['combos'][number] = {
    variantId: 'finish',
    pieces: [79, 80],
    minBracket: 3,
    results: ['Win the game'],
    contextualResults: [],
    templateNames: [],
    missing: null,
  };
  const winRoutes: NonNullable<BracketRules['winRoutes']> = {
    maxComboPieces: 3,
    comboWinResults: ['^(Win the game|Each opponent loses the game)$', '^Infinite (combat )?damage$'],
    combatResults: ['^Infinite (turns|combat phases)'],
    wideBoardCreatures: 6,
    sharedTypeMinimum: 5,
    tagIds: { overrun: [], typalPayoff: [], deathDrain: [], sacrificeOutlet: [], tokenEngine: [], tokenDamage: [] },
    supportResults: { combat: ['^Infinite (turns|combat phases|creature tokens)'], drain: ['^Infinite creature tokens'] },
  };
  /** The bracket facts with the win rules, these combos and the cards Tagger puts in each win role. */
  const facts = (combos = [line], winRoles: Partial<Record<WinRole, Set<number>>> = {}, routes: typeof winRoutes | null = winRoutes) => ({
    rules: { ...rules, ...(routes ? { winRoutes: routes } : {}) },
    cards: { massLandDenial: new Set<number>(), extraTurns: new Set<number>(), winRoles },
    combos,
  });
  /**
   * The commander's own pair table holding every two pieces (bar the commander) of these combos: its decks play them
   * (`playedWithCommander`). No card weights, so the pairs decide which combos may go in and leave every score as it was.
   */
  const playedPairs = (combos: readonly { pieces: readonly number[] }[]): BuildInput['affinity'] => ({
    lifts: {
      own: pmiIndex(
        combos.flatMap(({ pieces }) => {
          const others = pieces.filter((id) => id !== COMMANDER);
          return others.flatMap((a, i) => others.slice(i + 1).map((b) => [a, b, PLAYED_LIFT] as const));
        }),
      ),
      global: pmiIndex([]),
    },
    weights: new Map(),
  });
  /** A win plan at this bracket; the combos' pieces played together unless `options.affinity` says otherwise. */
  function plan(bracket: 2 | 3 | 4 | 5, combo = line, options: Partial<BuildInput> = {}) {
    const bracketFacts = options.bracketFacts ?? facts([combo]);
    return buildDeck(
      input({ includeWinPlan: true, context: context({ bracket }), bracketFacts, affinity: playedPairs(bracketFacts.combos), ...options }),
    );
  }
  const bodies = new Map(spells.map((c) => [c.summary.id as number, c.summary.typeLine.startsWith('Creature') ? [RAMP] : []]));
  it('places a complete legal line only at 3 and up', () => {
    for (const b of [3, 4, 5] as const) expect(deckIds(plan(b))).toEqual(expect.arrayContaining([79, 80]));
    expect(deckIds(plan(2, { ...line, minBracket: 2 }))).not.toContain(79);
    expect(deckIds(plan(3, { ...line, minBracket: 4 }))).not.toContain(79);
  });
  it('has no win step without the win rules', () => {
    const result = plan(4, line, { bracketFacts: facts([line], {}, null) });
    expect(result.winPlan?.kind).toBe('none');
    expect(deckIds(result)).not.toEqual(expect.arrayContaining([79, 80]));
  });
  it('skips a combo that needs setup beyond its pieces', () => {
    expect(plan(4, { ...line, notableSetup: true }).winPlan?.kind).toBe('none');
    expect(plan(4, { ...line, notableSetup: false }).winPlan?.kind).toBe('combo');
  });
  it('needs a winning result and ignores template pieces', () => {
    expect(deckIds(plan(4, { ...line, results: ['Infinite colorless mana'] }))).not.toContain(79);
    expect(deckIds(plan(4, { ...line, templateNames: ['a creature'] }))).not.toContain(79);
    const withOutlet = { ...line, pieces: [78, 79, 80], results: ['Infinite colorless mana', 'Infinite damage'] };
    expect(plan(4, withOutlet).winPlan).toMatchObject({ kind: 'combo', reason: 'Infinite damage' });
    expect(plan(4, { ...withOutlet, pieces: [77, 78, 79, 80] }).winPlan?.kind).toBe('none');
  });
  it('prefers a supported combat finish over an unrelated combo below 5', () => {
    const overrun = { overrun: new Set([78]) };
    const weak = new Map(playRates).set(79, rates(0.01));
    for (const bracket of [3, 4] as const) {
      const result = plan(bracket, line, { bracketFacts: facts([line], overrun), roles: bodies, rates: weak });
      expect(result.winPlan?.kind).toBe('combat');
      expect(deckIds(result)).toContain(78);
      expect(deckIds(result)).not.toContain(79);
    }
    expect(plan(3, line, { bracketFacts: facts([line], overrun), roles: new Map() }).winPlan?.kind).toBe('combo');
  });
  it('keeps an unrelated loop out of a combat finish during fill at 4', () => {
    const loop = { ...line, pieces: [2, 4] };
    const result = plan(4, loop, { bracketFacts: facts([loop], { overrun: new Set([78]) }), roles: bodies });
    expect(result.winPlan?.kind).toBe('combat');
    expect(deckIds(result)).not.toEqual(expect.arrayContaining([2, 4]));
  });
  it('counts a typal payoff only with a shared creature type', () => {
    const typal = { typalPayoff: new Set([78]) };
    const noCombo = { ...line, results: ['Infinite colorless mana'] };
    expect(plan(4, noCombo, { bracketFacts: facts([noCombo], typal), roles: bodies }).winPlan?.kind).toBe('combat');
    const strict = { ...winRoutes, sharedTypeMinimum: spells.length };
    expect(plan(4, noCombo, { bracketFacts: facts([noCombo], typal, strict), roles: bodies }).winPlan?.kind).toBe('none');
  });
  it('drains with tokens through a damage trigger, and with death triggers only beside a token engine', () => {
    const noCombo = { ...line, results: ['Infinite creature tokens'] };
    expect(plan(4, noCombo, { roles: bodies }).winPlan?.kind).toBe('none');
    const tokens = { tokenEngine: new Set([78]), tokenDamage: new Set([77]) };
    expect(plan(4, noCombo, { bracketFacts: facts([noCombo], tokens), roles: bodies }).winPlan).toMatchObject({
      kind: 'drain',
      pieces: [78, 77],
    });
    const landPayoff = { tokenEngine: new Set([78]), tokenDamage: new Set([lands[0]?.summary.id as number]) };
    expect(plan(4, noCombo, { bracketFacts: facts([noCombo], landPayoff), roles: bodies }).winPlan?.kind).toBe('none');
    const death = { deathDrain: new Set([77]), sacrificeOutlet: new Set([76]) };
    expect(plan(4, noCombo, { bracketFacts: facts([noCombo], death), roles: bodies }).winPlan?.kind).toBe('none');
    // The best creature, taken by the role quota before the win step.
    const withEngine = { ...death, tokenEngine: new Set([1]) };
    expect(plan(4, noCombo, { bracketFacts: facts([noCombo], withEngine), roles: bodies }).winPlan).toMatchObject({
      kind: 'drain',
      pieces: [77, 76],
    });
  });
  it('rejects an off-color piece and a jointly forbidden second combo', () => {
    const pool = new Map(cards).set(79, card(79, 'Off color', 'Instant', { identity: 4 }));
    expect(plan(4, line, { cards: pool }).winPlan?.kind).toBe('none');
    const forbidden = { ...line, variantId: 'other', pieces: [COMMANDER, 79, 80], minBracket: 4 };
    const result = plan(3, line, { bracketFacts: facts([line, forbidden]) });
    expect(result.winPlan?.kind).toBe('none');
  });
  it('prioritizes a tournament win even when another line includes the commander', () => {
    const options = {
      bracketFacts: facts([line, { ...line, variantId: 'themed', pieces: [COMMANDER, 77] }]),
      powerLimit: { ceiling: Infinity, rate: (id: number) => (id === 79 || id === 80 ? 0.5 : 0) },
    };
    expect(plan(4, line, options).winPlan?.pieces).toEqual([COMMANDER, 77]);
    // Unlimited (5 without the Tournament switch) keeps the commander's line, as 4 does.
    expect(plan(5, line, options).winPlan?.pieces).toEqual([COMMANDER, 77]);
    const tournament = plan(5, line, { ...options, context: context({ bracket: 5, competitive: true }) });
    expect(tournament.winPlan?.pieces).toEqual([79, 80]);
    expect(deckIds(tournament)).not.toContain(COMMANDER);
  });
  it('does not buy an unrelated piece through an open role', () => {
    const options = {
      availability: availability({ owned: new Map([[79, 1]]), builtDecks: [] }, new Map()),
      poolIds: [79],
      fillIds: [80],
      roleTargets: [],
      context: context({ buyFor: [RAMP] }),
    };
    expect(plan(3, line, options).winPlan?.kind).toBe('none');
    const result = plan(3, line, { ...options, roles: new Map([[80, [RAMP]]]) });
    expect(result.fillCost?.cards).toBe(1);
    expect(result.winPlan?.kind).toBe('combo');
  });
  it('checks the whole purchase before spending', () => {
    const options = {
      availability: availability({ owned: new Map(), builtDecks: [] }, new Map()),
      poolIds: [],
      fillIds: [79, 80],
      roleTargets: [],
    };
    const buy = (spendLeftUsd: number) => plan(3, line, { ...options, context: context({ budget: { spendLeftUsd } }) });
    expect(deckIds(plan(3, line, options))).toEqual([]);
    // $1 can't buy the line, so it isn't the plan; the dollar then buys one card for an open slot, as any budget does.
    expect(buy(1).winPlan?.kind).toBe('none');
    expect(buy(1).fillCost?.usd).toBe(1);
    expect(buy(2).winPlan?.pieces).toEqual(line.pieces);
    expect(buy(2).fillCost?.usd).toBe(2);
  });
  it('does not force a partial line through the exclusive power ceiling', () => {
    const result = plan(3, line, {
      powerLimit: { ceiling: 0.2, rate: (id) => (id >= 79 ? 1 : 0) },
      roleTargets: [{ roleId: RAMP, label: 'Ramp', target: 6 }],
    });
    expect(result.winPlan?.kind).toBe('none');
  });

  describe('a build reaches the bracket asked (`build.reachBracket`)', () => {
    const switched = (reachBracket = true): ScoringConfig => ({ ...TEST_SCORING, build: { ...TEST_SCORING.build, reachBracket } });
    // The owner's Gwen Stacy at bracket 4 (2026-12-23), with stand-in cards: a two-card combo the collection holds, that no
    // deck of the commander plays, whose pieces the ranking would leave out, beside a weak finish Build settled for.
    const infinite = { ...line, minBracket: 4, results: ['Infinite combat phases', 'Infinite combat damage'] };
    const tokens = { tokenEngine: new Set([78]), tokenDamage: new Set([77]) };
    const owned = new Map([...cards.keys()].map((id) => [id, 1] as const));
    const collection = {
      availability: availability({ owned, builtDecks: [] }, new Map()),
      context: context({ bracket: 4, budget: { spendLeftUsd: 0, cardCapUsd: 0 } }),
      affinity: playedPairs([]),
      roles: bodies,
      powerLimit: { cuts: { 2: 0.02, 3: 0.05, 4: 0.08, 5: 0.4 }, ceiling: 0.4, target: 0.08, rate: () => 0 },
    };
    /** No card has any tournament play here, so the rules alone decide: 4 with the combo, 2 without. */
    const at4 = (combo: typeof line, more: Partial<BuildInput> = {}) =>
      plan(4, combo, { ...collection, bracketFacts: facts([combo], tokens), scoring: switched(), ...more });

    it("completes a combo the collection holds, though the commander's decks don't play it", () => {
      const before = at4(infinite, { scoring: switched(false) });
      expect(before.estimatedBracket).toBe(2);
      expect(deckIds(before)).not.toEqual(expect.arrayContaining([79, 80]));
      const after = at4(infinite);
      expect(after.estimatedBracket).toBe(4);
      expect(deckIds(after)).toEqual(expect.arrayContaining([79, 80]));
      expect(after.winPlan).toMatchObject({ kind: 'combo', pieces: [79, 80] });
      // Same size, nothing bought, no slot left open.
      expect(deckIds(after)).toHaveLength(deckIds(before).length);
      expect(after.feasibility.open).toBe(before.feasibility.open);
      expect(after.groups.flatMap((g) => g.cards).every((c) => c.owned)).toBe(true);
    });

    it('leaves out a combo that needs more than its pieces, or that does nothing by itself', () => {
      expect(at4({ ...infinite, notableSetup: true }).estimatedBracket).toBe(2);
      expect(at4({ ...infinite, results: [] }).estimatedBracket).toBe(2);
    });

    it('never goes over the bracket asked', () => {
      const three = plan(3, infinite, { ...collection, context: context({ bracket: 3 }), scoring: switched() });
      expect(three.estimatedBracket).toBeLessThanOrEqual(3);
      expect(deckIds(three).filter((id) => id === 79 || id === 80).length).toBeLessThan(2);
    });

    it('keeps every card the player brought', () => {
      const kept = context({ bracket: 4 }).deck;
      const brought = [70, 71, 72].map((cardId) => ({ cardId: cardId as CardId, section: 'main' as const, quantity: 1 }));
      const result = at4(infinite, { context: { ...collection.context, deck: { ...kept, cards: brought } } });
      expect(result.estimatedBracket).toBe(4);
      expect(deckIds(result)).toEqual(expect.arrayContaining([70, 71, 72, 79, 80]));
    });

    it('lays the lands by the same rule on the second pass', () => {
      // Every land makes blue, the first five white too, but always enter tapped, and the decks run 5 x 0.45 of them: two, where score alone takes four.
      const landIds = lands.map((c) => c.summary.id as number);
      const tapped = new Set(landIds.slice(0, 5));
      const blue = new Map([
        ...cards,
        ...landIds.map(
          (id) => [id, card(id, `Blue ${id}`, 'Land', { manaCost: '', identity: WU, producedMana: tapped.has(id) ? 'WU' : 'U' })] as const,
        ),
      ]);
      const played = new Map([...playRates, ...[...tapped].map((id) => [id, rates(0.45)] as const)]);
      const ask = (on: boolean) =>
        at4(infinite, { cards: blue, rates: played, landEntry: { tapped, mayTap: new Set() }, scoring: switched(on) });
      const reached = ask(true);
      expect(reached.estimatedBracket).toBe(4);
      expect(ask(true)).toEqual(reached);
      for (const result of [ask(false), reached]) expect(deckIds(result).filter((id) => tapped.has(id))).toHaveLength(2);
      const score = at4(infinite, { cards: blue, rates: played, scoring: switched() });
      expect(deckIds(score).filter((id) => tapped.has(id))).toHaveLength(4);
    });

    it('changes nothing at brackets 1 and 2', () => {
      for (const bracket of [1, 2] as const) {
        const ask = (on: boolean) => deckIds(plan(2, infinite, { ...collection, context: context({ bracket }), scoring: switched(on) }));
        expect(ask(true)).toEqual(ask(false));
      }
    });

    it('changes nothing without power data, when nothing calls a deck under its bracket', () => {
      expect(deckIds(at4(infinite, { powerLimit: undefined }))).toEqual(
        deckIds(at4(infinite, { powerLimit: undefined, scoring: switched(false) })),
      );
    });

    it('gives back what the cards it takes out cost', () => {
      // Every card costs $1 and none is owned: the money is spent by the time the build falls short, and two cards for two
      // cost nothing more.
      const ask = (on: boolean) =>
        at4(infinite, { availability: null, context: context({ bracket: 4, budget: { spendLeftUsd: 63 } }), scoring: switched(on) });
      const spent = (result: ReturnType<typeof ask>) => result.groups.flatMap((g) => g.cards).length;
      expect(spent(ask(false))).toBe(63);
      expect(ask(true).estimatedBracket).toBe(4);
      expect(spent(ask(true))).toBeLessThanOrEqual(63);
    });
  });

  describe("Build's order: win route, Game Changers, Combos, then roles (T130)", () => {
    const withCap = (extraCombos?: number): ScoringConfig => ({
      ...TEST_SCORING,
      build: { ...TEST_SCORING.build, ...(extraCombos === undefined ? {} : { extraCombos }) },
    });
    const asGameChangers = (ids: readonly number[]) => {
      const marked = new Map(cards);
      for (const id of ids) marked.set(id, { ...cards.get(id)!, summary: { ...cards.get(id)!.summary, gameChanger: true } });
      return marked;
    };
    /** A second complete combo of two low-ranked spells. */
    const extra = { ...line, variantId: 'extra', pieces: [73, 74] };
    const another = { ...line, variantId: 'another', pieces: [71, 72] };
    /** A combo with the commander as a piece: the route ranks it first. */
    const route = { ...line, variantId: 'route', pieces: [COMMANDER, 80] };

    it('builds brackets 1 and 2 exactly as before the reorder', () => {
      // Every new step's trigger is set: win rules and roles, Game Changers, two combos the commander's decks play
      // together, a wide creature target and the cap.
      const at = (bracket: 1 | 2) => {
        const result = buildDeck(
          input({
            includeWinPlan: true,
            cards: asGameChangers([1, 3, 79]),
            context: context({ bracket }),
            bracketFacts: facts(
              [
                { ...line, minBracket: 1 },
                { ...extra, minBracket: 1 },
              ],
              {
                overrun: new Set([78]),
                deathDrain: new Set([77]),
                sacrificeOutlet: new Set([76]),
                tokenEngine: new Set([75]),
              },
            ),
            statTargets: statTargets({ creature: 40 }),
            scoring: withCap(3),
            affinity: playedPairs([line, extra]),
          }),
        );
        return [
          deckIds(result).join(','),
          result.basics.map((b) => `${b.card.name}:${b.quantity}`).join(','),
          result.winPlan?.kind ?? '-',
        ].join(' | ');
      };
      expect(at(1)).toMatchInlineSnapshot(
        `"5,7,9,11,13,15,17,19,21,23,25,27,29,31,33,35,37,39,41,43,45,47,49,51,53,55,57,59,61,63,65,67,6,16,26,36,46,2,4,56,8,10,12,14,18,20,22,24,28,30,32,34,38,40,42,44,48,50,52,54,58,66,76,200,201,202,203,204,205,206,207,208,209,210,211,212,213,214,215 | Plains:12,Island:8 | -"`,
      );
      expect(at(2)).toMatchInlineSnapshot(
        `"5,7,9,11,13,15,17,19,21,23,25,27,29,31,33,35,37,39,41,43,45,47,49,51,53,55,57,59,61,63,65,67,6,16,26,36,46,2,4,56,8,10,12,14,18,20,22,24,28,30,32,34,38,40,42,44,48,50,52,54,58,66,76,200,201,202,203,204,205,206,207,208,209,210,211,212,213,214,215 | Plains:12,Island:8 | -"`,
      );
    });

    it('places nothing beyond the route at cap 0 or with the key absent, and up to the cap above it', () => {
      const built = (extraCombos?: number) => {
        const result = plan(3, route, { bracketFacts: facts([route, extra, another]), scoring: withCap(extraCombos) });
        const ids = new Set(deckIds(result));
        expect(result.winPlan?.pieces).toEqual(route.pieces);
        return [...extra.pieces, ...another.pieces].filter((id) => ids.has(id));
      };
      expect(built()).toEqual([]);
      expect(built(0)).toEqual([]);
      // The better of the two (higher-ranked spells) first.
      expect(built(1)).toEqual(another.pieces);
      expect(built(2).sort()).toEqual([...another.pieces, ...extra.pieces].sort());
    });

    it('never places half a combo: a unit that fails the preflight leaves every piece out', () => {
      // Game Changers fill the limit of 3 before the Combos step; one piece of the extra combo is a fourth.
      const marked = asGameChangers([1, 3, 5, 74]);
      const built = new Set(deckIds(plan(3, route, { cards: marked, bracketFacts: facts([route, extra]), scoring: withCap(3) })));
      expect(built.has(80)).toBe(true);
      expect(built.has(73) || built.has(74)).toBe(false);
      // Over budget the same way: the whole purchase is checked before any of it is spent.
      const budgeted = plan(3, route, {
        bracketFacts: facts([route, extra]),
        scoring: withCap(3),
        availability: availability({ owned: new Map(), builtDecks: [] }, new Map()),
        poolIds: [],
        fillIds: [73, 74, 80],
        roleTargets: [],
        context: context({ bracket: 3, budget: { spendLeftUsd: 2 } }),
      });
      // The route went in and the extra combo, a dollar too dear, did not: the last dollar buys one card on its own.
      expect(budgeted.winPlan?.pieces).toEqual(route.pieces);
      expect(deckIds(budgeted)).toHaveLength(2);
      expect(deckIds(budgeted)).not.toEqual(expect.arrayContaining([73, 74]));
    });

    describe("a combo goes in only when the commander's decks play it", () => {
      const negative = (id: number) => new Map(playRates).set(id, { ...rates(0.04), commanderRate: { inclusion: 0.04, synergy: -0.01 } });

      it('places a two-card combo with its pair stored, and not without it', () => {
        expect(plan(3, line).winPlan).toMatchObject({ kind: 'combo', pieces: line.pieces });
        // The commander has pairs, just not this one.
        const unpaired = plan(3, line, { affinity: playedPairs([extra]) });
        expect(unpaired.winPlan?.kind).toBe('none');
        expect(deckIds(unpaired)).not.toEqual(expect.arrayContaining([...line.pieces]));
      });

      it('needs commander synergy from every other piece when the commander is a piece, whatever the pairs', () => {
        const options = { bracketFacts: facts([route]), affinity: playedPairs([extra]) };
        expect(plan(3, route, options).winPlan?.pieces).toEqual(route.pieces);
        expect(plan(3, route, { ...options, rates: negative(80) }).winPlan?.kind).toBe('none');
        // A stored pair doesn't stand in for synergy here, and synergy doesn't stand in for a pair without the commander.
        expect(plan(3, route, { ...options, rates: negative(80), affinity: playedPairs([route, extra]) }).winPlan?.kind).toBe('none');
        expect(plan(3, line, { affinity: playedPairs([extra]) }).winPlan?.kind).toBe('none');
      });

      it('needs every pair of a three-card combo', () => {
        const three = { ...line, variantId: 'three', pieces: [78, 79, 80] };
        const options = { bracketFacts: facts([three]) };
        expect(plan(4, three, options).winPlan).toMatchObject({ kind: 'combo', pieces: three.pieces });
        const twoOfThree = playedPairs([{ pieces: [78, 79] }, { pieces: [79, 80] }]);
        expect(plan(4, three, { ...options, affinity: twoOfThree }).winPlan?.kind).toBe('none');
      });

      it('places no combo without pair data: no affinity input, or no pairs for the commander', () => {
        for (const affinity of [null, playedPairs([])]) {
          const result = plan(3, route, { bracketFacts: facts([route, extra]), scoring: withCap(3), affinity });
          expect(result.winPlan?.kind).toBe('none');
          expect([...route.pieces, ...extra.pieces].filter((id) => id !== COMMANDER && deckIds(result).includes(id))).toEqual([]);
        }
      });

      it('filters the Combos step the same way', () => {
        const built = new Set(
          deckIds(plan(3, route, { bracketFacts: facts([route, extra, another]), scoring: withCap(3), affinity: playedPairs([extra]) })),
        );
        expect(extra.pieces.every((id) => built.has(id))).toBe(true);
        expect(another.pieces.every((id) => built.has(id))).toBe(false);
      });

      it('leaves combat and drain finishes as they were: they need no pairs', () => {
        const noCombo = { ...line, results: ['Infinite colorless mana'] };
        const options = { bracketFacts: facts([noCombo], { overrun: new Set([78]) }), roles: bodies };
        expect(plan(4, noCombo, { ...options, affinity: null }).winPlan).toMatchObject({ kind: 'combat', pieces: [78] });
        const tokens = { tokenEngine: new Set([78]), tokenDamage: new Set([77]) };
        expect(plan(4, noCombo, { bracketFacts: facts([noCombo], tokens), roles: bodies, affinity: null }).winPlan).toMatchObject({
          kind: 'drain',
          pieces: [78, 77],
        });
      });
    });

    it('reserves a combat finish in a from-scratch bracket 3 build when the creature target is wide', () => {
      // No role puts creatures in ahead of the route: only the creature target makes the board wide.
      const noCombo = { ...line, results: ['Infinite colorless mana'] };
      const options = { bracketFacts: facts([noCombo], { overrun: new Set([78]) }), roles: new Map<number, string[]>() };
      expect(plan(3, noCombo, options).winPlan?.kind).toBe('none');
      expect(plan(3, noCombo, { ...options, statTargets: statTargets({ creature: 40 }) }).winPlan).toMatchObject({
        kind: 'combat',
        pieces: [78],
      });
      // Capped by the creatures the pool holds: a target the pool can't reach reads as the pool.
      const fewCreatures = { ...options, poolIds: [2, 4, 6, 78], statTargets: statTargets({ creature: 40 }) };
      expect(plan(3, noCombo, fewCreatures).winPlan?.kind).toBe('none');
    });

    it('counts toward the projected board only the creatures the budget can buy', () => {
      // A collection of two creatures and the overrun card; every unowned card costs $1.
      const noCombo = { ...line, results: ['Infinite colorless mana'] };
      const owned = new Map([1, 3, 78].map((id) => [id, 1]));
      const withSpend = (spendLeftUsd: number) =>
        plan(3, noCombo, {
          bracketFacts: facts([noCombo], { overrun: new Set([78]) }),
          roles: new Map<number, string[]>(),
          statTargets: statTargets({ creature: 40 }),
          context: context({ bracket: 3, ownership: { kind: 'account' }, ownershipMode: 'first', budget: { spendLeftUsd } }),
          availability: availability({ owned, builtDecks: [] }, new Map()),
          poolIds: [...owned.keys()],
          fillIds: spells.map((c) => c.summary.id as number),
        });
      // Nothing to spend, or two creatures' worth: the commander and four creatures at most, short of a wide board.
      expect(withSpend(0).winPlan?.kind).toBe('none');
      expect(withSpend(2).winPlan?.kind).toBe('none');
      // Enough for the board: the combat finish goes in first.
      expect(withSpend(10).winPlan).toMatchObject({ kind: 'combat', pieces: [78] });
    });

    it('takes the best token engine as a third piece of a death drain on the projected board', () => {
      const noCombo = { ...line, results: ['Infinite creature tokens'] };
      const death = { deathDrain: new Set([77]), sacrificeOutlet: new Set([76]), tokenEngine: new Set([75, 3]) };
      const result = plan(4, noCombo, { bracketFacts: facts([noCombo], death), statTargets: statTargets({ creature: 40 }) });
      expect(result.winPlan).toMatchObject({ kind: 'drain', pieces: [77, 76, 3] });
    });

    it('tries the route again after the role quotas when the first pass reserves nothing', () => {
      // No creature target, so the first pass reserves nothing; the role quotas put creatures and the token engine
      // (spell 1) in, and the retry finds the drain, as the build did before the reorder.
      const noCombo = { ...line, results: ['Infinite creature tokens'] };
      const death = { deathDrain: new Set([77]), sacrificeOutlet: new Set([76]), tokenEngine: new Set([1]) };
      const result = plan(4, noCombo, { bracketFacts: facts([noCombo], death), roles: bodies });
      expect(result.winPlan).toMatchObject({ kind: 'drain', pieces: [77, 76] });
    });

    it("counts the route's Game Changer pieces toward the limit first", () => {
      const marked = asGameChangers([1, 3, 5, 7, 79]);
      // A wide creature target, so the route goes in first.
      const built = new Set(deckIds(plan(3, line, { cards: marked, statTargets: statTargets({ creature: 40 }) })));
      expect(built.has(79) && built.has(80)).toBe(true);
      expect([1, 3, 5, 7].filter((id) => built.has(id))).toHaveLength(2);
    });

    it('parses the cap, and refuses a negative or fractional one', () => {
      const row = (extraCombos: unknown) =>
        scoringConfigSchema.safeParse({ ...TEST_SCORING, build: { ...TEST_SCORING.build, extraCombos } });
      expect(row(2).success).toBe(true);
      expect(scoringConfigSchema.safeParse(TEST_SCORING).success).toBe(true);
      expect(row(-1).success).toBe(false);
      expect(row(1.5).success).toBe(false);
    });
  });
});
it('uses served calibration to grade the finished deck and ranks legal, missing lifts', () => {
  const cuts = { 2: 0, 3: 0.1, 4: 0.25, 5: 0.5 };
  const catalog = new Map(
    [...cards].map(([id, c]) => [
      id,
      {
        rate: id === 79 ? 0.9 : id === 80 ? 0.8 : 0.6,
        identity: c.colorIdentity,
        gameChanger: false,
        land: c.summary.typeLine.includes('Land'),
        legal: c.legal,
      },
    ]),
  );
  const facts = { ...input().bracketFacts, catalog, rules: { ...rules, powerCuts: cuts } };
  const result = buildDeck(
    input({ bracketFacts: facts, context: context({ bracket: 5 }), poolIds: input().poolIds.filter((id) => id !== 79 && id !== 80) }),
  );
  expect(result.estimatedBracket).toBe(5);
  expect(result.bracketSignals.competitiveShare).toBeCloseTo(0.6);
  // Already past what bracket 5 aims at without the Tournament switch (bracket 4's group): nothing to lift.
  expect(result.bracketSignals.liftIds).toEqual([]);
  // Short of the Tournament group's share, the missing lifts come strongest first.
  const tournament = buildDeck(
    input({
      bracketFacts: { ...facts, rules: { ...rules, powerCuts: { ...cuts, 5: 0.7 } } },
      context: context({ bracket: 5, competitive: true }),
      poolIds: input().poolIds.filter((id) => id !== 79 && id !== 80),
    }),
  );
  expect(tournament.bracketSignals.liftIds).toEqual([79, 80]);
});
