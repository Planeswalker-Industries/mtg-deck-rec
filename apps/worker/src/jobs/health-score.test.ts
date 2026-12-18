import { seededRandom } from '@mtg/core/scoring';
import { describe, expect, it } from 'vitest';
import { HEALTH_CHECKS, type CheckKey, type CheckValues, type CommanderPairs, type HealthPair, type TestsPassed } from './deck-health';
import { finalCheckTable, judgeHalf, scoreTable } from './eval-health';
import { DAMAGE_KINDS, type DamageKind } from './eval-precons';
import {
  commanderShares,
  FIT_PAIRS_PER_KIND,
  fitGroups,
  fitHealthScore,
  foldedShares,
  foldsOf,
  HEALTH_SCORE_VERSION,
  PAIR_KINDS,
  parseHealthScore,
  SCORE_FOLDS,
  scoreReader,
  UPGRADE_PAIR_COUNT,
  scoreResult,
  type CommanderShares,
  type HealthScoreRow,
} from './health-score';

const SEED = 7;
const RESAMPLES = 500;
const STRIDE = HEALTH_CHECKS.length;
const THEME_AT = HEALTH_CHECKS.findIndex((check) => check.key === 'theme');

const values = (over: Partial<CheckValues> = {}): CheckValues => ({
  ...(Object.fromEntries(HEALTH_CHECKS.map((c) => [c.key, 0])) as CheckValues),
  ...over,
});
const noDamage = () => Object.fromEntries(DAMAGE_KINDS.map((kind) => [kind, [] as HealthPair[]])) as Record<DamageKind, HealthPair[]>;
const commander = (key: string, over: Partial<CommanderPairs> = {}): CommanderPairs => ({ key, upgrades: [], damage: noDamage(), ...over });

/**
 * `n` pairs whose favoured deck is ahead by `gaps` on those checks, give or take noise as wide as the gap: most pairs
 * agree with the gap's sign and some don't, as real decks do.
 */
function noisyPairs(n: number, gaps: Partial<CheckValues>, seed: number): HealthPair[] {
  const random = seededRandom(seed);
  return Array.from({ length: n }, () => {
    const favoured: Partial<CheckValues> = {};
    const other: Partial<CheckValues> = {};
    for (const [key, gap] of Object.entries(gaps) as [CheckKey, number][]) {
      other[key] = random();
      favoured[key] = (other[key] ?? 0) + gap + (random() - 0.5) * Math.abs(gap) * 2;
    }
    return { favoured: values(favoured), other: values(other) };
  });
}

/** Better decks share a theme (as the check says) and leave more mana unspent (against what the check says). */
const GAPS = { theme: 1, unspentMana: 1 } as const;
const commanders = (n: number, pairs = 30) =>
  Array.from({ length: n }, (_, i) =>
    commander(`c${i}`, {
      upgrades: noisyPairs(pairs, GAPS, SEED + i),
      damage: { ...noDamage(), random: noisyPairs(pairs, GAPS, SEED + 100 + i) },
    }),
  );

describe("the fit's groups (T132)", () => {
  it('makes a group of two per pair, the favoured deck the positive, a column per check', () => {
    const groups = fitGroups(
      [commander('a', { upgrades: [{ favoured: values({ theme: 3, playBy2: 1 }), other: values({ theme: 2 }) }] })],
      SEED,
    );
    // An upgrade pair counts once for each kind of damage, so the two tests weigh the same.
    expect(groups).toHaveLength(UPGRADE_PAIR_COUNT);
    expect(new Set(groups).size).toBe(1);
    expect(
      fitGroups([commander('a', { damage: { ...noDamage(), random: [{ favoured: values(), other: values() }] } })], SEED),
    ).toHaveLength(1);
    expect(groups[0]?.rows).toBe(2);
    expect(groups[0]?.positives).toEqual([0]);
    expect(groups[0]?.features).toHaveLength(2 * STRIDE);
    expect(groups[0]?.features[THEME_AT]).toBe(3);
    expect(groups[0]?.features[STRIDE + THEME_AT]).toBe(2);
  });

  it('draws at most 20 pairs per commander and kind, by seed', () => {
    // Each pair carries its place as its theme, so a group says which pair it is.
    const many = Array.from({ length: 100 }, (_, i) => ({ favoured: values({ theme: i }), other: values() }));
    const big = commander('big', { upgrades: many, damage: { ...noDamage(), fewLands: many, random: many.slice(0, 5) } });
    const small = commander('small', { upgrades: many.slice(0, 3) });
    const drawnOf = (seed: number) => fitGroups([big, small], seed).map((group) => group.features[THEME_AT]);
    const drawn = drawnOf(SEED);
    // big: 20 upgrades (each counted for every kind of damage), all 5 random, 20 few lands; small: all 3 upgrades.
    expect(drawn).toHaveLength(FIT_PAIRS_PER_KIND * UPGRADE_PAIR_COUNT + 5 + FIT_PAIRS_PER_KIND + 3 * UPGRADE_PAIR_COUNT);
    const upgrades = drawn.slice(0, FIT_PAIRS_PER_KIND * UPGRADE_PAIR_COUNT);
    expect(new Set(upgrades).size).toBe(FIT_PAIRS_PER_KIND);
    expect(drawnOf(SEED)).toEqual(drawn);
    expect(drawnOf(SEED + 1)).not.toEqual(drawn);
    // Not the first 20: a draw.
    expect(Math.max(...(upgrades as number[]))).toBeGreaterThanOrEqual(FIT_PAIRS_PER_KIND);
  });
});

describe('the direction rule (T132)', () => {
  const fit = fitHealthScore(fitGroups(commanders(6), SEED));
  const scoreOf = scoreReader(fit);

  it('leaves out a check whose fitted weight runs against its stated direction, and fits again', () => {
    expect(fit.leftOut).toEqual(['unspentMana']);
    expect(fit.checks).not.toContain('unspentMana');
    expect(fit.weights[fit.checks.indexOf('theme')]).toBeGreaterThan(0);
  });

  it('never lowers the score for a better reading on any check', () => {
    const base = values({ theme: 0.4, unspentMana: 0.6 });
    for (const check of HEALTH_CHECKS) {
      const better = { ...base, [check.key]: base[check.key] + (check.better === 'higher' ? 1 : -1) };
      expect(scoreOf(better)).toBeGreaterThanOrEqual(scoreOf(base));
    }
    expect(scoreOf(values({ theme: 2 }))).toBeGreaterThan(scoreOf(values({ theme: 1 })));
    // The check that was left out no longer moves the score either way.
    expect(scoreOf(values({ unspentMana: 5 }))).toBe(scoreOf(values()));
  });

  it('reads nothing when the only check that moves runs against its direction', () => {
    const against = [commander('a', { upgrades: noisyPairs(30, { unspentMana: 1 }, SEED) })];
    // Every other check is constant here, so its weight is 0 and it stays.
    const flat = fitHealthScore(fitGroups(against, SEED));
    expect(flat.leftOut).toEqual(['unspentMana']);
    expect(flat.weights.every((weight) => weight === 0)).toBe(true);
  });
});

describe('the folds (T132)', () => {
  const all = commanders(11, 8);

  it('deals every commander to one fold, the sizes a commander apart at most, the same for the same seed', () => {
    const keys = all.map((c) => c.key);
    const folds = foldsOf(keys, SEED);
    expect([...folds.keys()].sort()).toEqual([...keys].sort());
    const sizes = Array.from({ length: SCORE_FOLDS }, (_, fold) => [...folds.values()].filter((f) => f === fold).length);
    expect(Math.max(...sizes) - Math.min(...sizes)).toBeLessThanOrEqual(1);
    expect(foldsOf([...keys].reverse(), SEED)).toEqual(folds);
    expect([...foldsOf(keys, SEED + 1).entries()]).not.toEqual([...folds.entries()]);
  });

  it('judges each commander by a score fitted on the other folds alone', () => {
    const folds = foldsOf(
      all.map((c) => c.key),
      SEED,
    );
    const folded = foldedShares(all, SEED);
    expect(folded.fits).toHaveLength(SCORE_FOLDS);
    expect(folded.shares.map((s) => s.key)).toEqual(all.map((c) => c.key));
    for (const held of all) {
      const others = all.filter((c) => folds.get(c.key) !== folds.get(held.key));
      expect(others).not.toContain(held);
      const expected = commanderShares(held, scoreReader(fitHealthScore(fitGroups(others, SEED))));
      expect(folded.shares.find((s) => s.key === held.key)).toEqual(expected);
    }
  });
});

const shares = (key: string, over: Partial<CommanderShares['shares']>): CommanderShares => ({
  key,
  shares: { ...(Object.fromEntries(PAIR_KINDS.map((kind) => [kind, null])) as CommanderShares['shares']), ...over },
});

describe('the score against its bar (T132)', () => {
  it('counts a pair it picks as 1, a tie as a half, per kind, and no pair as nothing', () => {
    const scoreOf = scoreReader({ checks: ['theme'], weights: [1], mean: [0], scale: [1] });
    const pair = (favoured: number, other: number) => ({ favoured: values({ theme: favoured }), other: values({ theme: other }) });
    const read = commanderShares(
      commander('a', { upgrades: [pair(2, 1), pair(1, 1), pair(1, 2), pair(3, 1)], damage: { ...noDamage(), noRamp: [pair(2, 1)] } }),
      scoreOf,
    );
    expect(read.shares.upgrades).toBe(2.5 / 4);
    expect(read.shares.noRamp).toBe(1);
    expect(read.shares.random).toBeNull();
  });

  it('counts each commander once and the kinds of damage equally', () => {
    const result = scoreResult(
      [shares('a', { upgrades: 0.7, random: 0.8, fewLands: 1 }), shares('b', { upgrades: 0.5, random: 1 }), shares('c', { fewLands: 0.9 })],
      RESAMPLES,
      SEED,
    );
    expect(result.upgrades.mean).toBeCloseTo(0.6);
    expect(result.upgrades.commanders).toBe(2);
    expect(result.damage.random.mean).toBeCloseTo(0.9);
    expect(result.damage.noRamp.commanders).toBe(0);
    // a: (0.8 + 1) / 2, b: 1, c: 0.9.
    expect(result.anyDamage.mean).toBeCloseTo((0.9 + 1 + 0.9) / 3);
    expect(result.anyDamage.commanders).toBe(3);
    expect(result.passesUpgrades).toBe(true);
    expect(result.passesDamage).toBe(true);
  });

  it('misses below 60% of upgrades or 90% of damaged copies', () => {
    const low = scoreResult([shares('a', { upgrades: 0.59, random: 0.89 })], RESAMPLES, SEED);
    expect(low.passesUpgrades).toBe(false);
    expect(low.passesDamage).toBe(false);
    const none = scoreResult([], RESAMPLES, SEED);
    expect(none.passesUpgrades).toBe(false);
    expect(none.passesDamage).toBe(false);
  });
});

const tests = (over: Partial<Record<CheckKey, Partial<TestsPassed>>> = {}): TestsPassed[] =>
  HEALTH_CHECKS.map((check) => ({ key: check.key, favoursUpgrades: false, catches: [], ...over[check.key] }));
const row = (over: Partial<HealthScoreRow> = {}): HealthScoreRow => ({
  version: HEALTH_SCORE_VERSION,
  checks: ['theme', 'commanderTurn'],
  weights: [1, -0.5],
  mean: [1, 5],
  scale: [2, 1],
  leftOut: ['unspentMana'],
  fittedOn: 'a test',
  takenAt: '2026-12-15T00:00:00.000Z',
  seed: SEED,
  perCommander: null,
  developmentTests: tests(),
  ...over,
});

describe("the score's row (T132)", () => {
  it('reads a row back and scores a deck with it', () => {
    const read = parseHealthScore(JSON.parse(JSON.stringify(row())));
    expect(read).toEqual(row());
    // (3 − 1) / 2 × 1 + (4 − 5) / 1 × −0.5
    expect(scoreReader(read)(values({ theme: 3, commanderTurn: 4 }))).toBeCloseTo(1.5);
  });

  it('refuses another version, a check it does not know and a row of the wrong shape', () => {
    expect(() => parseHealthScore({ ...row(), version: HEALTH_SCORE_VERSION + 1 })).toThrow(/version/);
    expect(() => parseHealthScore(null)).toThrow(/version/);
    expect(() => parseHealthScore({ ...row(), checks: ['theme', 'playRate'] })).toThrow(/playRate/);
    expect(() => parseHealthScore({ ...row(), weights: [1] })).toThrow(/one finite weight/);
    expect(() => parseHealthScore({ ...row(), scale: [2, Number.NaN] })).toThrow(/one finite weight/);
    expect(() => parseHealthScore({ ...row(), developmentTests: undefined })).toThrow(/development tests/);
    expect(() => parseHealthScore(row({ developmentTests: tests().filter((t) => t.key !== 'theme') }))).toThrow(/tests for theme/);
  });
});

describe('judging a half with a fixed row (T132)', () => {
  // Theme and early plays tell every pair apart; commanders are cast a turn later in the favoured deck, against that
  // check's direction.
  const pair = (): HealthPair => ({
    favoured: values({ theme: 4, playBy2: 1, commanderTurn: 5 }),
    other: values({ theme: 1, commanderTurn: 4 }),
  });
  const half = Array.from({ length: 12 }, (_, i) =>
    commander(`c${i}`, { upgrades: [pair(), pair()], damage: { ...noDamage(), random: [pair()], fewLands: [pair()] } }),
  );
  const fixed = row({
    developmentTests: tests({
      theme: { favoursUpgrades: true, catches: ['random'] },
      commanderTurn: { catches: ['fewLands'] },
      // A play by turn 2 passed nothing before: passing both tests here doesn't make it hold.
    }),
  });
  const judged = judgeHalf(half, fixed, RESAMPLES, SEED);
  const of = (key: CheckKey) => judged.checks.find((check) => check.result.key === key);

  it('reads the score against its bar without fitting anything', () => {
    // The favoured deck: (4 − 1) / 2 for its theme. The other: (4 − 5) × −0.5 for its earlier commander. 1.5 against 0.5.
    expect(judged.score.upgrades.mean).toBe(1);
    expect(judged.score.anyDamage.mean).toBe(1);
    expect(judged.score.passesUpgrades && judged.score.passesDamage).toBe(true);
    expect(scoreTable(judged.score).join('\n')).toContain('| Upgraded over stock | 100% (100%–100%) | 60% | passes |');
  });

  it('holds a check that passes again a test it passed before, and fails the others', () => {
    expect(of('theme')?.holds).toBe(true);
    expect(of('commanderTurn')?.holds).toBe(false);
    expect(of('commanderTurn')?.result.catches).toEqual([]);
    expect(of('playBy2')?.result.favoursUpgrades).toBe(true);
    expect(of('playBy2')?.holds).toBe(false);
    const table = finalCheckTable(judged.checks).join('\n');
    expect(table).toContain('| catches random; favours upgrades | holds: catches random, few lands; favours upgrades |');
    expect(table).toContain('| catches few lands | fails: neither test |');
  });

  it('refuses a row without the development tests of a kept check', () => {
    const short = row({ developmentTests: tests().filter((t) => t.key !== 'theme') });
    expect(() => judgeHalf(half, short, RESAMPLES, SEED)).toThrow(/theme/);
  });
});
