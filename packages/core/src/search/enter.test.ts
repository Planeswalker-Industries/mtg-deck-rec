import { describe, expect, it } from 'vitest';
import type { CardId, CardSummary } from '../contract';
import { enterTarget, isCardName, isCommanderName, nameFirst } from './enter';

let nextId = 0;
const card = (name: string): CardSummary => ({ id: ++nextId as CardId, name }) as CardSummary;

const krenko = card('Krenko, Mob Boss');
const dragonMan = card('Dragon Man, Reformed Robot');
const whelp = card('Dragon Whelp');
const solRing = card('Sol Ring');
const solTalisman = card('Sol Talisman');
const thrasios = card('Thrasios, Triton Hero');
const urDragon = card('The Ur-Dragon');
const lightning = card('Lightning, Army of One');
const bolt = card('Lightning Bolt');
const giants = card('Raised by Giants');

const target = (text: string, cards: CardSummary[], buildable: CardSummary | null = null) => {
  const found = enterTarget(text, cards, buildable?.id ?? null);
  return found.kind === 'results' ? 'results' : `${found.kind}: ${found.card.name}`;
};

describe('enterTarget', () => {
  it.each([
    ['krenko', 'build: Krenko, Mob Boss'],
    ['Krenko, Mob Boss', 'build: Krenko, Mob Boss'],
    ['kren', 'results'],
    ['krenko mob', 'results'],
  ])('%s with a commander first', (text, expected) => {
    expect(target(text, [krenko, whelp], krenko)).toBe(expected);
  });

  it('does not build on a word that only starts a commander’s name', () => {
    expect(target('dragon', [dragonMan, whelp], dragonMan)).toBe('results');
  });

  it('builds on the part before the comma, even when another card was meant', () => {
    expect(target('lightning', [lightning, bolt], lightning)).toBe('build: Lightning, Army of One');
  });

  it('reads a commander’s name without its "The", and a partner like any commander', () => {
    expect(target('ur-dragon', [urDragon], urDragon)).toBe('build: The Ur-Dragon');
    expect(target('thrasios', [thrasios, whelp], thrasios)).toBe('build: Thrasios, Triton Hero');
  });

  it('opens the card for a whole name or the only card found', () => {
    expect(target('sol ring', [solRing, solTalisman])).toBe('card: Sol Ring');
    expect(target('whelp', [whelp])).toBe('card: Dragon Whelp');
    expect(target('raised by giants', [giants])).toBe('card: Raised by Giants');
  });

  it('opens the results otherwise', () => {
    expect(target('sol', [solRing, solTalisman])).toBe('results');
    expect(target('s', [solRing])).toBe('results');
    expect(target('zzzz', [])).toBe('results');
  });

  it('never builds or opens a card from a search with codes', () => {
    expect(target('t:dragon id:gruul', [dragonMan], dragonMan)).toBe('results');
    expect(target('name:"krenko" t:goblin', [krenko], krenko)).toBe('results');
  });
});

describe('name matching', () => {
  it('matches a front face, accents and case aside', () => {
    expect(isCardName('delver of secrets', 'Delver of Secrets // Insectile Aberration')).toBe(true);
    expect(isCardName('seance', 'Séance')).toBe(true);
    expect(isCommanderName('esika', 'Esika, God of the Tree // The Prismatic Bridge')).toBe(true);
    expect(isCommanderName('god of the tree', 'Esika, God of the Tree // The Prismatic Bridge')).toBe(false);
  });
});

describe('nameFirst', () => {
  const absolute = card('Absolute Grace');
  const solemn = card('Solemn Simulacrum');
  const names = (text: string, found: CardSummary[], rest: CardSummary[]) => nameFirst(text, found, rest).map((c) => c.name);

  it('puts the card of that name ahead of the list, then names that start with it, each card once', () => {
    expect(names('sol', [solTalisman, solemn, solRing], [absolute, solRing])).toEqual([
      'Sol Ring',
      'Sol Talisman',
      'Solemn Simulacrum',
      'Absolute Grace',
    ]);
    expect(names('Sol Talisman ', [solRing, solTalisman], [absolute])).toEqual(['Sol Talisman', 'Absolute Grace']);
  });

  it('leaves the list as it is when nothing is named by the text', () => {
    expect(names('ring', [solRing], [absolute, solRing])).toEqual(['Absolute Grace', 'Sol Ring']);
  });
});
