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
    ['broad', ['Wrath of God', 'Farewell', 'Austere Command', "In Garruk's Wake", 'Damn', 'Path of Peril']],
    ['selective', ['Crux of Fate', 'Citywide Bust', 'Shatterstorm', 'Aetherize', 'Liliana of the Veil']],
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

  const sweep = (text: string, typeLine = 'Sorcery') => classifySweeper({ typeLine, keywords: [], text });

  it.each<[string, SweeperKind, string[]]>([
    ['Destroy all creatures.', 'broad', []],
    ['Destroy all other creatures.', 'broad', []],
    ["Destroy all creatures you don't control.", 'broad', []],
    ['Destroy all artifacts, creatures, and enchantments.', 'broad', []],
    ['Destroy each artifact, creature, and enchantment.', 'broad', []],
    ['Destroy all artifacts and creatures.', 'broad', []],
    ['Destroy all nonland permanents.', 'broad', []],
    ['Destroy all creatures other than this creature.', 'broad', []],
    ['Choose up to one creature. Destroy the rest.', 'broad', []],
    ['Destroy all creatures with flying.', 'selective', ['flying']],
    ['Destroy all artifact creatures.', 'selective', ['type']],
    ['Destroy all nonartifact creatures.', 'selective', ['type']],
    ['Destroy all nontoken creatures.', 'selective', ['other']],
    ['Destroy all non-Dragon creatures.', 'selective', ['type']],
    ["Destroy all creatures that aren't legendary.", 'selective', ['type']],
    ["Choose a creature type. Destroy all creatures that aren't of the chosen type.", 'selective', ['type']],
    ['Destroy all creatures and planeswalkers except for commanders.', 'selective', ['other']],
    ['Destroy all permanents except for artifacts and lands.', 'selective', ['type']],
    ['Destroy all nonartifact permanents.', 'selective', ['type']],
    ['Each player chooses a creature they control, then sacrifices the rest.', 'selective', ['chosen']],
    [
      "At the beginning of each opponent's end step, that player chooses up to two creatures they control, then sacrifices the rest.",
      'selective',
      ['chosen'],
    ],
    ['Choose a creature at random, then destroy the rest.', 'selective', ['chosen']],
    ['Deals 2 damage to each artifact creature.', 'selective', ['type']],
    ['Deals 2 damage to each non-Pirate creature.', 'selective', ['type']],
    ['Artifact creatures get -2/-2 until end of turn.', 'selective', ['type']],
    ['Nonblack creatures get -1/-1 until end of turn.', 'selective', ['colour']],
    ["Return all non-Elemental creatures to their owners' hands.", 'selective', ['type']],
  ])('%s is %s', (text, kind, restrictions) => {
    expect(sweep(text)).toMatchObject({ kind, restrictions });
  });

  it('takes a legend excepted by its own name for the whole board still', () => {
    expect(sweep('Destroy all creatures except for Mageta.', 'Legendary Creature — Human Spellshaper').kind).toBe('broad');
  });

  it('takes two opposite kinds for the whole only where both may be picked', () => {
    const modes = (choose: string) => sweep(`${choose} —\n• Destroy all legendary creatures.\n• Destroy all nonlegendary creatures.`);
    expect(modes('Choose one or both')).toMatchObject({ kind: 'broad', modePicks: ['type'] });
    expect(modes('Choose one')).toMatchObject({ kind: 'selective', modePicks: ['type'] });
  });

  it('ignores an "other than" only where it names the card itself', () => {
    const kind = (text: string, typeLine = 'Sorcery') => classifySweeper({ typeLine, keywords: [], text }).kind;
    expect(kind('When this creature enters, destroy all creatures other than this creature.', 'Creature — Giant')).toBe('broad');
    expect(kind('Destroy all permanents other than this Equipment.', 'Artifact — Equipment')).toBe('broad');
    expect(kind('Destroy all creatures other than Angels.')).toBe('selective');
    expect(kind('Destroy all creatures other than Angels.', 'Legendary Creature — Angel')).toBe('selective');
    expect(kind('Destroy all creatures other than the creature with the greatest power.')).toBe('selective');
    expect(kind('Destroy all creatures other than the chosen creature.')).toBe('selective');
    expect(kind('Each creature other than Massacre Girl gets -1/-1 until end of turn.', 'Legendary Creature — Human Assassin')).toBe(
      'damage',
    );
  });

  it('proves nothing from text that is not there', () => {
    expect(classifySweeper({ typeLine: 'Sorcery', keywords: [], text: null })).toBe(UNCLEAR_SWEEPER);
    expect(classifySweeper({ typeLine: 'Sorcery', keywords: [], text: 'Draw a card.' })).toBe(UNCLEAR_SWEEPER);
  });
});
