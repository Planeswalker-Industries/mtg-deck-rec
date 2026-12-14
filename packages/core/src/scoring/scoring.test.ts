import { describe, expect, it } from 'vitest';
import { TEST_SCORING } from './test-config';
import type { CardId } from '../contract';
import { scoreCuts, type CutCandidate, type RoleTarget } from './cut';
import { blendScore, manaValueProximity } from './swap';

describe('blendScore', () => {
  it('renormalizes weights over the components that have data', () => {
    const score = blendScore(
      { tag: 1, manaValue: 0.5, staple: 0.8, corpus: null, votes: null, role: null },
      TEST_SCORING.weights.swap.collection_less,
    );
    expect(score.effectiveWeights.corpus).toBe(0);
    expect(score.effectiveWeights.votes).toBe(0);
    expect(score.effectiveWeights.tag + score.effectiveWeights.manaValue + score.effectiveWeights.staple).toBeCloseTo(1);
    expect(score.total).toBeCloseTo((0.4 * 1 + 0.1 * 0.5 + 0.2 * 0.8) / 0.7);
  });

  it('ranks a widely reprinted staple above an obscure card with the same function', () => {
    const staple = blendScore(
      { tag: 0.5, manaValue: 1, staple: 1, corpus: null, votes: null, role: null },
      TEST_SCORING.weights.swap.collection_less,
    );
    const obscure = blendScore(
      { tag: 1, manaValue: 1, staple: 0, corpus: null, votes: null, role: null },
      TEST_SCORING.weights.swap.collection_less,
    );
    expect(staple.total).toBeGreaterThan(obscure.total * 0.75);
  });

  it('gives votes no weight without votes and ramps them up with volume', () => {
    const base = { tag: 0.5, manaValue: 0.5, staple: 0.5, corpus: 0.5, votes: 1, role: null };
    expect(
      blendScore(base, TEST_SCORING.weights.swap.collection_less, { count: 0, halfWeightCount: TEST_SCORING.swap.voteHalfWeightCount })
        .effectiveWeights.votes,
    ).toBe(0);
    const few = blendScore(base, TEST_SCORING.weights.swap.collection_less, {
      count: 5,
      halfWeightCount: TEST_SCORING.swap.voteHalfWeightCount,
    }).effectiveWeights.votes;
    const many = blendScore(base, TEST_SCORING.weights.swap.collection_less, {
      count: 500,
      halfWeightCount: TEST_SCORING.swap.voteHalfWeightCount,
    }).effectiveWeights.votes;
    expect(few).toBeGreaterThan(0);
    expect(many).toBeGreaterThan(few);
  });

  it('stays within 0..1 even with out-of-range inputs', () => {
    const score = blendScore(
      { tag: 3, manaValue: -1, staple: null, corpus: null, votes: null, role: null },
      TEST_SCORING.weights.swap.collection_aware,
    );
    expect(score.total).toBeGreaterThanOrEqual(0);
    expect(score.total).toBeLessThanOrEqual(1);
  });
});

describe('manaValueProximity', () => {
  it('is 1 at equal mana value and decreases with distance', () => {
    expect(manaValueProximity(3, 3, TEST_SCORING.swap.manaValueFalloff)).toBe(1);
    expect(manaValueProximity(2, 3, TEST_SCORING.swap.manaValueFalloff)).toBeGreaterThan(
      manaValueProximity(1, 3, TEST_SCORING.swap.manaValueFalloff),
    );
    expect(manaValueProximity(4, 3, TEST_SCORING.swap.manaValueFalloff)).toBeCloseTo(
      manaValueProximity(2, 3, TEST_SCORING.swap.manaValueFalloff),
    );
  });
});

describe('scoreCuts', () => {
  let id = 1;
  const card = (overrides: Partial<CutCandidate> = {}): CutCandidate => ({
    cardId: id++ as CardId,
    manaValue: 2,
    isLand: false,
    isCommanderLegal: true,
    withinIdentity: true,
    gameChanger: false,
    roleIds: [],
    ...overrides,
  });
  const ramp: RoleTarget = { roleId: 'ramp', label: 'Ramp', target: 2 };
  const options = { includeGameChangers: true, gameChangerLimit: 3, roleTargets: [ramp], scoring: TEST_SCORING.cuts };

  it('puts rule problems first with a score of 1', () => {
    const offColor = card({ withinIdentity: false });
    const banned = card({ isCommanderLegal: false });
    const expensive = card({ manaValue: TEST_SCORING.cuts.highManaValue });
    const [first, second, third] = scoreCuts([expensive, offColor, banned], options);
    expect(first?.cutScore).toBe(1);
    expect(second?.cutScore).toBe(1);
    expect(third?.cardId).toBe(expensive.cardId);
    expect(third?.reasons).toEqual(['HIGH_MANA_VALUE']);
  });

  it("makes a card that breaks the companion's condition a mandatory cut (T126)", () => {
    const expensive = card({ manaValue: TEST_SCORING.cuts.highManaValue });
    const breaking = card({ breaksCompanion: true });
    const [first, second] = scoreCuts([expensive, breaking], options);
    expect(first).toEqual({ cardId: breaking.cardId, cutScore: 1, reasons: ['COMPANION_CONDITION'], severity: 'mandatory' });
    expect(second?.cardId).toBe(expensive.cardId);
  });

  it('flags a role only once it is clearly overloaded, and ranks expensive redundant cards higher', () => {
    const cheap = card({ roleIds: ['ramp'], manaValue: 1 });
    const pricey = card({ roleIds: ['ramp'], manaValue: 4 });
    expect(scoreCuts([cheap, pricey], options)).toEqual([]);

    const extra = card({ roleIds: ['ramp'], manaValue: 2 });
    const result = scoreCuts([cheap, pricey, extra], options);
    expect(result.map((r) => r.reasons)).toEqual([['ROLE_REDUNDANT'], ['ROLE_REDUNDANT'], ['ROLE_REDUNDANT']]);
    expect(result[0]?.cardId).toBe(pricey.cardId);
  });

  it('excludes Game Changers when toggled off and flags them over the bracket limit', () => {
    const gc = card({ gameChanger: true });
    expect(scoreCuts([gc], { ...options, includeGameChangers: false })[0]?.reasons).toEqual(['GAME_CHANGER_EXCLUDED']);
    const gcs = [card({ gameChanger: true }), card({ gameChanger: true })];
    expect(scoreCuts(gcs, { ...options, gameChangerLimit: 1 }).every((r) => r.reasons.includes('OVER_BRACKET_GC_LIMIT'))).toBe(true);
  });

  it('flags the Game Changers of a category over its own limit, and no others', () => {
    const fastMana = [card({ gameChanger: true, gameChangerCategory: 'permanent_fast_mana' })];
    const tutor = card({ gameChanger: true, gameChangerCategory: 'tutors' });
    const result = scoreCuts([...fastMana, tutor], {
      ...options,
      gameChangerLimit: 3,
      categoryLimit: (category) => (category === 'permanent_fast_mana' ? 0 : Number.POSITIVE_INFINITY),
    });
    const reasonsOf = (id: number) => result.find((r) => r.cardId === id)?.reasons ?? [];
    expect(reasonsOf(fastMana[0]!.cardId)).toContain('OVER_BRACKET_GC_LIMIT');
    expect(reasonsOf(tutor.cardId)).not.toContain('OVER_BRACKET_GC_LIMIT');
  });

  it('never flags lands as redundant or expensive, and leaves reasonless cards out', () => {
    const lands = [
      card({ isLand: true, roleIds: ['ramp'] }),
      card({ isLand: true, roleIds: ['ramp'] }),
      card({ isLand: true, roleIds: ['ramp'] }),
    ];
    expect(scoreCuts([...lands, card()], options)).toEqual([]);
  });

  it('flags cards rarely played with the commander, least played first', () => {
    const rare = card({ corpusScore: 0.1 });
    const uncommon = card({ corpusScore: 0.3 });
    const staple = card({ corpusScore: 0.8 });
    const result = scoreCuts([staple, uncommon, rare], options);
    expect(result.map((r) => r.cardId)).toEqual([rare.cardId, uncommon.cardId]);
    expect(result.every((r) => r.reasons.includes('LOW_SYNERGY') && r.cutScore < 1)).toBe(true);
  });

  it('keeps rule problems on top and leaves expensive cards the commander decks run alone', () => {
    const offColor = card({ withinIdentity: false, corpusScore: 0.9 });
    const rare = card({ corpusScore: 0.05 });
    const bigStaple = card({ manaValue: 7, corpusScore: 0.7 });
    const bigRarity = card({ manaValue: 7, corpusScore: 0.4 });
    const result = scoreCuts([bigStaple, rare, offColor, bigRarity], options);
    expect(result[0]).toMatchObject({ cardId: offColor.cardId, cutScore: 1 });
    expect(result.map((r) => r.cardId)).not.toContain(bigStaple.cardId);
    expect(result.find((r) => r.cardId === bigRarity.cardId)?.reasons).toEqual(['HIGH_MANA_VALUE']);
    expect(result[1]?.cardId).toBe(rare.cardId);
  });

  it("doesn't call a role overloaded for cards the commander's decks clearly run", () => {
    const staples = [card({ roleIds: ['ramp'], corpusScore: 0.8 }), card({ roleIds: ['ramp'], corpusScore: 0.7 })];
    const filler = card({ roleIds: ['ramp'], corpusScore: 0.4 });
    const result = scoreCuts([...staples, filler], options);
    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({ cardId: filler.cardId, reasons: ['ROLE_REDUNDANT'] });
  });

  it('makes rule problems and severe misfits mandatory, and deals them before higher-scoring suggestions', () => {
    const offColor = card({ withinIdentity: false });
    const misfit = card({ corpusScore: 0.15 });
    const lowSynergy = card({ corpusScore: 0.3 });
    const bigRedundant = [0, 1, 2].map(() => card({ roleIds: ['ramp'], manaValue: 7, corpusScore: 0.3 }));
    const result = scoreCuts([...bigRedundant, lowSynergy, misfit, offColor], { ...options, severeSynergyScore: 0.2 });
    expect(result.slice(0, 2).map((r) => [r.cardId, r.severity])).toEqual([
      [offColor.cardId, 'mandatory'],
      [misfit.cardId, 'mandatory'],
    ]);
    expect(result.slice(2).every((r) => r.severity === 'suggested')).toBe(true);
    // A redundant, expensive card outscores the misfit and still comes after it.
    expect(result[2]!.cutScore).toBeGreaterThan(result[1]!.cutScore);
  });

  it('calls nothing a misfit without a threshold or without play rates', () => {
    expect(scoreCuts([card({ corpusScore: 0.05 })], options)[0]?.severity).toBe('suggested');
    expect(scoreCuts([card({ manaValue: 7 })], { ...options, severeSynergyScore: 0.2 })[0]?.severity).toBe('suggested');
  });
});
