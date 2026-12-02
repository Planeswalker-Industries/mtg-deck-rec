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
