import { describe, expect, it } from 'vitest';
import type { EvalDeck } from './eval-holdout';
import { gradePageHtml, onlyInBuild, pageCommanders, type PageCard } from './eval-grade-page';

const key = (name: string) => ({ key: name, decks: [{ commanderIds: [name.length] } as unknown as EvalDeck] });
const nameOf = (k: { key: string }) => k.key;

describe('pageCommanders', () => {
  const ranked = ['A', 'B', 'C', 'D', 'E', 'F', 'Gwen Stacy', 'H', 'I'].map(key);

  it('takes the five most-decked, the example, then the first new set of each stratum', () => {
    const strata = new Map([
      ['thin', [key('H')]],
      ['partners', [key('Gwen Stacy'), key('I')]],
      ['mono', []],
      ['five', [key('F')]],
    ] as const);
    const out = pageCommanders(ranked, strata, nameOf);
    expect(out.map((k) => k.key)).toEqual(['A', 'B', 'C', 'D', 'E', 'Gwen Stacy', 'H', 'I', 'F']);
    expect(out[5]!.why).toBe('the verdict’s example');
    expect(out[7]!.why).toBe('two commanders');
    expect(out[6]!.why).toBe('thin data');
  });

  it('does not add the example twice when it is among the most decked', () => {
    const out = pageCommanders(ranked, new Map(), nameOf, 'C');
    expect(out.map((k) => k.key)).toEqual(['A', 'B', 'C', 'D', 'E']);
  });

  it('refuses a missing example', () => {
    expect(() => pageCommanders(ranked, new Map(), nameOf, 'Nobody')).toThrow(/Nobody/);
  });
});

describe('onlyInBuild', () => {
  it('lists the cards only one build holds, its own highest score first, capped', () => {
    const grade = {
      nonland: new Set([1, 2, 3, 4]),
      scores: new Map([
        [1, 0.2],
        [2, 0.9],
        [3, 0.5],
        [4, 0.9],
      ]),
    };
    const today = {
      nonland: new Set([1, 5]),
      scores: new Map([
        [1, 0.3],
        [5, 0.1],
      ]),
    };
    expect(onlyInBuild(grade, today)).toEqual([2, 4, 3]);
    expect(onlyInBuild(grade, today, 2)).toEqual([2, 4]);
    expect(onlyInBuild(today, grade)).toEqual([5]);
  });
});

describe('gradePageHtml', () => {
  const card: PageCard = { name: 'A & B', image: 'https://img/a.jpg', manaValue: 2, price: 1.5, jobs: ['ramp', 'draw'] };
  const html = gradePageHtml(
    [
      {
        commanders: ['Gwen'],
        title: 'Gwen',
        why: 'the verdict’s example',
        bracket: 4,
        shared: 60,
        total: 63,
        grade: [card],
        today: [{ ...card, name: 'C', image: undefined, price: null, jobs: [] }],
        gradeOnly: 3,
        todayOnly: 1,
      },
    ],
    () => undefined,
    'Intro <text>',
  );

  it('shows each card with its mana value, price and jobs, escaped', () => {
    expect(html).toContain('alt="A &amp; B"');
    expect(html).toContain('MV 2 · $1.50');
    expect(html).toContain('ramp, draw');
    expect(html).toContain('Intro &lt;text&gt;');
  });

  it('says when a card has no price, no job or no image, and how many a side holds', () => {
    expect(html).toContain('no price');
    expect(html).toContain('no job');
    expect(html).toContain('<div class="missing">C</div>');
    expect(html).toContain('(1 of 3 cards)');
    expect(html).toContain('share 60 of 63');
  });
});
