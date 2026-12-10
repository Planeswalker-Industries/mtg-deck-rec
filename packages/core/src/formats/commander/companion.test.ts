import { describe, expect, it } from 'vitest';
import type { CardId } from '../../contract';
import {
  companionBreaks,
  companionRule,
  companionTest,
  isCompanionCard,
  umoriSharedType,
  type CompanionCardFacts,
  type CompanionDeck,
  type CompanionRule,
} from './companion';

let nextId = 1;
const card = (overrides: Partial<CompanionCardFacts> & { typeLine: string }): CompanionCardFacts => ({
  id: nextId++ as CardId,
  manaValue: 0,
  manaCost: '',
  oracleText: '',
  keywords: [],
  ...overrides,
});
const land = (overrides: Partial<CompanionCardFacts> = {}) => card({ typeLine: 'Land', oracleText: '{T}: Add {C}.', ...overrides });
const forest = () => card({ typeLine: 'Basic Land — Forest', oracleText: '({T}: Add {G}.)' });
const creature = (manaValue: number, overrides: Partial<CompanionCardFacts> = {}) =>
  card({ typeLine: 'Creature — Human Wizard', manaValue, ...overrides });
const instant = (manaValue: number, overrides: Partial<CompanionCardFacts> = {}) => card({ typeLine: 'Instant', manaValue, ...overrides });

const rule = (name: string): CompanionRule => {
  const found = companionRule(name);
  if (!found) throw new Error(`no rule for ${name}`);
  return found;
};
const commander = creature(3, { typeLine: 'Legendary Creature — Cat Beast', manaCost: '{1}{G}{W}' });
const deck = (cards: CompanionCardFacts[], commanders: CompanionCardFacts[] = [commander]): CompanionDeck => ({ commanders, cards });
/** Whether one card breaks the rule in a deck with the default commander. */
const breaks = (name: string, c: CompanionCardFacts, cards: CompanionCardFacts[] = []) => companionTest(rule(name), deck([...cards, c]))(c);

describe('companionRule', () => {
  it('knows the eight companions that can qualify in Commander, by full or front name', () => {
    for (const name of [
      'Gyruda, Doom of Depths',
      'Obosh, the Preypiercer',
      'Keruga, the Macrosage',
      'Lurrus of the Dream-Den',
      'Jegantha, the Wellspring',
      'Kaheera, the Orphanguard',
      'Umori, the Collector',
      'Zirda, the Dawnwaker',
    ]) {
      expect(companionRule(name)?.qualifies, name).toBe(true);
    }
    expect(companionRule('Lurrus of the Dream-Den // Something')?.short).toBe('Lurrus');
  });

  it('marks Yorion as never qualifying: a Commander deck is always exactly 100 cards', () => {
    expect(companionRule('Yorion, Sky Nomad')?.qualifies).toBe(false);
  });

  it('marks Lutri as never qualifying: Commander bans it as a companion only', () => {
    expect(companionRule('Lutri, the Spellchaser')?.qualifies).toBe(false);
  });

  it('has no rule for other cards', () => {
    expect(companionRule('Sol Ring')).toBeNull();
  });

  it('reads the Companion keyword', () => {
    expect(isCompanionCard(['Companion'])).toBe(true);
    expect(isCompanionCard(['Flying'])).toBe(false);
  });

  it('says which rules read rules text', () => {
    expect(rule('Zirda, the Dawnwaker').needsRulesText).toBe(true);
    expect(rule('Kaheera, the Orphanguard').needsRulesText).toBe(true);
    expect(rule('Lurrus of the Dream-Den').needsRulesText).toBe(false);
  });
});

describe('Gyruda: even mana values', () => {
  const name = 'Gyruda, Doom of Depths';
  it('passes even mana values and lands', () => {
    expect(breaks(name, creature(4))).toBe(false);
    expect(breaks(name, instant(0))).toBe(false);
    expect(breaks(name, land())).toBe(false);
  });
  it('breaks on an odd mana value', () => {
    expect(breaks(name, instant(3))).toBe(true);
  });
});

describe('Obosh: odd mana values and lands', () => {
  const name = 'Obosh, the Preypiercer';
  it('passes odd mana values and lands', () => {
    expect(breaks(name, creature(3))).toBe(false);
    expect(breaks(name, land())).toBe(false);
  });
  it('breaks on an even mana value, zero included', () => {
    expect(breaks(name, instant(2))).toBe(true);
    expect(breaks(name, card({ typeLine: 'Artifact', manaValue: 0 }))).toBe(true);
  });
});

describe('Keruga: mana value 3 or greater and lands', () => {
  const name = 'Keruga, the Macrosage';
  it('passes mana value 3 and lands', () => {
    expect(breaks(name, creature(3))).toBe(false);
    expect(breaks(name, land())).toBe(false);
  });
  it('breaks below 3', () => {
    expect(breaks(name, instant(2))).toBe(true);
  });
});

describe('Lurrus: permanents of mana value 2 or less', () => {
  const name = 'Lurrus of the Dream-Den';
  it('passes cheap permanents, lands and any instant', () => {
    expect(breaks(name, creature(2))).toBe(false);
    expect(breaks(name, land())).toBe(false);
    expect(breaks(name, instant(5))).toBe(false);
  });
  it('breaks on a permanent above 2', () => {
    expect(breaks(name, card({ typeLine: 'Artifact', manaValue: 3 }))).toBe(true);
    expect(breaks(name, card({ typeLine: 'Legendary Planeswalker — Jace', manaValue: 4 }))).toBe(true);
  });
  it('judges a double-faced card by its front', () => {
    // A spell on the front, a land on the back: the front is no permanent.
    expect(breaks(name, card({ typeLine: 'Sorcery // Land', manaValue: 4 }))).toBe(false);
    expect(breaks(name, card({ typeLine: 'Creature — Human // Creature — Werewolf', manaValue: 3 }))).toBe(true);
  });
});

describe('Jegantha: no repeated mana symbol', () => {
  const name = 'Jegantha, the Wellspring';
  it('passes distinct symbols, a generic number, a land and a hybrid beside its parts', () => {
    expect(breaks(name, instant(3, { manaCost: '{2}{R}' }))).toBe(false);
    expect(breaks(name, instant(10, { manaCost: '{10}' }))).toBe(false);
    expect(breaks(name, instant(3, { manaCost: '{1}{R}{R/G}' }))).toBe(false);
    expect(breaks(name, land())).toBe(false);
  });
  it('breaks on a repeated coloured, hybrid or X symbol', () => {
    expect(breaks(name, instant(2, { manaCost: '{R}{R}' }))).toBe(true);
    expect(breaks(name, instant(2, { manaCost: '{R/G}{R/G}' }))).toBe(true);
    expect(breaks(name, instant(1, { manaCost: '{X}{X}{R}' }))).toBe(true);
    expect(breaks(name, instant(2, { manaCost: '{W/P}{W/P}' }))).toBe(true);
  });
  it('reads each half of a split card on its own', () => {
    expect(breaks(name, instant(4, { manaCost: '{1}{R} // {1}{R}' }))).toBe(false);
    expect(breaks(name, instant(4, { manaCost: '{R}{R} // {1}{U}' }))).toBe(true);
  });
});

describe('Kaheera: creatures are Cats, Elementals, Nightmares, Dinosaurs or Beasts', () => {
  const name = 'Kaheera, the Orphanguard';
  it('passes the five types, noncreatures and Changeling', () => {
    expect(breaks(name, creature(2, { typeLine: 'Creature — Elemental' }))).toBe(false);
    expect(breaks(name, creature(2, { typeLine: 'Artifact Creature — Dinosaur' }))).toBe(false);
    expect(breaks(name, instant(2))).toBe(false);
    expect(breaks(name, creature(2, { typeLine: 'Creature — Shapeshifter', keywords: ['Changeling'] }))).toBe(false);
    expect(
      breaks(
        name,
        creature(6, {
          typeLine: 'Creature — Illusion',
          oracleText: "Mistform Ultimus is every creature type (even if this card isn't on the battlefield).",
        }),
      ),
    ).toBe(false);
  });
  it("ignores Changeling on a double-faced card's back face", () => {
    const back = { typeLine: 'Creature — Human // Creature — Shapeshifter', keywords: ['Changeling'], oracleText: 'Flying' };
    expect(breaks(name, creature(2, back))).toBe(true);
  });
  it('breaks on another creature type, judged by the front face', () => {
    expect(breaks(name, creature(2, { typeLine: 'Creature — Human Wizard' }))).toBe(true);
    expect(breaks(name, creature(2, { typeLine: 'Creature — Human // Creature — Beast' }))).toBe(true);
    expect(breaks(name, creature(2, { typeLine: 'Creature — Catfolk' }))).toBe(true);
  });
});

describe('Umori: nonland cards share a card type', () => {
  const name = 'Umori, the Collector';
  it('picks the type most nonland cards have, among those the commander has', () => {
    const cards = [creature(2), creature(3), instant(1), instant(2), instant(3), land()];
    // Instants are the most common, but the commander is a creature, so creatures are the only type that can work.
    expect(umoriSharedType(deck(cards))).toBe('Creature');
    expect(companionBreaks(rule(name), deck(cards)).sort()).toEqual(
      cards
        .slice(2, 5)
        .map((c) => c.id)
        .sort(),
    );
  });
  it('counts a card with two types under either', () => {
    const artifactCreature = card({ typeLine: 'Artifact Creature — Golem', manaValue: 3 });
    const artifact = card({ typeLine: 'Artifact', manaValue: 1 });
    expect(companionBreaks(rule(name), deck([artifactCreature, creature(2), land()]))).toEqual([]);
    const artifactCommander = card({ typeLine: 'Legendary Artifact Creature — Construct', manaValue: 4 });
    const cards = [artifact, card({ typeLine: 'Artifact', manaValue: 2 }), creature(2)];
    expect(umoriSharedType(deck(cards, [artifactCommander]))).toBe('Artifact');
  });
  it('falls back to every type when the commanders share none, and flags a commander without it', () => {
    const background = card({ typeLine: 'Legendary Enchantment — Background', manaValue: 1 });
    const cards = [creature(2), creature(3)];
    const breaking = companionBreaks(rule(name), deck(cards, [commander, background]));
    expect(breaking).toEqual([background.id]);
  });
  it('reads Tribal as Kindred', () => {
    const kindred = card({ typeLine: 'Kindred Instant — Elf', manaValue: 1 });
    const tribal = card({ typeLine: 'Tribal Instant — Elf', manaValue: 1 });
    const elfCommander = card({ typeLine: 'Kindred Legendary Sorcery — Elf', manaValue: 3 });
    expect(umoriSharedType(deck([kindred, tribal], [elfCommander]))).toBe('Kindred');
  });
});

describe('Zirda: permanents have an activated ability', () => {
  const name = 'Zirda, the Dawnwaker';
  it('passes a cost-colon ability, a loyalty ability, a mana ability and a basic land', () => {
    expect(breaks(name, card({ typeLine: 'Artifact', manaValue: 1, oracleText: '{T}: Add {C}{C}.' }))).toBe(false);
    expect(
      breaks(name, card({ typeLine: 'Legendary Planeswalker — Jace', manaValue: 4, oracleText: '+1: Draw a card.\n−3: Scry 2.' })),
    ).toBe(false);
    expect(breaks(name, land())).toBe(false);
    expect(breaks(name, forest())).toBe(false);
    expect(breaks(name, instant(1))).toBe(false);
  });
  it('passes an ability word before the cost', () => {
    expect(breaks(name, creature(2, { oracleText: 'Flying\nExhaust — {3}{R}: Put a +1/+1 counter on this creature.' }))).toBe(false);
  });
  it('passes keyword activated abilities: Equip, Crew, Cycling and its typed forms', () => {
    expect(
      breaks(
        name,
        card({
          typeLine: 'Artifact — Equipment',
          manaValue: 1,
          keywords: ['Equip'],
          oracleText: 'Equipped creature gets +1/+1.\nEquip {1}',
        }),
      ),
    ).toBe(false);
    expect(breaks(name, card({ typeLine: 'Artifact — Vehicle', manaValue: 2, keywords: ['Crew'] }))).toBe(false);
    expect(breaks(name, creature(5, { keywords: ['Cycling'] }))).toBe(false);
    expect(breaks(name, creature(5, { keywords: ['Swampcycling'] }))).toBe(false);
  });
  it('passes Saddle and Aura swap, whose reminder text holds the only colon', () => {
    expect(
      breaks(
        name,
        creature(3, {
          typeLine: 'Creature — Horse Mount',
          keywords: ['Saddle'],
          oracleText:
            'Saddle 1 (Tap any number of other creatures you control with total power 1 or more: This Mount becomes saddled until end of turn. Saddle only as a sorcery.)',
        }),
      ),
    ).toBe(false);
    expect(
      breaks(
        name,
        card({
          typeLine: 'Enchantment — Aura',
          manaValue: 2,
          keywords: ['Aura swap'],
          oracleText: 'Enchant creature\nAura swap {2}{U} ({2}{U}: Exchange this Aura with an Aura card in your hand.)',
        }),
      ),
    ).toBe(false);
  });
  it("reads a double-faced card's keywords only where its front face has them", () => {
    const backEquip = { typeLine: 'Creature — Human Soldier // Artifact — Equipment', keywords: ['Equip'], oracleText: 'Vigilance' };
    expect(breaks(name, creature(2, backEquip))).toBe(true);
    expect(breaks(name, creature(2, { ...backEquip, oracleText: 'Equip {2}' }))).toBe(false);
  });
  it('breaks on a permanent with none, ignoring abilities it grants in quotes and reminder text', () => {
    expect(breaks(name, creature(2, { oracleText: 'Flying, vigilance' }))).toBe(true);
    expect(
      breaks(
        name,
        card({ typeLine: 'Enchantment — Aura', manaValue: 1, oracleText: 'Enchant creature\nEnchanted creature has "{T}: Add {G}."' }),
      ),
    ).toBe(true);
    expect(
      breaks(
        name,
        creature(3, { keywords: ['Ward'], oracleText: 'Ward {2} (Whenever this creature becomes the target of a spell: counter it.)' }),
      ),
    ).toBe(true);
  });
  it('flags a commander without an activated ability', () => {
    const vanilla = creature(3, { typeLine: 'Legendary Creature — Human', oracleText: 'Trample' });
    expect(companionBreaks(rule(name), deck([forest()], [vanilla]))).toEqual([vanilla.id]);
  });
});

describe('companionBreaks', () => {
  it('returns the commander and the 99 cards that break the rule, once each', () => {
    const fourDrop = creature(4, { typeLine: 'Legendary Creature — Cat' });
    const big = creature(3);
    expect(companionBreaks(rule('Lurrus of the Dream-Den'), deck([big, creature(1), land()], [fourDrop]))).toEqual([fourDrop.id, big.id]);
  });
  it('breaks nothing for Yorion or Lutri: validation calls them invalid instead', () => {
    expect(companionBreaks(rule('Yorion, Sky Nomad'), deck([creature(1)]))).toEqual([]);
    expect(companionBreaks(rule('Lutri, the Spellchaser'), deck([creature(1)]))).toEqual([]);
  });
});
