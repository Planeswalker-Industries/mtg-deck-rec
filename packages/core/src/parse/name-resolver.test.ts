import { describe, expect, it } from 'vitest';
import { nameResolver } from './name-resolver';

describe('nameResolver', () => {
  const rows = [
    { name: 'demonic tutor', kind: 'full', id: 1 },
    { name: 'demonic tutor', kind: 'face', id: 2 },
    { name: 'emeritus of woe // demonic tutor', kind: 'full', id: 2 },
    { name: 'emeritus of woe', kind: 'face', id: 2 },
    { name: 'twin', kind: 'face', id: 3 },
    { name: 'twin', kind: 'face', id: 4 },
    { name: 'twin', kind: 'flavor', id: 5 },
    { name: 'godzilla', kind: 'flavor', id: 6 },
    { name: 'odd', kind: 'unknown-kind', id: 7 },
    { name: 'odd', kind: 'alchemy', id: 8 },
  ];
  const resolve = nameResolver(rows);

  it('prefers a full name over a face that shares it', () => {
    expect(resolve('Demonic Tutor')).toBe(1);
  });

  it('still resolves a face and a full double-faced name', () => {
    expect(resolve('Emeritus of Woe')).toBe(2);
    expect(resolve('Emeritus of Woe // Demonic Tutor')).toBe(2);
  });

  it('answers nothing when the strongest kind present names several cards, whatever weaker kinds say', () => {
    expect(resolve('Twin')).toBeNull();
  });

  it('falls back to weaker kinds, and ranks an unknown kind last', () => {
    expect(resolve('Godzilla')).toBe(6);
    expect(resolve('Odd')).toBe(8);
  });

  it('normalizes the name it is asked about and answers nothing for an unknown one', () => {
    expect(resolve('  DEMONIC   tutor ')).toBe(1);
    expect(resolve('Not A Card')).toBeNull();
  });
});

describe('nameResolver loose tier', () => {
  const resolve = nameResolver([
    { name: '_____ goblin', kind: 'full', id: 10 },
    { name: 'with great power . . .', kind: 'full', id: 11 },
    { name: 'ab-c', kind: 'full', id: 12 },
    { name: 'abc', kind: 'flavor', id: 13 },
    { name: 'foo bar', kind: 'full', id: 14 },
    { name: 'foo-bar', kind: 'full', id: 15 },
    { name: '!!!', kind: 'full', id: 16 },
  ]);

  it('ignores punctuation and spacing when no name matches exactly', () => {
    expect(resolve('________ Goblin')).toBe(10);
    expect(resolve('With Great Power...')).toBe(11);
  });

  it('prefers an exact match at any kind over a loose one', () => {
    expect(resolve('abc')).toBe(13);
  });

  it('answers at the strongest kind holding the loose key', () => {
    expect(resolve('a.b.c')).toBe(12);
  });

  it('answers nothing when the loose key names several cards', () => {
    expect(resolve('Foo Bar')).toBe(14);
    expect(resolve('foobar!')).toBeNull();
  });

  it('never matches a name with no letters or digits loosely', () => {
    expect(resolve('???')).toBeNull();
  });
});

describe('nameResolver legality tie-break', () => {
  const resolve = nameResolver([
    { name: 'pick your poison', kind: 'full', id: 20, legal: true },
    { name: 'pick your poison', kind: 'full', id: 21, legal: false },
    { name: 'none legal', kind: 'full', id: 22, legal: false },
    { name: 'none legal', kind: 'full', id: 23, legal: false },
    { name: 'both legal', kind: 'full', id: 24, legal: true },
    { name: 'both legal', kind: 'full', id: 25, legal: true },
    { name: 'weaker legal', kind: 'full', id: 26, legal: false },
    { name: 'weaker legal', kind: 'full', id: 27, legal: false },
    { name: 'weaker legal', kind: 'flavor', id: 28, legal: true },
  ]);

  it('resolves a tie to the one card legal in Commander', () => {
    expect(resolve('Pick Your Poison')).toBe(20);
  });

  it('applies the tie-break on the loose tier too', () => {
    expect(resolve('Pick-Your Poison!')).toBe(20);
  });

  it('answers nothing when none or several of the tied cards are legal', () => {
    expect(resolve('None Legal')).toBeNull();
    expect(resolve('Both Legal')).toBeNull();
  });

  it('looks only at the cards of the winning kind', () => {
    expect(resolve('Weaker Legal')).toBeNull();
  });
});

describe('nameResolver printed names', () => {
  const resolve = nameResolver([
    { name: 'p', kind: 'printed', id: 30 },
    { name: 'p', kind: 'alchemy', id: 31 },
    { name: 'q', kind: 'flavor', id: 32 },
    { name: 'q', kind: 'printed', id: 33 },
  ]);

  it('ranks a printed name after a flavor name and before an Alchemy name', () => {
    expect(resolve('P')).toBe(30);
    expect(resolve('Q')).toBe(32);
  });
});
