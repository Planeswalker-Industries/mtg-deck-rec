import { describe, expect, it } from 'vitest';
import { chooseReviewPairs, reviewPageHtml, type ReviewBuild } from './eval-review';

const REVIEW = { id: 'review1', left: 'v2', right: 'v2+gate' };
const SEED = 7;

const build = (collection: string, key: string, left: number[], right: number[]): ReviewBuild => ({
  collection,
  key,
  commanderIds: [1],
  arms: { v2: { nonbasic: left, basics: 30, open: 0 }, 'v2+gate': { nonbasic: right, basics: 30, open: 0 } },
});

describe('chooseReviewPairs', () => {
  const builds = [
    build('hosted-1', 'a', [10, 11], [10, 12]),
    build('hosted-1', 'b', [10, 11], [10, 13]),
    build('hosted-2', 'c', [10, 11], [10, 11]),
    build('hosted-3', 'd', [20, 21], [20, 22]),
    build('manabox', 'e', [30, 31], [31, 32]),
  ];

  it('skips builds where both arms built the same cards', () => {
    const pairs = chooseReviewPairs(builds, REVIEW, 10, SEED);
    expect(pairs.map((p) => p.build.key).sort()).toEqual(['a', 'b', 'd', 'e']);
  });

  it('takes one build per collection before a second from any', () => {
    const pairs = chooseReviewPairs(builds, REVIEW, 3, SEED);
    expect(new Set(pairs.map((p) => p.build.collection)).size).toBe(3);
  });

  it('draws the same pairs and sides for the same seed, and puts each arm on one side', () => {
    const first = chooseReviewPairs(builds, REVIEW, 10, SEED);
    expect(chooseReviewPairs(builds, REVIEW, 10, SEED)).toEqual(first);
    for (const p of first) expect([p.a, p.b].sort()).toEqual(['v2', 'v2+gate']);
  });
});

describe('reviewPageHtml', () => {
  it('names no collection and no arm, and shows each side only its own cards', () => {
    const pairs = chooseReviewPairs([build('hosted-9', 'k', [10, 11], [10, 12])], REVIEW, 1, SEED);
    const html = reviewPageHtml([{ review: REVIEW, pairs }], (id) => ({
      name: `Card${id}`,
      typeLine: 'Creature — Elf',
      manaValue: 1,
      image: null,
    }));
    expect(html).not.toContain('hosted-9');
    expect(html).not.toContain('v2+gate');
    expect(html).toContain('In both builds (1 cards)');
    const sides = html.slice(html.indexOf('class="sides"'), html.indexOf('<details>'));
    expect(sides).toContain('Card11');
    expect(sides).toContain('Card12');
    expect(sides).not.toContain('Card10');
  });
});
