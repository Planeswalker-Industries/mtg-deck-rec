import { describe, expect, it } from 'vitest';
import type { BracketRules } from '../formats/commander/bracket';
import { statTargetsFor } from './stat-targets';
import type { GroupProfile, RankCorpus } from './rank';

const rules: BracketRules = {
  massLandDenialTagIds: ['t1'],
  extraTurnTagIds: ['t2'],
  massLandDenialFromBracket: 4,
  maxExtraTurnCards: { '1': 0, '2': 2, '3': 2 },
  extraTurnLoopResults: ['Infinite turns'],
  extraTurnLoopFromBracket: 4,
  gameChangerLimits: { '1': 0, '2': 0, '3': 3 },
  categoryLimits: {},
  twoCardComboFromBracket: 1,
};

type StatCorpus = RankCorpus & { ownDeckCount: number; borrowedDeckCount: number };

const corpus = (decks: number, over: Partial<StatCorpus> = {}): StatCorpus => ({
  // Only the thresholds matter here: share 0 under 20 decks, rising to 1 at 100.
  settings: { minDecks: 20, fullDecks: 100 } as RankCorpus['settings'],
  confidence: 'full',
  ownDeckCount: decks,
  borrowedDeckCount: 0,
  effectiveDeckCount: decks,
  roleProfile: { ramp: 12 },
  curveProfile: { '1': 9, '2': 19, '3': 15 },
  prior: { roles: { ramp: 99 }, curve: {}, evidence: 5000 } as RankCorpus['prior'],
  landCount: 33,
  basicLandCount: 20,
  ...over,
});

const input = (c: StatCorpus | null) => ({
  corpus: c,
  genericRoles: [{ roleId: 'ramp', label: 'Ramp', target: 10 }],
  typicalCurve: { '0': 0.1, '1': 8, '2': 12, '3': 11, '4': 8, '5': 6, '6': 3, '7': 2 },
  typicalTypes: { creature: 24, instant: 10, sorcery: 8, artifact: 12, enchantment: 6, planeswalker: 0.4 },
  commanderTypes: { creature: 32, instant: 6 } as Record<string, number>,
  build: {
    landCounts: [32, 35, 36, 37, 38, 38],
    basicLandCounts: [30, 32, 20, 12, 8, 5],
    colourSourceCaps: [null, null, null, 20, 18, 18],
  },
  colourCount: 2,
  bracketRules: rules,
  bracketCards: {},
  commanderLabel: 'Liesa',
});

describe('statTargetsFor', () => {
  it('uses the commander alone at full share', () => {
    const t = statTargetsFor(input(corpus(102)));
    expect(t.source).toBe('commander');
    expect(t.label).toBe('Liesa decks (102)');
    expect(t.lands).toBe(33);
    expect(t.roles[0]!.target).toBe(12);
    expect(t.curve).toEqual([0, 9, 19, 15, 0, 0, 0, 0]); // a commander's missing bucket is 0
  });
  it('uses typical decks without a corpus', () => {
    const t = statTargetsFor(input(null));
    expect(t.source).toBe('typical');
    expect(t.label).toBe('Typical decks');
    expect(t.lands).toBe(36);
    expect(t.basicLands).toBe(20);
    expect(t.roles[0]!.target).toBe(10);
    expect(t.curve[2]).toBe(12);
  });
  it('blends between the thresholds', () => {
    const t = statTargetsFor(input(corpus(60))); // share 0.5
    expect(t.source).toBe('blended');
    expect(t.label).toBe('Liesa decks (60), filled out with typical decks');
    expect(t.lands).toBe(34.5);
    expect(t.roles[0]!.target).toBe(11);
  });
  it('names own decks only, and says when partner decks were borrowed', () => {
    // 40 own decks and 80 borrowed at 0.25: 60 effective, share 0.5.
    const pooled = corpus(60, { ownDeckCount: 40, borrowedDeckCount: 80 });
    const t = statTargetsFor({ ...input(pooled), commanderLabel: 'Tymna & Thrasios' });
    expect(t.source).toBe('blended');
    expect(t.label).toBe('Tymna & Thrasios decks (40) with partner decks, filled out with typical decks');
    expect(t.lands).toBe(34.5); // the blend still reads the effective count
    const full = statTargetsFor({
      ...input(corpus(120, { ownDeckCount: 70, borrowedDeckCount: 200 })),
      commanderLabel: 'Tymna & Thrasios',
    });
    expect(full.label).toBe('Tymna & Thrasios decks (70) with partner decks');
  });
  it('blends card types like the curve, in their fixed order (T071)', () => {
    const own = statTargetsFor(input(corpus(102)));
    expect(own.types.map((t) => [t.cardType, t.target])).toEqual([
      ['creature', 32],
      ['instant', 6],
      ['sorcery', 0], // a commander's missing type is 0
      ['artifact', 0],
      ['enchantment', 0],
      ['planeswalker', 0],
    ]);
    expect(own.types[0]!.label).toBe('Creatures');
    expect(statTargetsFor(input(corpus(60))).types[0]!.target).toBe(28); // share 0.5
    expect(statTargetsFor({ ...input(corpus(102)), commanderTypes: {} }).types[0]!.target).toBe(24); // no profile yet
    expect(statTargetsFor(input(null)).types[5]!.target).toBe(0.4);
  });
  it('leaves card types out until typical decks have them', () => {
    expect(statTargetsFor({ ...input(corpus(102)), typicalTypes: {} }).types).toEqual([]);
  });
  it('never reads the EDHREC prior', () => {
    expect(statTargetsFor(input(corpus(102))).roles[0]!.target).not.toBe(99);
  });
  it('takes the colour source cap for the colour count, none below three colours', () => {
    expect(statTargetsFor({ ...input(null), colourCount: 2 }).colourSourceCap).toBeNull();
    expect(statTargetsFor({ ...input(null), colourCount: 4 }).colourSourceCap).toBe(18);
  });
  it('drops the tag ids from the bracket limits', () => {
    expect(statTargetsFor(input(null)).bracketLimits).toEqual({
      massLandDenialFromBracket: 4,
      maxExtraTurnCards: { '1': 0, '2': 2, '3': 2 },
      extraTurnLoopResults: ['Infinite turns'],
      extraTurnLoopFromBracket: 4,
      gameChangerLimits: { '1': 0, '2': 0, '3': 3 },
      categoryLimits: {},
      twoCardComboFromBracket: 1,
      gameChangerCategories: [],
    });
  });
});

describe('statTargetsFor bracket groups (T143)', () => {
  const group = (decks: number, over: Partial<GroupProfile> = {}): GroupProfile => ({
    deckCount: decks,
    effectiveDeckCount: decks,
    roleProfile: { ramp: 8 },
    curveProfile: { '1': 15, '2': 20 },
    typeProfile: { creature: 20 },
    landCount: 30,
    basicLandCount: 10,
    ...over,
  });
  it('sends no groups key without groups in the corpus', () => {
    const t = statTargetsFor(input(corpus(102)));
    expect('groups' in t).toBe(false);
    expect('groups' in statTargetsFor(input(null))).toBe(false);
  });
  it("reads a full group's own profile, blended toward typical by the commander's share only", () => {
    const t = statTargetsFor(input(corpus(102, { groups: { high: group(100) } })));
    const high = t.groups!.high!;
    expect(high.label).toBe('Liesa decks at brackets 4–5 (100)');
    expect(high.source).toBe('commander');
    expect(high.lands).toBe(30);
    expect(high.basicLands).toBe(10);
    expect(high.roles[0]!.target).toBe(8);
    expect(high.curve).toEqual([0, 15, 20, 0, 0, 0, 0, 0]);
    expect(high.types.map((x) => x.target)).toEqual([20, 0, 0, 0, 0, 0]);
    // The overall lines are today's.
    expect(t.lands).toBe(33);
    expect(t.label).toBe('Liesa decks (102)');
  });
  it('leaves out groups too small to move the targets', () => {
    const t = statTargetsFor(input(corpus(102, { groups: { low: group(10), high: group(100) } })));
    expect(Object.keys(t.groups!)).toEqual(['high']);
  });
  it('says when other decks filled a group out', () => {
    const part = statTargetsFor(input(corpus(102, { groups: { mid: group(60) } }))).groups!.mid!; // group share 0.5
    expect(part.label).toBe('Liesa decks at bracket 3 (60), filled out with other Liesa decks');
    expect(part.lands).toBe(31.5);
    const thin = statTargetsFor(input(corpus(60, { groups: { cedh: group(40) } }))).groups!.cedh!; // 0.25, then 0.5
    expect(thin.label).toBe('Liesa tournament decks (40), filled out with other Liesa decks and typical decks');
    expect(thin.source).toBe('blended');
    expect(thin.lands).toBe(34.1);
    const pooled = statTargetsFor(input(corpus(102, { groups: { high: group(40, { effectiveDeckCount: 100 }) } })));
    expect(pooled.groups!.high!.label).toBe('Liesa decks at brackets 4–5 (40) with partner decks');
  });
  it('sends no groups when the commander has too few decks to count', () => {
    expect(statTargetsFor(input(corpus(10, { groups: { high: group(10) } }))).groups).toBeUndefined();
  });
});
