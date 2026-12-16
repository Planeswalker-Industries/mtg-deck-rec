import { describe, expect, it } from 'vitest';
import { blendProfile, groupCorpus, groupDecksLabel } from './groups';
import type { GroupProfile, RankCorpus } from './rank';

const group = (decks: number, over: Partial<GroupProfile> = {}): GroupProfile => ({
  deckCount: decks,
  effectiveDeckCount: decks,
  roleProfile: { ramp: 8, draw: 4 },
  curveProfile: { '1': 15, '2': 20 },
  typeProfile: { creature: 20 },
  landCount: 30,
  basicLandCount: 10,
  ...over,
});

const corpus = (groups?: RankCorpus['groups']): RankCorpus => ({
  // Share 0 under 20 decks, rising to 1 at 100.
  settings: { minDecks: 20, fullDecks: 100 } as RankCorpus['settings'],
  confidence: 'full',
  effectiveDeckCount: 500,
  roleProfile: { ramp: 12 },
  curveProfile: { '1': 9, '2': 19, '3': 15 },
  prior: null,
  landCount: 34,
  basicLandCount: 20,
  ...(groups ? { groups } : {}),
});

describe('groupCorpus', () => {
  it('returns the corpus itself for a group with no decks or too few to count', () => {
    const c = corpus({ high: group(10) });
    expect(groupCorpus(c, 'mid')).toBe(c);
    expect(groupCorpus(c, 'high')).toBe(c);
    expect(groupCorpus(corpus(), 'high')).toEqual(corpus());
  });
  it("reads the group's own profile at full share, the commander's share untouched", () => {
    const g = groupCorpus(corpus({ high: group(100) }), 'high');
    expect(g.roleProfile).toEqual({ ramp: 8, draw: 4 });
    expect(g.curveProfile).toEqual({ '1': 15, '2': 20, '3': 0 }); // a group's missing bucket is 0
    expect(g.landCount).toBe(30);
    expect(g.basicLandCount).toBe(10);
    expect(g.effectiveDeckCount).toBe(500);
  });
  it("blends toward the overall profile by the group's share", () => {
    const g = groupCorpus(corpus({ low: group(60) }), 'low'); // share 0.5
    expect(g.roleProfile).toEqual({ ramp: 10, draw: 2 });
    expect(g.landCount).toBe(32);
  });
  it("weighs borrowed decks by the group's effective count", () => {
    const g = groupCorpus(corpus({ mid: group(20, { effectiveDeckCount: 60 }) }), 'mid');
    expect(g.landCount).toBe(32);
  });
  it('keeps the overall count where the group has none', () => {
    expect(groupCorpus(corpus({ high: group(100, { landCount: null }) }), 'high').landCount).toBe(34);
  });
});

describe('blendProfile', () => {
  it('reads the overall profile for an unknown group profile, and the group profile for an unknown overall one', () => {
    expect(blendProfile({}, { a: 1 }, 0.5)).toEqual({ a: 1 });
    expect(blendProfile({ a: 3 }, {}, 0.5)).toEqual({ a: 3 });
    expect(blendProfile({ a: 3 }, { a: 1 }, 0)).toEqual({ a: 1 });
  });
});

describe('groupDecksLabel', () => {
  it("names the commanders, the group's brackets and its decks", () => {
    expect(groupDecksLabel('Atraxa', 'low', 12)).toBe('Atraxa decks at brackets 1–2 (12)');
    expect(groupDecksLabel('Atraxa', 'mid', 300)).toBe('Atraxa decks at bracket 3 (300)');
    expect(groupDecksLabel('Atraxa', 'high', 812)).toBe('Atraxa decks at brackets 4–5 (812)');
    expect(groupDecksLabel('Tymna & Thrasios', 'cedh', 40)).toBe('Tymna & Thrasios tournament decks (40)');
  });
});
