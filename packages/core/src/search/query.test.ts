import { describe, expect, it } from 'vitest';
import {
  describeSearch,
  MAX_CODE_SEARCH_CHARS,
  MAX_SEARCH_DEPTH,
  MAX_SEARCH_TERMS,
  parseSearch,
  priceSearchStore,
  type SearchNode,
} from './query';
import { CODE_CASES, NAME_CASES } from './query-cases';

function query(text: string, options?: Parameters<typeof parseSearch>[1]) {
  const parsed = parseSearch(text, options);
  if (parsed.kind !== 'query') throw new Error(`"${text}" was read as a name`);
  return parsed;
}

const tree = (text: string): SearchNode | null => query(text).tree;

/** Terms in a tree. */
const terms = (node: SearchNode | null): number =>
  node === null ? 0 : 'op' in node ? (node.op === 'not' ? terms(node.of) : node.of.reduce((n, child) => n + terms(child), 0)) : 1;

describe('the shared searches', () => {
  it.each(CODE_CASES.map((c) => c.q))('reads all of %s', (q) => {
    const parsed = query(q);
    expect(parsed.ignored).toEqual([]);
    expect(parsed.tree).not.toBeNull();
    expect(parsed.sentence).not.toBe('');
  });

  it.each(NAME_CASES.map((c) => c.q))('keeps %s a name, as typed', (q) => {
    expect(parseSearch(q)).toEqual({ kind: 'name', name: q });
  });
});

describe('names', () => {
  it.each([
    '',
    'bolt',
    'sol ring or bust',
    'Who // What // When // Where // Why',
    'Ach! Hans, Run!',
    'Kongming, "Sleeping Dragon"',
    'Crystal Fragments // Summon: Alexander',
    'Sidequest: Play Blitzball // World Champion, Celestial Weapon',
    '-goblin',
    '(dragon)',
    '"t:dragon"',
    'x<y',
    'http://example.com',
  ])('%s is a name', (text) => {
    expect(parseSearch(text)).toEqual({ kind: 'name', name: text.trim() });
  });
});

describe('codes', () => {
  it.each([
    ['t:dragon', { f: 'type', v: 'dragon' }],
    ['TYPE:Dragon', { f: 'type', v: 'dragon' }],
    ['o:"Draw  a card"', { f: 'oracle', v: 'draw a card' }],
    ['o:“draw a card”', { f: 'oracle', v: 'draw a card' }],
    ['id:simic', { f: 'identity', cmp: '<=', v: 18 }],
    ['identity<=gu', { f: 'identity', cmp: '<=', v: 18 }],
    ['ci:ug', { f: 'identity', cmp: '<=', v: 18 }],
    ['id>=jund', { f: 'identity', cmp: '>=', v: 28 }],
    ['id:c', { f: 'identity', cmp: '=', v: 0 }],
    ['c:wu', { f: 'color', cmp: '>=', v: 3 }],
    ['c=colorless', { f: 'color', cmp: '=', v: 0 }],
    ['c:m', { f: 'color_count', cmp: '>=', v: 2 }],
    ['id>=3', { f: 'identity_count', cmp: '>=', v: 3 }],
    ['cmc:3', { f: 'mv', cmp: '=', v: 3 }],
    ['mv<=2', { f: 'mv', cmp: '<=', v: 2 }],
    ['usd<$5', { f: 'usd', cmp: '<', v: 5 }],
    ['pow>tou', { f: 'power', cmp: '>', other: 'toughness' }],
    ['loy>=4', { f: 'loyalty', cmp: '>=', v: 4 }],
    ['m:{g}{g}', { f: 'mana', cmp: '>=', v: ['{G}', '{G}'], generic: 0 }],
    ['m=2wu', { f: 'mana', cmp: '=', v: ['{W}', '{U}'], generic: 2 }],
    ['mana:{w/u}', { f: 'mana', cmp: '>=', v: ['{W/U}'], generic: 0 }],
    ['kw:flying', { f: 'keyword', v: 'flying' }],
    ['r:mythic', { f: 'rarity', cmp: '=', v: 5 }],
    ['r:special', { f: 'rarity', cmp: '=', v: 4 }],
    ['r>special', { f: 'rarity', cmp: '>', v: 4 }],
    ['r:b', { f: 'rarity', cmp: '=', v: 6 }],
    ['in:lea', { f: 'in_set', v: 'LEA' }],
    ['-in:mythic', { op: 'not', of: { f: 'in_rarity', v: 5 } }],
    ['fo:"Draw a card"', { f: 'fulltext', v: 'draw a card' }],
    ['fulloracle:flying', { f: 'fulltext', v: 'flying' }],
    ['!fireball', { f: 'name', v: 'fireball', exact: true }],
    ['!"Sol Ring"', { f: 'name', v: 'sol ring', exact: true }],
    ['pt>=8', { f: 'pt', cmp: '>=', v: 8 }],
    ['powtou:4', { f: 'pt', cmp: '=', v: 4 }],
    ['mv:even', { f: 'mv_parity', v: 'even' }],
    ['mv!=even', { f: 'mv_parity', v: 'odd' }],
    ['m<{2}{g}', { f: 'mana', cmp: '<', v: ['{G}'], generic: 2 }],
    ['m>{u}', { f: 'mana', cmp: '>', v: ['{U}'], generic: 0 }],
    ['m<=ww', { f: 'mana', cmp: '<=', v: ['{W}', '{W}'], generic: 0 }],
    ['is:french_vanilla', { f: 'is', v: 'frenchvanilla' }],
    ['is:shockland', { f: 'tags', v: ['55d05953-f418-47d4-8ea0-b2d26328449e'], nickname: 'shockland' }],
    ['not:fetchland', { op: 'not', of: { f: 'tags', v: ['7ee96234-63a9-47f8-940f-7e8c45ca1dd5'], nickname: 'fetchland' } }],
    ['r>=r', { f: 'rarity', cmp: '>=', v: 3 }],
    ['s:mh3', { f: 'set', v: 'MH3' }],
    ['is:gamechanger', { f: 'is', v: 'gamechanger' }],
    ['not:reserved', { op: 'not', of: { f: 'is', v: 'reserved' } }],
    ['produces:gu', { f: 'produces', v: ['G', 'U'] }],
    ['f:commander', { f: 'legal', v: 'legal' }],
    ['banned:edh', { f: 'legal', v: 'banned' }],
    ['function:"board wipe"', { f: 'otag', v: 'board-wipe' }],
    ['name:"Sol Ring"', { f: 'name', v: 'sol ring' }],
    ['-t:land', { op: 'not', of: { f: 'type', v: 'land' } }],
    ['--t:land', { f: 'type', v: 'land' }],
  ])('%s', (text, expected) => {
    expect(tree(text)).toEqual(expected);
  });

  it('reads bare words beside a code as names', () => {
    expect(tree('Goblin t:creature !"Krenko, Mob Boss"')).toEqual({
      op: 'and',
      of: [
        { f: 'name', v: 'goblin' },
        { f: 'type', v: 'creature' },
        { f: 'name', v: 'krenko, mob boss', exact: true },
      ],
    });
  });

  it('keeps a word ending in a colon as a name beside a code', () => {
    expect(tree('Summon: t:creature')).toEqual({
      op: 'and',
      of: [
        { f: 'name', v: 'summon:' },
        { f: 'type', v: 'creature' },
      ],
    });
  });

  it('binds "and" tighter than "or"', () => {
    expect(tree('t:elf o:draw or t:goblin')).toEqual({
      op: 'or',
      of: [
        {
          op: 'and',
          of: [
            { f: 'type', v: 'elf' },
            { f: 'oracle', v: 'draw' },
          ],
        },
        { f: 'type', v: 'goblin' },
      ],
    });
  });

  it('groups with brackets, and excludes a group', () => {
    expect(tree('t:elf -(o:draw or o:search)')).toEqual({
      op: 'and',
      of: [
        { f: 'type', v: 'elf' },
        {
          op: 'not',
          of: {
            op: 'or',
            of: [
              { f: 'oracle', v: 'draw' },
              { f: 'oracle', v: 'search' },
            ],
          },
        },
      ],
    });
  });

  it.each(['t:elf and', 'or t:elf or', '(t:elf', 't:elf))', ') t:elf', '-) t:elf', '() t:elf'])('copes with %s', (text) => {
    expect(tree(text)).toEqual({ f: 'type', v: 'elf' });
  });
});

describe('what is ignored', () => {
  it.each([
    ['art:squirrel', 'SpellChasm can’t search by what the art shows.'],
    ['o:/draw (a|two)/', 'Patterns between slashes aren’t supported.'],
    ['f:modern', 'SpellChasm is Commander only.'],
    ['order:name', 'Use the Sort menu.'],
    ['mv:big', 'That needs a number.'],
    ['mv<1000000000', 'That needs a number.'],
    ['is:shiny', 'SpellChasm can’t search is:shiny.'],
    ['t<elf', 'Use : with t.'],
    ['s:m', 'Use the set’s short code, like mh3.'],
    ['id:purple', 'Name colors by letter (wubrg), by name, or as a pair like gruul.'],
    ['m:{q}', 'Write a cost as symbols, like m:{g}{g} or m:2ww.'],
    ['mv>even', 'Use : with even.'],
    ['in:paper', 'Only paper cards are listed.'],
    ['in:the-set', 'Use in: with a set code or a rarity.'],
    ['m!={g}', 'Use :, =, <, <=, > or >= with a mana cost.'],
    ['t:', 'Add a value after “t:”.'],
  ])('%s, with why', (text, reason) => {
    const parsed = query(text);
    expect(parsed.ignored).toEqual([{ text, reason }]);
    // Nothing usable finds nothing, never everything.
    expect(parsed.tree).toBeNull();
    expect(parsed.sentence).toBe('');
  });

  it('keeps what it can use', () => {
    const parsed = query('t:elf foo:bar');
    expect(parsed.tree).toEqual({ f: 'type', v: 'elf' });
    expect(parsed.ignored).toEqual([{ text: 'foo:bar', reason: 'SpellChasm has no “foo” code.' }]);
  });

  it('leaves an ignored term out of its group', () => {
    expect(tree('o:draw or art:cat')).toEqual({ f: 'oracle', v: 'draw' });
  });

  it('says nothing about the code still being typed', () => {
    expect(query('t:elf o:', { typing: true }).ignored).toEqual([]);
    expect(query('t:elf o:"', { typing: true }).ignored).toEqual([]);
    expect(query('o: t:elf', { typing: true }).ignored).toHaveLength(1);
  });

  it('says nothing about half a value still being typed', () => {
    for (const half of [
      'is:comm',
      'not:fetch',
      'r:myt',
      'id:azor',
      'c:multi',
      's:l',
      'mv:ev',
      'usd<$',
      'pow>tou',
      'f:comm',
      'm:{w/',
      'art:',
    ]) {
      expect(query(`t:elf ${half}`, { typing: true }).ignored, half).toEqual([]);
    }
  });

  it('complains about a value that can’t become one, or one a space has finished', () => {
    for (const wrong of ['is:foo', 'r:gold', 'mv<=two', 'art:cat', 'is:comm ', 'is:comm t:elf']) {
      expect(query(`t:elf ${wrong}`, { typing: true }).ignored, wrong).toHaveLength(1);
    }
    expect(query('t:elf is:comm').ignored).toHaveLength(1);
  });

  it('reads an unclosed quote to the end', () => {
    expect(tree('o:"draw a')).toEqual({ f: 'oracle', v: 'draw a' });
  });
});

describe('excluding', () => {
  it('says an excluded set or rarity rules out printings, and in: the card', () => {
    expect(query('!"Sol Ring" -s:lea', { allCards: true }).sentence).toBe('Name is “sol ring” and has a printing outside LEA.');
    expect(query('-r:common', { allCards: true }).sentence).toBe('Has a printing that isn’t common.');
    expect(query('-in:lea is:dual', { allCards: true }).sentence).toBe('Was never printed in LEA and is an original dual land.');
  });
});

describe('bounds', () => {
  it(`reads ${MAX_SEARCH_TERMS} terms at most`, () => {
    const parsed = query(Array.from({ length: MAX_SEARCH_TERMS + 2 }, (_, i) => `mv:${i % 10}`).join(' '));
    expect(terms(parsed.tree)).toBe(MAX_SEARCH_TERMS);
    expect(parsed.ignored).toHaveLength(2);
  });

  it(`reads ${MAX_SEARCH_DEPTH} brackets deep at most`, () => {
    const open = '('.repeat(MAX_SEARCH_DEPTH + 1);
    const parsed = query(`t:elf ${open}o:draw${')'.repeat(MAX_SEARCH_DEPTH + 1)} mv:1`);
    expect(parsed.tree).toEqual({
      op: 'and',
      of: [
        { f: 'type', v: 'elf' },
        { f: 'mv', cmp: '=', v: 1 },
      ],
    });
    expect(parsed.ignored).toHaveLength(1);
  });

  it(`reads whole words up to ${MAX_CODE_SEARCH_CHARS} characters`, () => {
    const parsed = query(`t:elf ${'x'.repeat(MAX_CODE_SEARCH_CHARS)}`);
    expect(parsed.tree).toEqual({ f: 'type', v: 'elf' });
    expect(parsed.ignored).toHaveLength(1);
  });

  it('never throws', () => {
    const pieces = [
      't:',
      'o:"',
      '(',
      ')',
      '-',
      ' or ',
      ' and ',
      '!',
      '"',
      '/',
      ':',
      '<=',
      '{',
      '}',
      '\\',
      '%',
      "'",
      '$$',
      '\u0000',
      '\ud800',
      'é',
    ];
    let seed = 1;
    const next = () => (seed = (seed * 48271) % 2147483647);
    for (let round = 0; round < 500; round++) {
      const text = Array.from({ length: next() % 30 }, () => pieces[next() % pieces.length]).join('');
      expect(() => parseSearch(`t:elf ${text}`)).not.toThrow();
      expect(() => parseSearch(text, { typing: true })).not.toThrow();
    }
  });
});

describe('the sentence', () => {
  it('says what was searched', () => {
    expect(query('t:dragon id:gruul mv<=5').sentence).toBe(
      'Type has “dragon”, fits in red and green and mana value is 5 or less. Commander-legal cards.',
    );
  });

  it('says either and not', () => {
    expect(query('-t:land (o:draw or otag:ramp)').sentence).toBe(
      'Type doesn’t have “land” and either text says “draw” or is tagged ramp. Commander-legal cards.',
    );
  });

  it('leaves legality out when the search asks about it, or covers every card', () => {
    expect(query('banned:commander').sentence).toBe('Is banned in Commander.');
    expect(query('t:elf', { allCards: true }).sentence).toBe('Type has “elf”.');
    expect(describeSearch({ f: 'mana', cmp: '=', v: ['{W}'], generic: 2 }, { allCards: true })).toBe('Cost is exactly {2}{W}.');
  });
});

describe('priceSearchStore', () => {
  it('names the store for a usd code, however deep, and for a price sort', () => {
    expect(priceSearchStore('usd<5', undefined, 'cardkingdom')).toBe('cardkingdom');
    expect(priceSearchStore('t:elf -(usd>2 or r:rare)', undefined, 'manapool')).toBe('manapool');
    expect(priceSearchStore('t:elf', 'price_asc', 'cardkingdom')).toBe('cardkingdom');
  });

  it('names none for a search that reads no prices, a name, or no pick', () => {
    expect(priceSearchStore('t:elf', 'mv_asc', 'cardkingdom')).toBeUndefined();
    expect(priceSearchStore('Sol Ring', 'price_asc', 'cardkingdom')).toBeUndefined();
    expect(priceSearchStore('usd<5', 'price_asc', undefined)).toBeUndefined();
  });
});
