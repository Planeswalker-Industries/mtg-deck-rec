import { describe, expect, it } from 'vitest';
import { parseBracketRules } from '@mtg/core/commander';
import type { ScoreBreakdown, ScoreComponent } from '@mtg/core/contract';
import { gatedLifts, pmiIndex, type CardPlayRates, type Interval, type ScoringConfig } from '@mtg/core/scoring';
import type { BracketData } from '../lib/bracket-data';
import type { CatalogCard } from '../lib/corpus';
import { chooseCommanders, jaccard } from './eval-collections';
import { aggregate, buildTraining, collectionPool, setModel, type Data, type EvalDeck, type Settings } from './eval-holdout';
import {
  armScoring,
  CARRIED_PLAYED_MAX,
  LIVE_SCORERS,
  PAIR_GATE_ARMS,
  PAIR_GATE_CANDIDATES,
  pairGateKeys,
  pairingCarried,
  pickGate,
  RECOVERY_FLOOR,
  WELL_PLAYED_MIN,
  wellPlayedCount,
  type GateEvidence,
  type ModeEvidence,
  binderFor,
  contrarianPick,
  curveError,
  distinctiveCards,
  donorIndex,
  drawDonors,
  isPairingOnly,
  LEVER_ARMS,
  minorityDecks,
  PAIR_PLAYED_MIN,
  SHAPE_TOLERANCE,
  tagConcentration,
  typicality,
  verdictFor,
  wellPlayedLost,
  type ArmEvidence,
} from './eval-rebuild';

const WUB = 0b00111;
const RG = 0b11000;

let next = 0;
const deck = (over: Partial<EvalDeck> = {}): EvalDeck => {
  next++;
  const commanderIds = over.commanderIds ?? [1000 + next];
  return {
    id: `archidekt:${next}`,
    source: 'archidekt',
    sourceDeckId: String(next),
    key: commanderIds.join(':'),
    commanderIds,
    identity: WUB,
    month: '2026-08',
    cardIds: [next * 10, next * 10 + 1],
    basicLands: 30,
    contentHash: String(next),
    ...over,
  };
};

describe('drawDonors', () => {
  const graded = deck({ commanderIds: [1, 2], key: '1:2' });
  const sameKey = deck({ commanderIds: [1, 2], key: '1:2' });
  const sharesOne = deck({ commanderIds: [2] });
  const otherColours = deck({ identity: RG });
  const tournament = deck({ source: 'topdeck' });
  const donors = Array.from({ length: 10 }, () => deck());
  const base = [sameKey, sharesOne, otherColours, tournament, ...donors];
  const index = donorIndex(base);

  it('draws only base player decks of the same colours and other commanders', () => {
    const drawn = drawDonors(graded, index, 6, 7);
    expect(drawn).toHaveLength(6);
    const allowed = new Set(donors.map((d) => d.id));
    for (const d of drawn) expect(allowed.has(d.id)).toBe(true);
  });

  it('never draws the graded deck, even when it is in the list', () => {
    const withSelf = donorIndex([...base, graded]);
    for (let seed = 0; seed < 20; seed++) expect(drawDonors(graded, withSelf, 6, seed).map((d) => d.id)).not.toContain(graded.id);
  });

  it('is the same for the same seed and deck', () => {
    expect(drawDonors(graded, index, 6, 7)).toEqual(drawDonors(graded, index, 6, 7));
  });

  it('takes what there is when too few decks qualify', () => {
    expect(drawDonors(deck({ identity: RG }), index, 6, 7).map((d) => d.id)).toEqual([otherColours.id]);
  });
});

describe('binderFor', () => {
  it("holds the deck's cards, the donors' nonland cards and the staples", () => {
    const own = deck({ cardIds: [1, 2, 90] });
    const donorA = deck({ cardIds: [3, 4, 91] });
    const donorB = deck({ cardIds: [4, 5] });
    const nonland = new Set([1, 2, 3, 4, 5, 6, 7]);
    const binder = binderFor(own, [donorA, donorB], [6, 7, 1], (id) => nonland.has(id));
    expect([...binder.collection].sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5, 6, 7, 90]);
    expect([...binder.donorCards].sort((a, b) => a - b)).toEqual([3, 4, 5]);
    expect([...binder.stapleCards].sort((a, b) => a - b)).toEqual([1, 6, 7]);
  });
});

describe('typicality, distinctive cards and the minority cut', () => {
  const rates = new Map([
    [1, 0.9],
    [2, 0.5],
    [3, 0.1],
    [4, 0.05],
  ]);
  const rate = (id: number) => rates.get(id) ?? 0;

  it("typicality is the mean commander rate of the deck's nonland cards", () => {
    expect(typicality([1, 2, 3, 4], rate)).toBeCloseTo(0.3875);
    expect(typicality([], rate)).toBe(0);
  });

  it('distinctive cards are those under the rate cap', () => {
    expect(distinctiveCards([1, 2, 3, 4], rate)).toEqual([3, 4]);
  });

  it('the minority is the bottom quartile by typicality', () => {
    const decks = [0.8, 0.1, 0.5, 0.3, 0.9, 0.2, 0.7, 0.6].map((t, i) => ({ id: `d${i}`, typicality: t }));
    expect([...minorityDecks(decks)].sort()).toEqual(['d1', 'd5']);
  });
});

describe('collectionPool', () => {
  it("takes the commander's owned cards in pool order, then the colours' owned cards, each list capped", () => {
    const owned = new Set([1, 3, 4, 5, 7, 8, 9]);
    // Each list is capped before they merge, as serving_add_pool does: 1 takes a slot in both.
    expect(collectionPool([5, 1, 2, 3, 4], [9, 1, 8, 7, 6], owned, new Set([4]), 2)).toEqual([5, 1, 9]);
    expect(collectionPool([5, 1, 2, 3, 4], [9, 1, 8, 7, 6], owned, new Set([4]), 3)).toEqual([5, 1, 3, 9, 8]);
  });
});

describe('contrarianPick', () => {
  it('takes the nonland pool cards with the lowest commander rate first, ties by id', () => {
    const rates = new Map([
      [1, 0.9],
      [2, 0.1],
      [3, 0.1],
      [4, 0.0],
      [5, 0.5],
    ]);
    const nonland = new Set([1, 2, 3, 5]);
    expect(
      contrarianPick(
        [1, 2, 3, 4, 5],
        (id) => rates.get(id) ?? 0,
        (id) => nonland.has(id),
        3,
      ),
    ).toEqual([2, 3, 5]);
  });
});

describe('arm scoring', () => {
  // Only the parts armScoring touches or keeps: the core's test config isn't exported.
  const scoring = { weights: { add: {} }, build: { qualityFloor: 0.35 } } as unknown as ScoringConfig;

  it("names the arm's scorer for both of Build's modes, and sets Build's own gate at the played threshold", () => {
    expect(armScoring(scoring, 'blend', 'none').build).toMatchObject({ scorer: { collection: 'blend', allCards: 'blend' } });
    expect(armScoring(scoring, 'blend', 'none').build).not.toHaveProperty('pairGatePlayedMin');
    expect(armScoring(scoring, 'learned', 'played').build).toMatchObject({
      scorer: { collection: 'learned', allCards: 'learned' },
      pairGatePlayedMin: PAIR_PLAYED_MIN,
    });
    expect(armScoring(scoring, 'learned', 'played').weights).toBe(scoring.weights);
  });

  it('drops a live gate from an ungated arm, so a snapshot taken after go-live still measures v2 ungated', () => {
    const live = { ...scoring, build: { ...scoring.build, pairGatePlayedMin: 0.005 } } as ScoringConfig;
    expect(armScoring(live, 'learned', 'none').build).not.toHaveProperty('pairGatePlayedMin');
    expect(armScoring(live, 'learned', 'played').build.pairGatePlayedMin).toBe(PAIR_PLAYED_MIN);
  });

  it("sets all three gate keys on every arm, so a snapshot's band gate never leaks in", () => {
    const banded = {
      ...scoring,
      build: { ...scoring.build, pairGatePlayedMin: 0.05, pairGateBands: 'askedOrHigher', pairGateOwnPairs: true },
    } as ScoringConfig;
    for (const arm of [...PAIR_GATE_ARMS, ...LEVER_ARMS]) {
      const build = armScoring(banded, arm.scorer, arm.gate).build;
      expect(build).toMatchObject(pairGateKeys(arm.gate));
      expect(build.pairGateBands).toBeDefined();
      expect(build.pairGateOwnPairs).toBeDefined();
    }
    expect(armScoring(banded, 'learned', 'none').build).toMatchObject({ pairGateBands: 'all', pairGateOwnPairs: false });
    expect(armScoring(banded, 'learned', 'none').build).not.toHaveProperty('pairGatePlayedMin');
    expect(armScoring(banded, 'blend', 'played').build).toMatchObject({
      pairGatePlayedMin: PAIR_PLAYED_MIN,
      pairGateBands: 'all',
      pairGateOwnPairs: false,
    });
  });

  it('builds the pair-gate arms as hosted does per mode: live, then the band gate at each candidate with own pairs gated', () => {
    expect(PAIR_GATE_ARMS.map((a) => a.id)).toEqual(['live', ...PAIR_GATE_CANDIDATES.map((min) => `band-${min}`)]);
    for (const arm of PAIR_GATE_ARMS) expect(armScoring(scoring, arm.scorer, arm.gate).build.scorer).toEqual(LIVE_SCORERS);
    expect(armScoring(scoring, PAIR_GATE_ARMS[0]!.scorer, PAIR_GATE_ARMS[0]!.gate).build).toMatchObject({
      pairGatePlayedMin: PAIR_PLAYED_MIN,
      pairGateBands: 'all',
      pairGateOwnPairs: false,
    });
    for (const [i, min] of PAIR_GATE_CANDIDATES.entries())
      expect(armScoring(scoring, PAIR_GATE_ARMS[i + 1]!.scorer, PAIR_GATE_ARMS[i + 1]!.gate).build).toMatchObject({
        pairGatePlayedMin: min,
        pairGateBands: 'askedOrHigher',
        pairGateOwnPairs: true,
      });
  });

  it('freezes three arms: v2, v2 with the gate, the blend with the gate', () => {
    expect(LEVER_ARMS.map((a) => [a.id, a.scorer, a.gate])).toEqual([
      ['v2', 'learned', 'none'],
      ['v2+gate', 'learned', 'played'],
      ['blend+gate', 'blend', 'played'],
    ]);
  });
});

const at = (low: number, high: number): Interval => ({ mean: (low + high) / 2, low, high, halfWidth: (high - low) / 2 });
const flat = { land: 0, basic: 0, role: 0, curve: 0 };

describe('the verdict rule', () => {
  const arm = (over: Partial<ArmEvidence> = {}): ArmEvidence => ({
    recoveryVsBase: at(-0.002, 0.002),
    distinctiveVsBase: at(-0.002, 0.002),
    shapeVsBase: flat,
    pairingOnlyVsBase: at(-0.5, 0.5),
    ...over,
  });
  const blendWins = arm({ recoveryVsBase: at(0.01, 0.03), pairingOnlyVsBase: at(-12, -9) });
  const gateWins = arm({ pairingOnlyVsBase: at(-12, -9) });

  it('switches the blend in when recovery rises and nothing else gives', () => {
    expect(verdictFor(blendWins, gateWins, true).pick).toBe('blend+gate');
    expect(verdictFor(arm({ recoveryVsBase: at(0.01, 0.03), pairingOnlyVsBase: null }), gateWins, false).pick).toBe('blend+gate');
  });

  it('keeps the blend out when recovery only holds, distinctive recovery falls, the shape strays or pairing-only cards rise', () => {
    expect(verdictFor({ ...blendWins, recoveryVsBase: at(0, 0.03) }, gateWins, true).pick).toBe('v2+gate');
    expect(verdictFor({ ...blendWins, distinctiveVsBase: at(-0.006, 0.01) }, gateWins, true).pick).toBe('v2+gate');
    expect(verdictFor({ ...blendWins, shapeVsBase: { ...flat, curve: SHAPE_TOLERANCE + 0.01 } }, gateWins, true).pick).toBe('v2+gate');
    expect(verdictFor({ ...blendWins, shapeVsBase: { ...flat, curve: SHAPE_TOLERANCE } }, gateWins, true).pick).toBe('blend+gate');
    expect(verdictFor({ ...blendWins, pairingOnlyVsBase: at(0.1, 1) }, gateWins, true).pick).toBe('v2+gate');
  });

  it('switches the gate in when recovery holds and, from a collection, pairing-only cards fall', () => {
    const blendOut = arm();
    expect(verdictFor(blendOut, gateWins, true).pick).toBe('v2+gate');
    expect(verdictFor(blendOut, arm({ pairingOnlyVsBase: at(-1, 0.1) }), true).pick).toBe('v2');
    expect(verdictFor(blendOut, arm({ pairingOnlyVsBase: null }), false).pick).toBe('v2+gate');
    expect(verdictFor(blendOut, arm({ recoveryVsBase: at(-0.006, 0), pairingOnlyVsBase: at(-12, -9) }), true).pick).toBe('v2');
  });

  it('says why each arm failed', () => {
    const { reasons } = verdictFor(arm(), arm({ recoveryVsBase: at(-0.01, 0) }), false);
    expect(reasons).toEqual(['blend + gate: recovery does not rise', 'v2 + gate: recovery falls']);
  });
});

describe("the pair gate's pick rule (T145)", () => {
  const steady: ModeEvidence = {
    recoveryVsBase: at(-0.002, 0.002),
    distinctiveVsBase: at(-0.002, 0.002),
    shapeVsBase: flat,
    wellPlayedVsBase: at(-0.3, 0.2),
  };
  const gate = (min: number, carried: number, over: Partial<GateEvidence> = {}): GateEvidence => ({
    min,
    modes: { collection: steady, allCards: steady },
    carried,
    carriedVsBase: at(-3, -1),
    ...over,
  });
  const inMode = (mode: 'collection' | 'allCards', over: Partial<ModeEvidence>): Partial<GateEvidence> => ({
    modes: { collection: steady, allCards: steady, [mode]: { ...steady, ...over } },
  });

  it('takes the qualifying arm with the fewest pairing-carried cards', () => {
    expect(pickGate([gate(0.005, 3.1), gate(0.01, 1.2), gate(0.02, 1.9)]).min).toBe(0.01);
  });

  it('breaks a tie at one decimal toward the lowest threshold', () => {
    expect(pickGate([gate(0.02, 1.21), gate(0.01, 1.24), gate(0.005, 1.6)]).min).toBe(0.01);
  });

  it('drops an arm whose recovery, distinctive recovery, shape or well-played cards fall in either mode', () => {
    const fails: Partial<GateEvidence>[] = [
      inMode('collection', { recoveryVsBase: at(-RECOVERY_FLOOR - 0.001, 0.01) }),
      inMode('allCards', { recoveryVsBase: at(-RECOVERY_FLOOR - 0.001, 0.01) }),
      inMode('collection', { distinctiveVsBase: at(-0.02, -0.01) }),
      inMode('allCards', { shapeVsBase: { ...flat, land: SHAPE_TOLERANCE + 0.01 } }),
      inMode('collection', { wellPlayedVsBase: at(-1, -0.1) }),
    ];
    for (const over of fails) expect(pickGate([gate(0.01, 1, over), gate(0.02, 2)]).min).toBe(0.02);
    // At the floor exactly, and at the tolerance exactly, an arm still qualifies.
    const edge = inMode('allCards', { recoveryVsBase: at(-RECOVERY_FLOOR, 0), shapeVsBase: { ...flat, curve: SHAPE_TOLERANCE } });
    expect(pickGate([gate(0.01, 1, edge), gate(0.02, 2)]).min).toBe(0.01);
  });

  it('stays on live when no arm cuts pairing-carried cards or none qualifies, and says why', () => {
    const pick = pickGate([
      gate(0.01, 1, { carriedVsBase: at(-2, 0.1) }),
      gate(0.02, 1, inMode('allCards', { recoveryVsBase: at(-0.03, -0.01) })),
    ]);
    expect(pick.min).toBeNull();
    expect(pick.reasons).toEqual([
      'band gate at 1.0%: pairing-carried cards from a collection do not fall',
      'band gate at 2.0%: recovery falls from all cards',
    ]);
  });
});

describe('pairing-carried and well-played cards', () => {
  it('counts the cards the build without pairs lacks that the commander rarely plays at the bracket', () => {
    const played = new Map([
      [1, 0],
      [2, CARRIED_PLAYED_MAX / 2],
      [3, CARRIED_PLAYED_MAX],
      [4, 0],
    ]);
    // 1 and 2: carried; 3: played enough at the bracket; 4: the build without pairs takes it too.
    expect(pairingCarried([1, 2, 3, 4], new Set([4]), (id) => played.get(id) ?? 0)).toBe(2);
    expect(pairingCarried([1, 2], new Set([1, 2]), () => 0)).toBe(0);
  });

  it('counts the well-played cards a build holds', () => {
    const rates = new Map([
      [1, WELL_PLAYED_MIN],
      [2, WELL_PLAYED_MIN / 2],
    ]);
    expect(wellPlayedCount([1, 2, 3], (id) => rates.get(id) ?? 0)).toBe(1);
  });
});

describe('the rebuild path feeds the band gate (T145)', () => {
  const WHITE = 1;
  const COMMANDER = 1;
  /** Played by every casual deck and no other: well above today's gate over every bracket, never at bracket 3 or above. */
  const CASUAL_CARD = 10;
  const STAPLE = 11;
  const GAME_CHANGER = 12;
  /** Decks per band: over minDecks in the mid band alone, so the band read never falls back. */
  const DECKS_PER_BAND = 60;
  const catalogCard = (id: number, canBeCommander = false): CatalogCard => ({
    id,
    name: `Card ${id}`,
    colorIdentity: WHITE,
    canBeCommander,
    legal: true,
    isBasicLand: false,
    slug: `card-${id}`,
    partnerKind: null,
    partnerQualifier: null,
    releaseMonth: '2020-01',
    manaValue: 2,
    isLand: false,
    statType: canBeCommander ? 'creature' : 'sorcery',
    gameChanger: id === GAME_CHANGER,
  });
  const ids = [COMMANDER, CASUAL_CARD, STAPLE, GAME_CHANGER];
  // Only what counting decks and modelling a commander read.
  const data = {
    catalog: new Map(ids.map((id) => [id, catalogCard(id, id === COMMANDER)])),
    cards: new Map(ids.map((id) => [id, { legal: true, isBasicLand: false, colorIdentity: WHITE }])),
    facts: new Map(ids.map((id) => [id, { identity: WHITE, releaseMonth: '2020-01' }])),
    roles: new Map(),
    gameChangers: new Set([GAME_CHANGER]),
    pages: new Map(),
  } as unknown as Data;
  const brackets: BracketData = {
    rules: parseBracketRules({
      massLandDenialTagIds: [],
      extraTurnTagIds: [],
      massLandDenialFromBracket: 4,
      maxExtraTurnCards: {},
      extraTurnLoopResults: [],
      extraTurnLoopFromBracket: 4,
      gameChangerLimits: { '1': 0, '2': 0, '3': 3 },
      categoryLimits: {},
      twoCardComboFromBracket: 1,
    }),
    cards: { massLandDenial: new Set(), extraTurns: new Set() },
    combosByCard: new Map(),
  };
  const settings = {
    corpus: { shrinkAlpha: 20, minDecks: 50, fullDecks: 100, partnerPoolWeight: 0.25, edhrecPriorCap: 0, severeSynergyScore: 0.2 },
    scoring: { corpus: { synergyScale: 0.3, synergyShare: 0.6, baselineWeight: 0.5, neutralValue: 0.5 } },
    pairPoolDepth: 500,
  } as unknown as Settings;
  // Casual decks (no Game Changer: bracket 2) play the casual card; mid decks (one: bracket 3) play the Game Changer.
  const decks = [
    ...Array.from({ length: DECKS_PER_BAND }, () =>
      deck({ commanderIds: [COMMANDER], key: String(COMMANDER), identity: WHITE, cardIds: [CASUAL_CARD, STAPLE] }),
    ),
    ...Array.from({ length: DECKS_PER_BAND }, () =>
      deck({ commanderIds: [COMMANDER], key: String(COMMANDER), identity: WHITE, cardIds: [GAME_CHANGER, STAPLE] }),
    ),
  ];
  const model = setModel([COMMANDER], buildTraining(aggregate(decks, data, brackets), data), settings, data);
  // As `buildFor` hands them to `buildDeck`.
  const rates = new Map<number, CardPlayRates>(ids.map((id) => [id, model.rates(id)]));
  /** Any lift above 1: a pair worth reading. */
  const LIFT = 2;
  const lift = pmiIndex([[CASUAL_CARD, STAPLE, LIFT]]);
  const pmi = lift.get(CASUAL_CARD)?.get(STAPLE);
  const lifts = { own: lift, global: lift };
  const scoring = { build: {} } as unknown as ScoringConfig;
  const gated = (arm: (typeof PAIR_GATE_ARMS)[number]) =>
    gatedLifts(lifts, rates, model.corpus, armScoring(scoring, arm.scorer, arm.gate), 'mid');

  it('carries band counts for the commander and the card', () => {
    expect(model.corpus.bandDeckCounts?.[1]).toBe(DECKS_PER_BAND);
    expect(rates.get(CASUAL_CARD)?.bandDecksWith?.[0]).toBe(DECKS_PER_BAND);
    expect(rates.get(CASUAL_CARD)?.commanderRate?.inclusion).toBeGreaterThan(PAIR_PLAYED_MIN);
  });

  it('keeps a pair only casual decks play under live, and drops it, own pairs too, under every band arm', () => {
    const [live, ...bands] = PAIR_GATE_ARMS;
    expect(pmi).toBeGreaterThan(0);
    expect(gated(live!).global.get(CASUAL_CARD)?.get(STAPLE)).toBe(pmi);
    expect(gated(live!).own.get(CASUAL_CARD)?.get(STAPLE)).toBe(pmi);
    for (const arm of bands) {
      expect(gated(arm).global.get(CASUAL_CARD)?.get(STAPLE)).toBeUndefined();
      expect(gated(arm).own.get(CASUAL_CARD)?.get(STAPLE)).toBeUndefined();
    }
  });
});

describe('pairing-only cards and well-played cards lost', () => {
  const TOTAL = 0.6;
  const score = (parts: Partial<Record<ScoreComponent, number>>): ScoreBreakdown => {
    const sum = Object.values(parts).reduce((a, b) => a + b, 0);
    const none = { tag: 0, manaValue: 0, staple: 0, corpus: 0, votes: 0, role: 0, curve: 0, deck: 0, mana: 0 };
    const components: Record<ScoreComponent, number | null> = { ...none };
    const effectiveWeights: Record<ScoreComponent, number> = { ...none };
    // As a learned score reads: every component that pushed holds the total, its share of the push as its weight.
    for (const [k, v] of Object.entries(parts) as [ScoreComponent, number][]) {
      components[k] = TOTAL;
      effectiveWeights[k] = v / sum;
    }
    return { total: TOTAL, components, effectiveWeights };
  };

  it('is a rarely played card whose pair part outweighs its play-rate part', () => {
    const pairLed = score({ deck: 0.7, corpus: 0.3 });
    expect(isPairingOnly(pairLed, 0.001)).toBe(true);
    expect(isPairingOnly(pairLed, PAIR_PLAYED_MIN)).toBe(false);
    expect(isPairingOnly(score({ deck: 0.3, corpus: 0.7 }), 0.001)).toBe(false);
    expect(isPairingOnly(score({ corpus: 1 }), 0.001)).toBe(false);
  });

  it("counts the well-played cards of v2's build another build drops", () => {
    const rates = new Map([
      [1, 0.5],
      [2, 0.08],
      [3, 0.02],
    ]);
    expect(wellPlayedLost([1, 2, 3], new Set([1]), (id) => rates.get(id) ?? 0)).toBe(1);
    expect(wellPlayedLost([1, 2, 3], new Set([1, 2]), (id) => rates.get(id) ?? 0)).toBe(0);
  });
});

describe('collections', () => {
  const keys = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'];

  it('chooses up to the count among supported commanders, the same for the same seed and collection', () => {
    const supported = new Set(['b', 'd', 'f', 'h']);
    const chosen = chooseCommanders(keys, (k) => supported.has(k), 3, 7, 'hosted-1');
    expect(chosen).toHaveLength(3);
    for (const k of chosen) expect(supported.has(k)).toBe(true);
    expect(chooseCommanders([...keys].reverse(), (k) => supported.has(k), 3, 7, 'hosted-1')).toEqual(chosen);
    expect(chooseCommanders(keys, () => false, 3, 7, 'hosted-1')).toEqual([]);
    expect(chooseCommanders(keys, () => true, 20, 7, 'hosted-1')).toHaveLength(keys.length);
  });

  it('measures how alike two collections are', () => {
    expect(jaccard([1, 2, 3], [2, 3, 4])).toBe(0.5);
    expect(jaccard([], [])).toBe(0);
  });
});

describe('deck shape grades', () => {
  const tags = new Map<number, number[]>([
    [1, [7]],
    [2, [7]],
    [3, [7, 8]],
    [4, [8]],
  ]);
  const tagsOf = (id: number) => tags.get(id) ?? [];

  it('reports the largest tag count, the deck at it, and the largest overshoot', () => {
    expect(tagConcentration([1, 2, 3], [3, 4], tagsOf)).toEqual({ largest: 3, deckAtLargest: 1, excess: 2 });
    expect(tagConcentration([], [3], tagsOf)).toEqual({ largest: 0, deckAtLargest: 0, excess: 0 });
  });

  it('counts the cards out of place on the curve', () => {
    const mv = new Map([
      [1, 1],
      [2, 2],
      [3, 2],
      [4, 5],
    ]);
    expect(curveError([1, 2], [3, 4], (id) => mv.get(id) ?? 0)).toBe(1);
    expect(curveError([2], [3], (id) => mv.get(id) ?? 0)).toBe(0);
  });
});
