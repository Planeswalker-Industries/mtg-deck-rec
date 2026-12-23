import { describe, expect, it } from 'vitest';
import type { BracketRules } from '../formats/commander/bracket';
import type { GroupProfile, RankCorpus } from '../scoring/rank';
import { statTargetsFor, type StatTargetsInput } from '../scoring/stat-targets';
import { describePopulation } from './population';

/** The labels are built by the code that writes them, so a reworded one fails here rather than on the page. */

const rules: BracketRules = {
  massLandDenialTagIds: [],
  extraTurnTagIds: [],
  massLandDenialFromBracket: 4,
  maxExtraTurnCards: {},
  extraTurnLoopResults: [],
  extraTurnLoopFromBracket: 4,
  gameChangerLimits: {},
  categoryLimits: {},
  twoCardComboFromBracket: 1,
};

type StatCorpus = NonNullable<StatTargetsInput['corpus']>;

/** Share 0 under 20 decks, rising to 1 at 100: only the thresholds and deck counts matter to a label. */
const corpus = (decks: number, over: Partial<StatCorpus> = {}): StatCorpus => ({
  settings: { minDecks: 20, fullDecks: 100 } as RankCorpus['settings'],
  confidence: 'full',
  ownDeckCount: decks,
  borrowedDeckCount: 0,
  effectiveDeckCount: decks,
  roleProfile: {},
  curveProfile: {},
  prior: { roles: {}, curve: {}, evidence: 0 } as RankCorpus['prior'],
  landCount: null,
  basicLandCount: null,
  ...over,
});

const group = (decks: number): GroupProfile => ({
  deckCount: decks,
  effectiveDeckCount: decks,
  roleProfile: {},
  curveProfile: {},
  typeProfile: {},
  landCount: null,
  basicLandCount: null,
});

const targets = (c: StatCorpus | null) =>
  statTargetsFor({
    corpus: c,
    genericRoles: [],
    typicalCurve: {},
    typicalTypes: {},
    commanderTypes: {},
    build: { landCounts: [36], basicLandCounts: [20], colourSourceCaps: [null] },
    colourCount: 0,
    bracketRules: rules,
    bracketCards: {},
    commanderLabel: 'Liesa',
  });

describe('describePopulation', () => {
  it('says typical decks are not about this commander', () => {
    expect(describePopulation(targets(null).label)).toEqual({
      short: 'Typical decks',
      note: 'Not specific to your commander',
      counted: null,
    });
  });

  it("leaves the commander's own decks without a note, borrowed partner decks included", () => {
    expect(describePopulation(targets(corpus(102)).label)).toMatchObject({ short: 'Liesa decks (102)', note: null });
    const pooled = targets(corpus(120, { ownDeckCount: 70, borrowedDeckCount: 200 })).label;
    expect(describePopulation(pooled)).toMatchObject({ short: 'Liesa decks (70) with partner decks', note: null });
  });

  it('says a sample filled out with typical decks is blended', () => {
    expect(describePopulation(targets(corpus(60)).label)).toMatchObject({ short: 'Liesa decks (60)', note: 'Blended sample' });
  });

  it('reads the bracket groups the same way', () => {
    const full = targets(corpus(102, { groups: { high: group(100) } })).groups!.high!.label;
    expect(describePopulation(full).note).toBeNull();
    const filled = targets(corpus(102, { groups: { mid: group(60) } })).groups!.mid!.label;
    expect(describePopulation(filled)).toMatchObject({ short: 'Liesa decks at bracket 3 (60)', note: 'Blended sample' });
    const both = targets(corpus(60, { groups: { cedh: group(40) } })).groups!.cedh!.label;
    expect(describePopulation(both)).toMatchObject({ short: 'Liesa tournament decks (40)', note: 'Blended sample' });
  });

  it('sets the deck count apart, and says the whole sample out in full', () => {
    expect(describePopulation(targets(corpus(102)).label).counted).toEqual({
      before: 'Liesa decks',
      decks: '102',
      after: '',
      full: '102 Liesa decks',
    });
    const pooled = targets(corpus(120, { ownDeckCount: 70, borrowedDeckCount: 200 })).label;
    expect(describePopulation(pooled).counted).toMatchObject({
      decks: '70',
      after: ' with partner decks',
      full: '70 Liesa decks with partner decks',
    });
    const blended = targets(corpus(60)).label;
    expect(describePopulation(blended).counted?.full).toBe('60 Liesa decks, filled out with typical decks');
    const group60 = targets(corpus(102, { groups: { mid: group(60) } })).groups!.mid!.label;
    expect(describePopulation(group60).counted?.full).toBe('60 Liesa decks at bracket 3, filled out with other Liesa decks');
  });
});
