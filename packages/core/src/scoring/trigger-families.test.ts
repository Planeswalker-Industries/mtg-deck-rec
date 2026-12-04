import { describe, expect, it } from 'vitest';
import { TRIGGER_COLUMNS, triggerColumns, triggerFamilies } from './trigger-families';

/** A card as the snapshot holds it: oracle text of every face, lower case. */
const card = (name: string, text: string) => ({ name, text: text.toLowerCase() });
const families = (name: string, text: string) => [...triggerFamilies(card(name, text))].sort();

describe('triggerFamilies', () => {
  it('reads a self enters trigger, old and new wording', () => {
    expect(
      families('Eternal Witness', 'When Eternal Witness enters the battlefield, return target card from your graveyard to your hand.'),
    ).toEqual(['enters:self', 'graveyard:other']);
    expect(families('Some Creature', 'When this creature enters, draw a card.')).toEqual(['enters:self']);
  });

  it('reads another creature entering as other, and leaves the effect alone', () => {
    expect(families('Soul Warden', 'Whenever another creature enters, you gain 1 life.')).toEqual(['enters:other']);
    expect(families('Impact Tremors', 'Whenever a creature you control enters, Impact Tremors deals 1 damage to each opponent.')).toEqual([
      'enters:other',
    ]);
  });

  it('reads one condition naming two events, on the short name', () => {
    expect(
      families(
        'Korvold, Fae-Cursed King',
        'Flying\nWhenever Korvold, Fae-Cursed King enters or attacks, sacrifice another permanent.\n' +
          'Whenever you sacrifice a permanent, put a +1/+1 counter on Korvold and draw a card.',
      ),
    ).toEqual(['attacks:self', 'counters:self', 'enters:self', 'sacrifice:other']);
    expect(
      families(
        'Sun Titan',
        'Vigilance\nWhenever Sun Titan enters or attacks, you may return target permanent card with mana value 3 or less from your graveyard to the battlefield.',
      ),
    ).toEqual(['attacks:self', 'enters:self', 'graveyard:other']);
  });

  it('splits dies into self and other', () => {
    expect(
      families('Blood Artist', 'Whenever Blood Artist or another creature dies, target player loses 1 life and you gain 1 life.'),
    ).toEqual(['dies:other', 'dies:self']);
    expect(
      families(
        'Meren of Clan Nel Toth',
        'Whenever another creature you control dies, you get an experience counter.\n' +
          "At the beginning of your end step, choose target creature card in your graveyard. If that card's mana value is less than or equal to the number of experience counters you have, return it to the battlefield. Otherwise, put it into your hand.",
      ),
    ).toEqual(['dies:other']);
  });

  it('splits attacks into self and other', () => {
    expect(
      families(
        'Aurelia, the Warleader',
        'Flying, vigilance, haste\nWhenever Aurelia attacks for the first time each turn, untap all creatures you control. After this phase, there is an additional combat phase.',
      ),
    ).toEqual(['attacks:self']);
    expect(
      families(
        'Najeela, the Blade-Blossom',
        "Whenever a Warrior attacks, you may have its controller create a 1/1 white Warrior creature token that's tapped and attacking.\n" +
          '{W}{U}{B}{R}{G}: Untap all attacking creatures. They gain trample, lifelink, and haste until end of turn. After this phase, there is an additional combat phase. Activate only during combat.',
      ),
    ).toEqual(['attacks:other']);
  });

  it('reads casting a noncreature spell as yours and an opponent casting as other', () => {
    expect(
      families('Third Path Iconoclast', 'Whenever you cast a noncreature spell, create a 1/1 colorless Soldier artifact creature token.'),
    ).toEqual(['casts:self']);
    expect(
      families(
        'Esper Sentinel',
        "Whenever an opponent casts their first noncreature spell each turn, draw a card unless that player pays {X}, where X is Esper Sentinel's power.",
      ),
    ).toEqual(['casts:other']);
  });

  it('reads a sacrifice cost on the card itself as self, and not an edict', () => {
    expect(
      families(
        'Sakura-Tribe Elder',
        'Sacrifice Sakura-Tribe Elder: Search your library for a basic land card, put it onto the battlefield tapped, then shuffle.',
      ),
    ).toEqual(['sacrifice:self']);
    expect(families('Fleshbag Marauder', 'When Fleshbag Marauder enters, each player sacrifices a creature.')).toEqual(['enters:self']);
  });

  it('reads counters put on the card and on others', () => {
    expect(
      families(
        'Simic Ascendancy',
        '{1}{G}{U}: Put a +1/+1 counter on target creature you control.\n' +
          'Whenever one or more +1/+1 counters are put on a creature you control, put that many growth counters on Simic Ascendancy.\n' +
          'At the beginning of your upkeep, if Simic Ascendancy has twenty or more growth counters on it, you win the game.',
      ),
    ).toEqual(['counters:other', 'counters:self']);
    expect(
      families("Atraxa, Praetors' Voice", 'Flying, vigilance, deathtouch, lifelink\nAt the beginning of your end step, proliferate.'),
    ).toEqual(['counters:other']);
    expect(
      families(
        'Ezuri, Claw of Progress',
        'Whenever a creature with power 2 or less you control enters, you get an experience counter.\n' +
          'At the beginning of combat on your turn, put X +1/+1 counters on another target creature you control, where X is the number of experience counters you have.',
      ),
    ).toEqual(['counters:other', 'enters:other']);
    expect(families('Walking Ballista', 'Walking Ballista enters with X +1/+1 counters on it.')).toEqual(['counters:self']);
  });

  it('reads cards leaving the graveyard, and the card cast from its own', () => {
    expect(
      families(
        'Syr Konrad, the Grim',
        'Whenever another creature dies, or a creature card is put into a graveyard from anywhere other than the battlefield, or a creature card leaves your graveyard, Syr Konrad deals 1 damage to each opponent.\n' +
          '{1}{B}: Each player mills a card.',
      ),
    ).toEqual(['dies:other', 'graveyard:other']);
    expect(
      families('Gravecrawler', "Gravecrawler can't block.\nYou may cast Gravecrawler from your graveyard as long as you control a Zombie."),
    ).toEqual(['graveyard:self']);
  });

  it('reads your draws as self and an opponent drawing as other', () => {
    expect(
      families(
        'Niv-Mizzet, Parun',
        "This spell can't be countered.\nFlying\nWhenever you draw a card, Niv-Mizzet, Parun deals 1 damage to any target.\n" +
          'Whenever a player casts an instant or sorcery spell, you draw a card.',
      ),
    ).toEqual(['casts:other', 'draws:self']);
    expect(
      families(
        'Nekusar, the Mindrazer',
        "At the beginning of each player's draw step, that player draws an additional card.\n" +
          'Whenever an opponent draws a card, Nekusar, the Mindrazer deals 1 damage to that player.',
      ),
    ).toEqual(['draws:other']);
  });

  it('reads gaining life', () => {
    expect(
      families(
        'Karlov of the Ghost Council',
        'Whenever you gain life, put two +1/+1 counters on Karlov of the Ghost Council.\n' +
          '{W}{B}, Remove six +1/+1 counters from Karlov of the Ghost Council: Exile target creature.',
      ),
    ).toEqual(['counters:self', 'life:self']);
    expect(families('Some Punisher', 'Whenever an opponent gains life, that player loses 2 life.')).toEqual(['life:other']);
  });

  it('reads tokens created and tokens entering, yours and theirs', () => {
    expect(families('Mirkwood Bats', 'Flying\nWhenever you create or sacrifice a token, each opponent loses 1 life.')).toEqual([
      'sacrifice:other',
      'tokens:self',
    ]);
    expect(
      families(
        'Kambal, Profiteering Mayor',
        "Whenever one or more tokens your opponents control enter, for each of them, create a tapped token that's a copy of it. This ability triggers only once each turn.\n" +
          'Whenever one or more tokens you control enter, each opponent loses 1 life and you gain 1 life.',
      ),
    ).toEqual(['enters:other', 'tokens:other', 'tokens:self']);
  });

  it('finds no family in a card without one', () => {
    expect(families('Sol Ring', '{T}: Add {C}{C}.')).toEqual([]);
  });

  it('reads every face name of a double-faced card as the card itself', () => {
    expect(
      families('Brimaz // Brimaz Reborn', 'Whenever Brimaz attacks, draw a card.\nWhen Brimaz Reborn enters, you gain 3 life.'),
    ).toEqual(['attacks:self', 'enters:self']);
  });
});

describe('triggerColumns', () => {
  it('unions a pair of commanders into sorted column indices', () => {
    const columns = triggerColumns([
      card('Soul Warden', 'Whenever another creature enters, you gain 1 life.'),
      card('Karlov of the Ghost Council', 'Whenever you gain life, put two +1/+1 counters on Karlov of the Ghost Council.'),
    ]);
    expect(columns.map((i) => TRIGGER_COLUMNS[i])).toEqual(['enters:other', 'counters:self', 'life:self']);
    expect([...columns].sort((a, b) => a - b)).toEqual(columns);
  });

  it('has ten families, each in self and other scope', () => {
    expect(TRIGGER_COLUMNS).toHaveLength(20);
    expect(new Set(TRIGGER_COLUMNS).size).toBe(20);
  });
});
