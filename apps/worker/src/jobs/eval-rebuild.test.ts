import { describe, expect, it } from 'vitest';
import type { ScoreBreakdown, ScoreComponent } from '@mtg/core/contract';
import type { Interval, ScoringConfig } from '@mtg/core/scoring';
import { chooseCommanders, jaccard } from './eval-collections';
import { collectionPool, type EvalDeck } from './eval-holdout';
import {
  armScoring,
  binderFor,
  chooseHandoff,
  contrarianPick,
  curveError,
  distinctiveCards,
  donorIndex,
  drawDonors,
  easeVerdictFor,
  isPairingOnly,
  LIVE_PICK,
  LEVER_ARMS,
  minorityDecks,
  PAIR_PLAYED_MIN,
  parseHandoff,
  SHAPE_TOLERANCE,
  tagConcentration,
  typicality,
  verdictFor,
  wellPlayedLost,
  type ArmEvidence,
  type LiveEvidence,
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

  it('freezes three arms: v2, v2 with the gate, the blend with the gate', () => {
    expect(LEVER_ARMS.map((a) => [a.id, a.scorer, a.gate])).toEqual([
      ['v2', 'learned', 'none'],
      ['v2+gate', 'learned', 'played'],
      ['blend+gate', 'blend', 'played'],
    ]);
  });
});

describe('the verdict rule', () => {
  const at = (low: number, high: number): Interval => ({ mean: (low + high) / 2, low, high, halfWidth: (high - low) / 2 });
  const flat = { land: 0, basic: 0, role: 0, curve: 0 };
  const arm = (over: Partial<ArmEvidence> = {}): ArmEvidence => ({
    recoveryVsV2: at(-0.002, 0.002),
    distinctiveVsV2: at(-0.002, 0.002),
    shapeVsV2: flat,
    pairingOnlyVsV2: at(-0.5, 0.5),
    ...over,
  });
  const blendWins = arm({ recoveryVsV2: at(0.01, 0.03), pairingOnlyVsV2: at(-12, -9) });
  const gateWins = arm({ pairingOnlyVsV2: at(-12, -9) });

  it('switches the blend in when recovery rises and nothing else gives', () => {
    expect(verdictFor(blendWins, gateWins, true).pick).toBe('blend+gate');
    expect(verdictFor(arm({ recoveryVsV2: at(0.01, 0.03), pairingOnlyVsV2: null }), gateWins, false).pick).toBe('blend+gate');
  });

  it('keeps the blend out when recovery only holds, distinctive recovery falls, the shape strays or pairing-only cards rise', () => {
    expect(verdictFor({ ...blendWins, recoveryVsV2: at(0, 0.03) }, gateWins, true).pick).toBe('v2+gate');
    expect(verdictFor({ ...blendWins, distinctiveVsV2: at(-0.006, 0.01) }, gateWins, true).pick).toBe('v2+gate');
    expect(verdictFor({ ...blendWins, shapeVsV2: { ...flat, curve: SHAPE_TOLERANCE + 0.01 } }, gateWins, true).pick).toBe('v2+gate');
    expect(verdictFor({ ...blendWins, shapeVsV2: { ...flat, curve: SHAPE_TOLERANCE } }, gateWins, true).pick).toBe('blend+gate');
    expect(verdictFor({ ...blendWins, pairingOnlyVsV2: at(0.1, 1) }, gateWins, true).pick).toBe('v2+gate');
  });

  it('switches the gate in when recovery holds and, from a collection, pairing-only cards fall', () => {
    const blendOut = arm();
    expect(verdictFor(blendOut, gateWins, true).pick).toBe('v2+gate');
    expect(verdictFor(blendOut, arm({ pairingOnlyVsV2: at(-1, 0.1) }), true).pick).toBe('v2');
    expect(verdictFor(blendOut, arm({ pairingOnlyVsV2: null }), false).pick).toBe('v2+gate');
    expect(verdictFor(blendOut, arm({ recoveryVsV2: at(-0.006, 0), pairingOnlyVsV2: at(-12, -9) }), true).pick).toBe('v2');
  });

  it('says why each arm failed', () => {
    const { reasons } = verdictFor(arm(), arm({ recoveryVsV2: at(-0.01, 0) }), false);
    expect(reasons).toEqual(['blend + gate: recovery does not rise', 'v2 + gate: recovery falls']);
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

describe('the EASE rule (T125 Task 6)', () => {
  const at = (low: number, high: number): Interval => ({ mean: (low + high) / 2, low, high, halfWidth: (high - low) / 2 });
  const flat = { land: 0, basic: 0, role: 0, curve: 0 };
  const level = (over: Partial<LiveEvidence> = {}): LiveEvidence => ({
    recovery: at(-0.002, 0.002),
    distinctive: at(-0.002, 0.002),
    pairingOnly: at(-0.5, 0.5),
    shape: flat,
    ...over,
  });

  it('grades each mode against T127 live setting', () => {
    expect(LIVE_PICK).toEqual({ collection: 'blend+gate', allCards: 'v2+gate' });
  });

  it('beats when recovery rises and every guard holds, ties when it moves neither way, loses when it falls', () => {
    expect(easeVerdictFor(level({ recovery: at(0.01, 0.03) })).outcome).toBe('beats');
    expect(easeVerdictFor(level()).outcome).toBe('ties');
    expect(easeVerdictFor(level({ recovery: at(-0.03, -0.01) })).outcome).toBe('loses');
  });

  it('loses on drift or a broken guard, however much recovery rises', () => {
    const rising = { recovery: at(0.01, 0.03) };
    expect(easeVerdictFor(level({ ...rising, pairingOnly: at(0.2, 1.5) })).reasons).toEqual(['pairing-only cards rise']);
    expect(easeVerdictFor(level({ ...rising, distinctive: at(-0.006, 0.01) })).outcome).toBe('loses');
    expect(easeVerdictFor(level({ ...rising, shape: { ...flat, role: SHAPE_TOLERANCE + 0.01 } })).outcome).toBe('loses');
    // At the floor and the tolerance exactly, the guards still hold.
    expect(easeVerdictFor(level({ ...rising, distinctive: at(-0.005, 0.01), shape: { ...flat, curve: SHAPE_TOLERANCE } })).outcome).toBe(
      'beats',
    );
  });
});

describe('handoff points (T125 Task 6b)', () => {
  const at = (mean: number): Interval => ({ mean, low: mean - 0.01, high: mean + 0.01, halfWidth: 0.01 });

  it('reads roles, bands or a count of nonland cards, and nothing else', () => {
    expect(['roles', 'bands', '30', ' 45 '].map(parseHandoff)).toEqual(['roles', 'bands', 30, 45]);
    for (const bad of ['0', '-5', '2.5', 'curve', '']) expect(() => parseHandoff(bad)).toThrow(/handoffs/);
  });

  it('chooses the best outcome first, then the higher recovery, then the earlier point', () => {
    const roles = { id: 'roles', outcome: 'ties' as const, recovery: at(0.02) };
    const at30 = { id: '30', outcome: 'beats' as const, recovery: at(0.01) };
    const at45 = { id: '45', outcome: 'beats' as const, recovery: at(0.015) };
    expect(chooseHandoff([roles, at30, at45])?.id).toBe('45');
    expect(chooseHandoff([roles, { ...at30, outcome: 'loses' as const }])?.id).toBe('roles');
    expect(chooseHandoff([at30, { ...at30, id: 'later' }])?.id).toBe('30');
    expect(chooseHandoff([])).toBeNull();
  });
});
