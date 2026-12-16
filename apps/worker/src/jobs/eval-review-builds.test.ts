import { describe, expect, it } from 'vitest';
import { onlyIn, parsePanel, reviewHtml, reviewPairs } from './eval-review-builds';

const panel = (five: [string, string], extra = 'Sol Ring') => `## Gwen | 3 | collection
1 Gwen

1 ${extra}
1 Counterspell
3 Island

## Gwen | 5 | collection
1 Gwen

1 ${five[0]}

## Gwen | 5 | collection
1 Gwen

1 ${five[1]}
`;

describe('parsePanel', () => {
  it('reads commanders, counts and the legacy bracket 5 order', () => {
    const builds = parsePanel(panel(['On card', 'Off card']));
    expect(builds.map((b) => b.ask)).toEqual(['3', '5, switch on', '5, switch off']);
    expect(builds[0]!.commanders).toEqual(['Gwen']);
    expect([...builds[0]!.cards]).toEqual([
      ['Sol Ring', 1],
      ['Counterspell', 1],
      ['Island', 3],
    ]);
    expect([...builds[2]!.cards.keys()]).toEqual(['Off card']);
  });

  it('keeps an ask label the panel writes out', () => {
    expect(parsePanel('## Gwen | 5, switch off | collection\n1 Gwen\n\n1 X\n')[0]!.ask).toBe('5, switch off');
  });
});

describe('onlyIn', () => {
  it('counts extra copies of a card both builds hold', () => {
    const a = new Map([
      ['Island', 5],
      ['Sol Ring', 1],
    ]);
    const b = new Map([['Island', 3]]);
    expect(onlyIn(a, b)).toEqual([
      { name: 'Island', count: 2 },
      { name: 'Sol Ring', count: 1 },
    ]);
    expect(onlyIn(b, a)).toEqual([]);
  });
});

describe('reviewPairs', () => {
  const left = parsePanel(panel(['On', 'Live off']));
  const right = parsePanel(panel(['On', 'Pick off'], 'Arcane Signet'));
  const options = { commanders: ['Gw'], asks: ['3', '5, switch off'], mode: 'collection', seed: 7 };

  it('shows only what differs, on sides the seed shuffles the same way every run', () => {
    const pairs = reviewPairs(left, right, options);
    expect(pairs).toEqual(reviewPairs(left, right, options));
    const [three, five] = pairs;
    const live = (p: typeof three) => (p!.aIs === 'left' ? p!.a : p!.b);
    expect(live(three)).toEqual([{ name: 'Sol Ring', count: 1 }]);
    expect(live(five)).toEqual([{ name: 'Live off', count: 1 }]);
  });

  it('marks an identical pair and refuses a missing build', () => {
    const [same] = reviewPairs(left, left, options);
    expect(same!.a).toEqual([]);
    expect(reviewHtml([same!], () => undefined, 'T')).toContain('Both builds are the same deck');
    expect(() => reviewPairs(left, right, { ...options, asks: ['4'] })).toThrow(/expected one/);
  });

  it('writes the same page whichever input sits on side A', () => {
    const pairs = reviewPairs(left, right, options);
    const flipped = pairs.map((p) => ({ ...p, aIs: p.aIs === 'left' ? ('right' as const) : ('left' as const) }));
    expect(reviewHtml(flipped, () => undefined, 'T')).toBe(reviewHtml(pairs, () => undefined, 'T'));
  });
});
