import { describe, expect, it } from 'vitest';
import { BRACKET_BANDS, parseBracketRules, type BracketBand, type PowerCuts } from '@mtg/core/commander';
import type { Bracket, ScoreBreakdown, ScoreComponent, StatTargets } from '@mtg/core/contract';
import { targetsAtBracket } from '@mtg/core/journey';
import {
  affinityTracker,
  gatedLifts,
  LEARNED_ADD_FEATURES_V2,
  LEARNED_ADD_FEATURES_V5,
  pmiIndex,
  type CardPlayRates,
  type GradeInputsOf,
  type Interval,
  type LearnedRanker,
  type ScoringConfig,
} from '@mtg/core/scoring';
import type { BracketData } from '../lib/bracket-data';
import type { CatalogCard } from '../lib/corpus';
import { HEALTH_CHECKS, type HealthData } from './deck-health';
import type { HealthScoreRow } from './health-score';
import { siteBuilds } from './eval-bracket-builds';
import { ANSWER_TAG_IDS } from './eval-build-checklist';
import { chooseCommanders, jaccard } from './eval-collections';
import {
  aggregate,
  buildTraining,
  collectionPool,
  setModel,
  type buildFor,
  type Data,
  type EvalDeck,
  type SetModel,
  type Settings,
} from './eval-holdout';
import {
  armBuilder,
  armScoring,
  GRADE_RECOVERY_GUARD,
  gamesSalt,
  gradeArms,
  pickGradeArm,
  parseGradePicks,
  parseExtraCombos,
  withExtraCombos,
  rebuildSample,
  REBUILD_MIN_COMMANDER_DECKS,
  type GradeArmEvidence,
  type GradePoolEvidence,
  CARRIED_PLAYED_MAX,
  FALLBACK_SCORERS,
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
  LIVE_ARMS,
  LIVE_PAIR_GATE_MIN,
  noPairsArms,
  pairSwap,
  pairWorthLines,
  withoutPairSignal,
  minorityDecks,
  PAIR_PLAYED_MIN,
  SHAPE_TOLERANCE,
  tagConcentration,
  typicality,
  verdictFor,
  wellPlayedLost,
  type ArmEvidence,
  type CommanderWorld,
} from './eval-rebuild';
import { buildReader, inFixedOrder, readMode, type HealthMode, type Reading } from './rebuild-health';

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
    for (const arm of [...PAIR_GATE_ARMS, ...LEVER_ARMS, ...LIVE_ARMS]) {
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

  it('builds the pair-gate arms with the fallback scorer per mode: the gate over every bracket, then the band gate at each candidate with own pairs gated', () => {
    expect(PAIR_GATE_ARMS.map((a) => a.id)).toEqual(['live', ...PAIR_GATE_CANDIDATES.map((min) => `band-${min}`)]);
    for (const arm of PAIR_GATE_ARMS) expect(armScoring(scoring, arm.scorer, arm.gate).build.scorer).toEqual(FALLBACK_SCORERS);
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

  it("sets hosted's gate on each live arm, all three keys, whatever gate the snapshot holds (T132)", () => {
    expect(LIVE_ARMS.map((a) => [a.id, a.scorer])).toEqual([
      ['blend', 'blend'],
      ['learned', 'learned'],
    ]);
    const snapshots = [
      scoring,
      // The gate before T145, as the 2026-12-15 snapshot holds it: one key, the others unset.
      { ...scoring, build: { ...scoring.build, pairGatePlayedMin: PAIR_PLAYED_MIN } },
      { ...scoring, build: { ...scoring.build, pairGatePlayedMin: 0.05, pairGateBands: 'all', pairGateOwnPairs: false } },
    ] as ScoringConfig[];
    for (const snapshot of snapshots)
      for (const arm of LIVE_ARMS) {
        const build = armScoring(snapshot, arm.scorer, arm.gate).build;
        expect(build.pairGatePlayedMin).toBe(LIVE_PAIR_GATE_MIN);
        expect(build.pairGateBands).toBe('askedOrHigher');
        expect(build.pairGateOwnPairs).toBe(true);
        expect(build.scorer).toEqual({ collection: arm.scorer, allCards: arm.scorer });
      }
  });

  it('freezes three arms: v2, v2 with the gate, the blend with the gate', () => {
    expect(LEVER_ARMS.map((a) => [a.id, a.scorer, a.gate])).toEqual([
      ['v2', 'learned', 'none'],
      ['v2+gate', 'learned', 'played'],
      ['blend+gate', 'blend', 'played'],
    ]);
  });
});

describe('the live arms build as the site builds (T132)', () => {
  const targets = (label: string) => ({ label }) as unknown as StatTargets;
  const today = targets('today');
  const bandTargets = new Map<BracketBand, StatTargets>(BRACKET_BANDS.map((band) => [band, targets(band)]));
  const cuts: PowerCuts = { 2: 0.02, 3: 0.05, 4: 0.08, 5: 0.4 };
  const cedhRate = () => 0.1;
  /** The app's targets for a set (`statTargetsFor`): overall lines, and a group's own for the mid and high groups only. */
  const lines = (lands: number) => ({ lands, basicLands: lands - 20, roles: [], curve: [lands], types: [] });
  const served = {
    source: 'blended',
    label: 'overall',
    ...lines(37),
    colourSourceCap: null,
    groups: { mid: { source: 'commander', label: 'mid', ...lines(36) }, high: { source: 'commander', label: 'high', ...lines(34) } },
  } as unknown as StatTargets;
  // The snapshot's gate, which no live build may read, and hosted's two corpus switches.
  const scoring = {
    build: { pairGatePlayedMin: PAIR_PLAYED_MIN },
    corpus: { bandTargets: true, bandMatched: true },
  } as unknown as ScoringConfig;
  const settings = { scoring } as unknown as Settings;
  const data = {} as Data;
  const brackets = {} as BracketData;
  const world: CommanderWorld = { commanderIds: [1], set: {} as SetModel, played: () => 0, sets: { targets: today, bandTargets } };
  const MONTH = '2026-10';
  const calls: Parameters<typeof buildFor>[] = [];
  const build = ((...args: Parameters<typeof buildFor>) => {
    calls.push(args);
    return {};
  }) as unknown as typeof buildFor;
  const site = siteBuilds({
    data,
    brackets,
    grader: { targetsFor: () => today, servedFor: () => served, bandTargetsFor: () => bandTargets },
    cuts,
    cedhRate,
    build,
  });
  const buildArm = armBuilder({ settings, data, brackets, site });
  /** The one `buildFor` call a build made. */
  const only = (run: () => unknown) => {
    calls.length = 0;
    run();
    expect(calls).toHaveLength(1);
    const [commanderIds, bracket, model, used, , , month, owned, options] = calls[0]!;
    return { commanderIds, bracket, model, used, month, owned, options };
  };

  it("each live arm reaches buildFor with its scorer, hosted's gate, the asked group's targets and the power limit", () => {
    for (const arm of LIVE_ARMS) {
      const call = only(() => buildArm(arm, world, undefined, 3, MONTH));
      expect(call).toMatchObject({ commanderIds: [1], bracket: 3, model: world.set, month: MONTH, owned: undefined });
      expect(call.used.scoring.build).toEqual({
        scorer: { collection: arm.scorer, allCards: arm.scorer },
        pairGatePlayedMin: LIVE_PAIR_GATE_MIN,
        pairGateBands: 'askedOrHigher',
        pairGateOwnPairs: true,
      });
      expect(call.options?.statTargets).toBe(bandTargets.get('mid'));
      expect(call.options?.powerLimit).toEqual({ cuts, ceiling: cuts[4], target: cuts[3], rate: cedhRate });
      expect(call.options).not.toHaveProperty('competitive');
    }
  });

  it("hands Build the targets the app's own targetsAtBracket picks at every bracket, the overall lines for a group left out", () => {
    const sets = site.servedTargetsOf(world.set, []);
    expect(sets.targets).toBe(served);
    expect(sets.bandTargets.get('low')).toBe(served);
    for (const bracket of [1, 2, 3, 4, 5] as Bracket[]) {
      const call = only(() => buildArm(LIVE_ARMS[0]!, { ...world, sets }, undefined, bracket, MONTH));
      expect(call.options?.statTargets).toEqual(targetsAtBracket(served, bracket, false));
    }
    expect(targetsAtBracket(served, 3, false).lands).toBe(36);
  });

  it('a collection build and the build reading no pairs go the same way', () => {
    const owned = new Set([5, 6]);
    const call = only(() => buildArm({ scorer: 'blend', gate: 'none' }, world, owned, 2, MONTH, { pairs: false }));
    expect(call.owned).toBe(owned);
    expect(call.options).toMatchObject({ pairs: false, statTargets: bandTargets.get('low') });
    // Bracket 2 aims at no cEDH share and stays under bracket 3's cut.
    expect(call.options?.powerLimit).toMatchObject({ ceiling: cuts[3], target: 0 });
  });

  it("a deck our rules read at 5 is built Unlimited: bracket 4's share, no ceiling, the high group's targets", () => {
    const call = only(() => buildArm(LIVE_ARMS[0]!, world, undefined, 5, MONTH));
    expect(call.options?.statTargets).toBe(bandTargets.get('high'));
    expect(call.options?.powerLimit).toMatchObject({ ceiling: Infinity, target: cuts[4] });
    expect(call.options).not.toHaveProperty('competitive');
  });

  it("reads today's targets and no power limit with the corpus switches off", () => {
    const off = { scoring: { ...scoring, corpus: {} } } as unknown as Settings;
    const call = only(() => armBuilder({ settings: off, data, brackets, site })(LIVE_ARMS[0]!, world, undefined, 3, MONTH));
    expect(call.options?.statTargets).toBe(today);
    expect(call.options).not.toHaveProperty('powerLimit');
  });

  it('without the site set-up an arm builds as before: no targets, no power limit', () => {
    const frozen = armBuilder({ settings, data, brackets, site: null, build });
    for (const arm of [...LEVER_ARMS, ...PAIR_GATE_ARMS]) {
      const call = only(() => frozen(arm, world, undefined, 3, MONTH));
      expect(call.options).toEqual({});
      expect(call.used.scoring.build).toMatchObject(pairGateKeys(arm.gate));
    }
    expect(only(() => frozen({ scorer: 'learned', gate: 'none' }, world, undefined, 3, MONTH, { pairs: false })).options).toEqual({
      pairs: false,
    });
  });

  it('refuses a live build for a commander set without targets', () => {
    expect(() => buildArm(LIVE_ARMS[0]!, { ...world, sets: null }, undefined, 3, MONTH)).toThrow(/Deck stats targets/);
  });

  describe("the card grade's arms (T131)", () => {
    const row = (version: 2 | 5, fittedOn: string): LearnedRanker => {
      const features = version === 5 ? [...LEARNED_ADD_FEATURES_V5] : [...LEARNED_ADD_FEATURES_V2];
      const zeros = () => new Array<number>(features.length).fill(0);
      return {
        version,
        features,
        weights: zeros(),
        mean: zeros(),
        scale: features.map(() => 1),
        calibration: { slope: 1, intercept: 0 },
        params: { tiltPriorDecks: 100, commanderBandPriorDecks: 20, newCardMonths: 6, bandMatched: true },
        fittedOn,
      } as LearnedRanker;
    };
    const h = row(5, 'H');
    const hu = row(5, 'HU');
    const arms = gradeArms([
      { id: 'h', label: 'H', learned: h },
      { id: 'hu', label: 'HU', learned: hu },
    ]);
    /** The commander's grade inputs, as `gradeInputOf` would give them: one reader per commander set. */
    const inputs: GradeInputsOf = () => {
      throw new Error('not read in a stand-in build');
    };
    const graded: CommanderWorld = { ...world, grade: inputs };

    it("builds the blend and v2 as the live arms do, then each row with the learned scorer under hosted's gate", () => {
      expect(arms.slice(0, 2)).toEqual([...LIVE_ARMS]);
      expect(arms.slice(2).map((arm) => [arm.id, arm.scorer, arm.learned])).toEqual([
        ['h', 'learned', h],
        ['hu', 'learned', hu],
      ]);
      for (const arm of arms) expect(arm.gate).toEqual(LIVE_ARMS[0]!.gate);
    });

    it("hands Build the arm's own row and the commander's grade inputs; today's scorers get neither", () => {
      for (const arm of arms.slice(2)) {
        const call = only(() => buildArm(arm, graded, undefined, 3, MONTH));
        expect(call.used.scoring.learned).toBe(arm.learned);
        expect(call.options?.gradeInputs).toBe(inputs);
        expect(call.used.scoring.build).toEqual(only(() => buildArm(LIVE_ARMS[1]!, graded, undefined, 3, MONTH)).used.scoring.build);
      }
      for (const arm of LIVE_ARMS) {
        const call = only(() => buildArm(arm, graded, undefined, 3, MONTH));
        expect(call.used.scoring.learned).toBe(scoring.learned);
        expect(call.options).not.toHaveProperty('gradeInputs');
      }
    });

    it('keeps the grade inputs on the build that reads no pairs, and refuses a grade row without them', () => {
      const call = only(() => buildArm({ scorer: 'learned', gate: 'none', learned: h }, graded, new Set([5]), 3, MONTH, { pairs: false }));
      expect(call.options).toMatchObject({ pairs: false, gradeInputs: inputs });
      expect(() => buildArm(arms[2]!, world, undefined, 3, MONTH)).toThrow(/grade inputs/);
      expect(() => buildArm({ ...arms[2]!, learned: row(2, 'v2') }, world, undefined, 3, MONTH)).not.toThrow();
    });

    it('--no-pairs: live is the grade row under the live gate in both modes, and the other arm differs only in how scores read pairs', () => {
      const affinity = { backoffBeta: 50, halfValue: 0.1 };
      const buildWith = armBuilder({
        settings: { scoring: { ...scoring, affinity } } as unknown as Settings,
        data,
        brackets,
        site,
      });
      const [live, noPairs] = noPairsArms({ id: 'hu', label: 'HU', learned: hu });
      for (const owned of [undefined, new Set([5])]) {
        const a = only(() => buildWith(live!, graded, owned, 3, MONTH));
        const b = only(() => buildWith(noPairs!, graded, owned, 3, MONTH));
        expect(a.used.scoring.learned).toBe(hu);
        expect(a.used.scoring.build).toMatchObject({
          scorer: { collection: 'learned', allCards: 'learned' },
          pairGatePlayedMin: LIVE_PAIR_GATE_MIN,
          pairGateBands: 'askedOrHigher',
          pairGateOwnPairs: true,
        });
        expect(a.used.scoring.affinity).toEqual(affinity);
        expect(b.used.scoring).toEqual({ ...a.used.scoring, affinity: { ...affinity, halfValue: Infinity } });
        // Build is still handed the pairs: its combos ask for the commander's own.
        expect(b.options).toEqual(a.options);
        expect(b.options).not.toHaveProperty('pairs');
      }
    });
  });
});

describe("the grade arm's pick per mode (T131)", () => {
  const share = (low: number, high: number, commanders = 100) => ({
    mean: (low + high) / 2,
    low,
    high,
    halfWidth: (high - low) / 2,
    commanders,
  });
  const pool = (low: number, high: number, over: Partial<GradePoolEvidence> = {}): GradePoolEvidence => ({
    words: 'from a binder',
    share: share(low, high),
    brokenRules: 0.1,
    fallbackBrokenRules: 0.1,
    ...over,
  });
  const arm = (id: string, pools: GradePoolEvidence[], recoveryVsV2 = 0): GradeArmEvidence => ({
    id,
    label: id.toUpperCase(),
    pools,
    recoveryVsV2,
  });

  it('takes an arm whose builds read better in one pool and worse in none, the higher share between two', () => {
    expect(pickGradeArm([arm('h', [pool(0.52, 0.6), pool(0.45, 0.58, { words: 'from real collections' })])]).pick).toBe('h');
    expect(pickGradeArm([arm('h', [pool(0.52, 0.6)]), arm('hu', [pool(0.55, 0.65)])]).pick).toBe('hu');
    expect(pickGradeArm([arm('h', [pool(0.52, 0.6)]), arm('hu', [pool(0.52, 0.6)])]).pick).toBe('h');
  });

  it('keeps the fallback scorer when no interval lies clear above an even split, or a pool reads worse', () => {
    const none = pickGradeArm([
      arm('h', [pool(0.48, 0.56)]),
      arm('hu', [pool(0.55, 0.65), pool(0.4, 0.48, { words: 'from real collections' })]),
    ]);
    expect(none.pick).toBeNull();
    expect(none.reasons.join('. ')).toContain('H: its builds read better clearly nowhere');
    expect(none.reasons.join('. ')).toContain('HU: from real collections its builds read worse');
  });

  it('drops an arm past a guard: recovery more than a point under v2, or more broken rules than the fallback scorer', () => {
    expect(GRADE_RECOVERY_GUARD).toBe(0.01);
    expect(pickGradeArm([arm('h', [pool(0.55, 0.65)], -0.011)]).pick).toBeNull();
    expect(pickGradeArm([arm('h', [pool(0.55, 0.65)], -0.009)]).pick).toBe('h');
    const broken = pickGradeArm([arm('h', [pool(0.55, 0.65, { brokenRules: 0.2 })])]);
    expect(broken.pick).toBeNull();
    expect(broken.reasons[0]).toContain('0.20 broken rules per build against 0.10');
  });

  it('reads a pool without builds as no evidence', () => {
    expect(pickGradeArm([arm('h', [pool(0.55, 0.65), pool(0.2, 0.3, { share: share(0.2, 0.3, 0) })])]).pick).toBe('h');
    expect(pickGradeArm([arm('h', [])]).reasons[0]).toContain('no paired builds');
  });
});

describe("the Combos step's cap per run (--extra-combos, T130)", () => {
  it('takes a whole number, 0 or more', () => {
    expect(parseExtraCombos('0')).toBe(0);
    expect(parseExtraCombos('3')).toBe(3);
    for (const bad of ['', ' ', '-1', '1.5', 'two']) expect(() => parseExtraCombos(bad)).toThrow('--extra-combos takes');
    // The flag with no value after it (last, or followed by another flag) is an error, not a run at the snapshot's cap.
    for (const missing of [undefined, '--health']) expect(() => parseExtraCombos(missing)).toThrow('--extra-combos needs a value');
  });

  it('sets only the cap, over every other build key', () => {
    const scoring = {
      build: { scorer: { collection: 'blend', allCards: 'learned' }, qualityFloor: 0.2 },
      weights: {},
    } as unknown as ScoringConfig;
    const capped = withExtraCombos(scoring, 2);
    expect(capped.build).toEqual({ ...scoring.build, extraCombos: 2 });
    expect(capped.weights).toBe(scoring.weights);
    expect(scoring.build).not.toHaveProperty('extraCombos');
  });
});

describe("the final half's frozen picks and fresh sample (T131 Task 8)", () => {
  it('reads one arm or none per mode, both modes named once, each a row the run has', () => {
    expect(parseGradePicks('collection=hu,allCards=hu', ['h', 'hu'])).toEqual({ collection: 'hu', allCards: 'hu' });
    expect(parseGradePicks('allCards=h, collection=none', ['h', 'hu'])).toEqual({ collection: null, allCards: 'h' });
    expect(() => parseGradePicks('collection=hu', ['h', 'hu'])).toThrow('no arm for allCards');
    expect(() => parseGradePicks('collection=x,allCards=hu', ['h', 'hu'])).toThrow('no grade row "x"');
    expect(() => parseGradePicks('collection=h,collection=hu,allCards=hu', ['h', 'hu'])).toThrow('twice');
    expect(() => parseGradePicks('binder=h,allCards=hu', ['h', 'hu'])).toThrow('--grade-pick takes');
  });

  const big = deck().key;
  const held = Array.from({ length: 200 }, () => deck({ commanderIds: [Number(big)] }));
  const thin = deck();
  const baseDecks = (key: string) => (key === big ? REBUILD_MIN_COMMANDER_DECKS : REBUILD_MIN_COMMANDER_DECKS - 1);

  it('draws the same sample every run, from commanders with enough base decks', () => {
    const a = rebuildSample([...held, thin], baseDecks, 7, 50);
    expect(a.eligible).toHaveLength(held.length);
    expect(a.graded).toHaveLength(50);
    expect(rebuildSample([...held, thin], baseDecks, 7, 50).graded).toEqual(a.graded);
    expect(a.leftOut).toBe(0);
  });

  it('never draws a deck an earlier read listed, and draws the rest fresh', () => {
    const before = rebuildSample(held, baseDecks, 7, 50).graded;
    const leaveOut = new Set(before.map((d) => d.id));
    const fresh = rebuildSample(held, baseDecks, 7, 50, leaveOut);
    expect(fresh.leftOut).toBe(50);
    expect(fresh.graded).toHaveLength(50);
    expect(fresh.graded.some((d) => leaveOut.has(d.id))).toBe(false);
    // A fresh salt: not the old draw's next 50 from the same shuffle.
    const remainder = rebuildSample(held, baseDecks, 7, 100).graded.slice(50);
    expect(fresh.graded.map((d) => d.id)).not.toEqual(remainder.map((d) => d.id));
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

describe('what pairing is worth (--no-pairs)', () => {
  it('reads a paired card as live reads a card with no pairs: 0', () => {
    const scoring = { affinity: { backoffBeta: 50, halfValue: 0.1 } } as unknown as ScoringConfig;
    const lifts = { own: pmiIndex([[1, 2, 3]]), global: pmiIndex([]) };
    const weights = new Map([[1, { rate: 0.2, keyDecks: 100 }]]);
    const affinityWith = (s: ScoringConfig, id: number) => {
      const tracker = affinityTracker(lifts, weights, s.affinity);
      tracker.add(1);
      return tracker.of(id)?.value;
    };
    expect(affinityWith(scoring, 2)).toBeGreaterThan(0);
    expect(affinityWith(scoring, 3)).toBe(0);
    expect(affinityWith(withoutPairSignal(scoring), 2)).toBe(0);
  });

  it('ties two builds of the same cards, whatever order they were picked in', () => {
    // One-, two- and five-mana spells and two basics: the order of the library decides which are drawn.
    const spells = Array.from({ length: 60 }, (_, i) => i + 1);
    const land = (id: number, name: string) =>
      [id, { summary: { id, typeLine: `Basic Land — ${name}` }, legal: true, isBasicLand: true }] as const;
    const basics = [land(901, 'Forest'), land(902, 'Island')];
    const healthData = {
      cards: new Map<number, unknown>([
        ...spells.map(
          (id) => [id, { summary: { id, typeLine: 'Sorcery', manaCost: ['{G}', '{1}{U}', '{4}{G}'][id % 3] }, legal: true }] as const,
        ),
        ...basics,
      ]),
      mana: new Map([
        [901, { producedMana: 'G' }],
        [902, { producedMana: 'U' }],
      ]),
      basics: new Map([
        ['G', basics[0]![1]],
        ['U', basics[1]![1]],
      ]),
      nonland: new Set(spells),
      text: new Map([
        [901, '({t}: add {g}.)'],
        [902, '({t}: add {u}.)'],
      ]),
      tapped: new Set(),
      tagIds: Object.values(ANSWER_TAG_IDS),
      cardTags: new Map(),
      keywords: new Map(),
    } as unknown as HealthData;
    const scoreRow = { checks: ['manaSpentBy6'], weights: [1], mean: [0], scale: [1] } as unknown as HealthScoreRow;
    const read = buildReader(healthData, scoreRow, 7);
    const built = {
      commanderIds: [],
      cardIds: spells,
      basics: new Map([
        ['G', 20],
        ['U', 19],
      ] as const),
    };
    const reordered = {
      commanderIds: [],
      cardIds: [...spells].reverse(),
      basics: new Map([
        ['U', 19],
        ['G', 20],
      ] as const),
    };
    const live = gamesSalt('allCards', 'live', true);
    const noPairs = gamesSalt('allCards', 'no-pairs', true);
    // Picked in another order the same cards play other games; in one order, the same ones.
    expect(read(reordered, noPairs, 'd').score).not.toBe(read(built, live, 'd').score);
    const a = read(inFixedOrder(built), live, 'd');
    const b = read(inFixedOrder(reordered), noPairs, 'd');
    expect(b).toEqual(a);
    const arms = [
      { id: 'live', name: 'the live arm' },
      { id: 'no-pairs', name: 'the no-pairs arm' },
    ] as const;
    const health = (reading: Reading) => ({ reading, brokenRules: 0, reach: 0 });
    const rows = [{ group: 'g', arms: { live: health(a), 'no-pairs': health(b) }, own: null, shared: 1, again: null }];
    const mode: HealthMode = { title: '', words: '', over: 'commanders', fromCollection: false, rows, recovery: null };
    for (const measure of readMode(mode, arms, { bootstrapResamples: 10, seed: 7 }).measures) expect(measure.arms.mean).toBe(0.5);
  });

  it("keeps every other mode's games as they were seeded: by pool and arm", () => {
    expect(gamesSalt('collection', 'blend', false)).toBe('collection:blend');
    expect(gamesSalt('real', 'hu', false)).toBe('real:hu');
  });

  const played = new Map([
    [1, 0.009],
    [2, 0.01],
    [3, 0.05],
    [4, 0.051],
    [5, 0.4],
    [6, 0],
  ]);
  const facts = {
    played: (id: number) => played.get(id) ?? 0,
    manaValue: (id: number) => id,
    hasRole: (id: number) => id % 2 === 0,
    instantAnswers: (ids: readonly number[]) => ids.filter((id) => id === 4).length,
  };

  it('counts the cards on each side at any play rate, in three bands', () => {
    const swap = pairSwap(new Set([1, 2, 3, 4, 9]), new Set([5, 6, 9]), facts);
    expect(swap.live).toMatchObject({ cards: 4, rare: 1, some: 2, ordinary: 1, manaValue: 10, withRole: 2, instantAnswers: 1 });
    expect(swap.live.played).toBeCloseTo(0.12);
    expect(swap.noPairs).toMatchObject({ cards: 2, rare: 1, some: 0, ordinary: 1, manaValue: 11, withRole: 1, instantAnswers: 0 });
    expect(pairSwap(new Set([1]), new Set([1]), facts).live.cards).toBe(0);
  });

  it('opens with the share per pool, then the cards, then what it cannot tell', () => {
    const e = { bootstrapResamples: 100, seed: 7 };
    const arms = [
      { id: 'live', name: 'the live arm' },
      { id: 'no-pairs', name: 'the no-pairs arm' },
    ] as const;
    // Live reads better for every commander on the score, and the same on every check.
    const reading = (score: number) => ({ ...Object.fromEntries(HEALTH_CHECKS.map((c) => [c.key, 1])), score }) as Reading;
    const health = (score: number) => ({ reading: reading(score), brokenRules: 0, reach: 0 });
    const groups = ['a', 'b', 'c'];
    const mode: HealthMode = {
      title: 'Build from all cards',
      words: 'from all cards',
      over: 'commanders',
      fromCollection: false,
      rows: groups.map((group) => ({ group, arms: { live: health(1), 'no-pairs': health(0) }, own: null, shared: 0.9, again: null })),
      recovery: null,
    };
    const swaps = groups.map((group) => ({ group, swap: pairSwap(new Set([1, 2]), new Set([5, 6]), facts) }));
    const pools = [{ result: readMode(mode, arms, e), swaps }];
    const lines = pairWorthLines(pools, null, e);
    const text = lines.join('\n');
    expect(lines[0]).toBe('## Do decks work better with pairs?');
    expect(text).toContain(
      '**From all cards: decks work better with pairs.** With pairs the deck works better in 100% (100%–100%) of 3 builds',
    );
    expect(text).toContain('On shared theme alone: 50%');
    expect(text).toContain('| From all cards, in with pairs | 2.0 (2.0–2.0) | 0.9% | 1.0 | 1.0 | 0.0 | 1.50 | 1.0 | 0.0 |');
    expect(text).toContain('| From all cards, in without pairs | 2.0 (2.0–2.0) | 20.0% | 1.0 | 0.0 | 1.0 | 5.50 | 1.0 | 0.0 |');
    expect(text.indexOf('## The cards pairing decides')).toBeLessThan(text.indexOf("## What this can't tell"));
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
