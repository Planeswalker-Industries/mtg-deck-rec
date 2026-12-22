import { describe, expect, it } from 'vitest';
import { classifySweeper, sweeperAmount, UNCLEAR_SWEEPER, type SweeperKind } from './sweepers';

/** Real cards, rules text as printed. Every one carries Tagger's sweeper tag. */
const CARDS: Record<string, [typeLine: string, text: string, keywords?: string[]]> = {
  'Wrath of God': ['Sorcery', "Destroy all creatures. They can't be regenerated."],
  Farewell: [
    'Sorcery',
    'Choose one or more —\n• Exile all artifacts.\n• Exile all creatures.\n• Exile all enchantments.\n• Exile all graveyards.',
  ],
  'Crux of Fate': ['Sorcery', 'Choose one —\n• Destroy all Dragon creatures.\n• Destroy all non-Dragon creatures.'],
  "In Garruk's Wake": ['Sorcery', "Destroy all creatures you don't control and all planeswalkers you don't control."],
  Damn: [
    'Sorcery',
    'Destroy target creature. A creature destroyed this way can\'t be regenerated.\nOverload {2}{W}{W} (You may cast this spell for its overload cost. If you do, change "target" in its text to "each.")',
    ['Overload'],
  ],
  'Path of Peril': ['Sorcery', 'Cleave {4}{W}{B}\nDestroy all creatures [with mana value 2 or less].', ['Cleave']],
  'Austere Command': [
    'Sorcery',
    'Choose two —\n• Destroy all artifacts.\n• Destroy all enchantments.\n• Destroy all creatures with mana value 3 or less.\n• Destroy all creatures with mana value 4 or greater.',
  ],
  'Citywide Bust': ['Sorcery', 'Destroy all creatures with toughness 4 or greater.'],
  Shatterstorm: ['Sorcery', "Destroy all artifacts. They can't be regenerated."],
  Aetherize: ['Instant', "Return all attacking creatures to their owner's hand."],
  'Liliana of the Veil': [
    'Legendary Planeswalker — Liliana',
    '+1: Each player discards a card.\n−2: Target player sacrifices a creature.\n−6: Separate all permanents target player controls into two piles. That player sacrifices all permanents in the pile of their choice.',
  ],
  'Wail of the Nim': [
    'Instant',
    'Choose one —\n• Regenerate each creature you control.\n• Wail of the Nim deals 1 damage to each creature and each player.\nEntwine {B} (Choose both if you pay the entwine cost.)',
    ['Entwine'],
  ],
  'Blasphemous Act': [
    'Sorcery',
    'This spell costs {1} less to cast for each creature on the battlefield.\nBlasphemous Act deals 13 damage to each creature.',
  ],
  'Toxic Deluge': ['Sorcery', 'As an additional cost to cast this spell, pay X life.\nAll creatures get -X/-X until end of turn.'],
  Languish: ['Sorcery', 'All creatures get -4/-4 until end of turn.'],
  'Cyclonic Rift': [
    'Instant',
    'Return target nonland permanent you don\'t control to its owner\'s hand.\nOverload {6}{U} (You may cast this spell for its overload cost. If you do, change "target" in its text to "each.")',
    ['Overload'],
  ],
  Evacuation: ['Instant', "Return all creatures to their owners' hands."],
  'The Tabernacle at Pendrell Vale': [
    'Legendary Land',
    'All creatures have "At the beginning of your upkeep, destroy this creature unless you pay {1}."',
  ],
  'Planar Guide': [
    'Creature — Human Cleric',
    "{3}{W}, Exile this creature: Exile all creatures. At the beginning of the next end step, return those cards to the battlefield under their owners' control.",
  ],
};

const classify = (name: string) => {
  const [typeLine, text, keywords = []] = CARDS[name]!;
  return classifySweeper({ typeLine, text, keywords });
};

describe('classifySweeper', () => {
  it.each<[SweeperKind, string[]]>([
    ['broad', ['Wrath of God', 'Farewell', 'Austere Command', 'Crux of Fate', "In Garruk's Wake", 'Damn', 'Path of Peril']],
    ['selective', ['Citywide Bust', 'Shatterstorm', 'Aetherize', 'Liliana of the Veil']],
    ['damage', ['Wail of the Nim', 'Blasphemous Act', 'Toxic Deluge', 'Languish']],
    ['bounce', ['Cyclonic Rift', 'Evacuation']],
    ['unclear', ['The Tabernacle at Pendrell Vale', 'Planar Guide']],
  ])('files as %s', (kind, names) => {
    for (const name of names) expect(classify(name).kind, name).toBe(kind);
  });

  it('reads the number a damage-based one carries', () => {
    const amounts = ['Wail of the Nim', 'Blasphemous Act', 'Languish', 'Toxic Deluge'].map((n) => sweeperAmount(classify(n)));
    expect(amounts).toEqual(['1 damage', '13 damage', '-4/-4', '-X/-X']);
  });

  it('keeps what a sweep does apart from its one word', () => {
    expect(classify('Cyclonic Rift')).toMatchObject({ mechanisms: ['bounce'], scope: 'opponents', optional: true });
    expect(classify('Citywide Bust')).toMatchObject({ restrictions: ['toughness'], modePicks: [] });
    expect(classify('Shatterstorm')).toMatchObject({ scope: 'noncreature' });
    expect(classify('Wail of the Nim')).toMatchObject({ scope: 'all', optional: true, evidence: 'confirmed' });
  });

  it('takes two halves for the whole only where both may be picked and leave no gap', () => {
    const halves = (choose: string, above: number, end = '') =>
      classifySweeper({
        typeLine: 'Sorcery',
        keywords: [],
        text: `${choose} —\n• Destroy all creatures with power 2 or less.\n• Destroy all creatures with power ${above} or greater.${end}`,
      });
    expect(halves('Choose two', 3)).toMatchObject({ kind: 'broad', modePicks: ['power'], optional: true });
    expect(halves('Choose one', 3, '\nEntwine—Sacrifice two lands.').kind).toBe('broad');
    expect(halves('Choose one', 3).kind).toBe('selective');
    expect(halves('Choose two', 4).kind).toBe('selective');
  });

  it('proves nothing from text that is not there', () => {
    expect(classifySweeper({ typeLine: 'Sorcery', keywords: [], text: null })).toBe(UNCLEAR_SWEEPER);
    expect(classifySweeper({ typeLine: 'Sorcery', keywords: [], text: 'Draw a card.' })).toBe(UNCLEAR_SWEEPER);
  });
});
