import { describe, expect, it } from 'vitest';
import type { TagRef } from '../contract/cards';
import type { CardId, TagId } from '../contract/ids';
import { coverageChanges, coverageCounts } from './coverage';
import {
  compareSentences,
  MAX_SENTENCES_SHOWN,
  sentenceText,
  shownSentences,
  type RulesSource,
  type Sentence,
  type SentenceCard,
} from './sentences';
import { classifySweeper } from './sweepers';

/** Real Tagger ids, with their slugs. */
const TAG = {
  sweeper: ['3fb7e4fd-5304-4120-b7c4-8a89f70ad3f0', 'sweeper'],
  oneSided: ['33b97ce5-f156-4332-9ecc-1e0256702f26', 'sweeper-one-sided'],
  spot: ['cc12d27d-1d0e-4849-9551-71caead74d24', 'spot-removal'],
  removal: ['444f824c-f910-4530-9dbe-ede7a84cd7f9', 'removal'],
  repeatableRemoval: ['cd7d50fb-4058-4892-9d2b-b395357fd5c2', 'repeatable-removal'],
  repeatableDraw: ['544b4fd6-abf7-4ae3-846f-d8d1e134054c', 'repeatable-draw'],
} as const;

const tags = (...refs: (readonly [string, string])[]): TagRef[] => refs.map(([id, slug]) => ({ id: id as TagId, slug, label: slug }));

function card(name: string, typeLine: string, manaValue: number, text: string | null, more: Partial<SentenceCard> = {}): SentenceCard {
  return { name, typeLine, manaValue, text, keywords: [], power: null, toughness: null, tags: [], ...more };
}

// Real cards: rules text as printed, tags as in the catalog.

const act = card(
  'Blasphemous Act',
  'Sorcery',
  9,
  'This spell costs {1} less to cast for each creature on the battlefield.\nBlasphemous Act deals 13 damage to each creature.',
  { tags: tags(TAG.sweeper, TAG.removal) },
);
const tempest = card(
  'Call Forth the Tempest',
  'Sorcery',
  8,
  "Cascade, cascade (When you cast this spell, exile cards from the top of your library until you exile a nonland card that costs less. You may cast it without paying its mana cost. Put the exiled cards on the bottom of your library in a random order. Then do it again.)\nCall Forth the Tempest deals damage to each creature your opponents control equal to the total mana value of other spells you've cast this turn.",
  { keywords: ['Cascade'], tags: tags(TAG.oneSided, TAG.sweeper, TAG.removal) },
);
const wrath = card('Wrath of God', 'Sorcery', 4, "Destroy all creatures. They can't be regenerated.", { tags: tags(TAG.sweeper) });
const rift = card(
  'Cyclonic Rift',
  'Instant',
  2,
  'Return target nonland permanent you don\'t control to its owner\'s hand.\nOverload {6}{U} (You may cast this spell for its overload cost. If you do, change "target" in its text to "each.")',
  { keywords: ['Overload'], tags: tags(TAG.oneSided, TAG.sweeper, TAG.spot) },
);
const swords = card('Swords to Plowshares', 'Instant', 1, 'Exile target creature. Its controller gains life equal to its power.', {
  tags: tags(TAG.spot),
});
const murder = card('Murder', 'Instant', 3, 'Destroy target creature.', { tags: tags(TAG.spot) });
const beast = card('Beast Within', 'Instant', 3, 'Destroy target permanent. Its controller creates a 3/3 green Beast creature token.', {
  tags: tags(TAG.spot),
});
const claim = card("Nature's Claim", 'Instant', 1, 'Destroy target artifact or enchantment. Its controller gains 4 life.', {
  tags: tags(TAG.spot),
});
const chupacabra = card(
  'Ravenous Chupacabra',
  'Creature — Beast Horror',
  4,
  'When this creature enters, destroy target creature an opponent controls.',
  {
    tags: tags(TAG.spot),
    power: '2',
    toughness: '2',
  },
);
const counterspell = card('Counterspell', 'Instant', 2, 'Counter target spell.');
const decay = card(
  'Abrupt Decay',
  'Instant',
  2,
  "This spell can't be countered.\nDestroy target nonland permanent with mana value 3 or less.",
  {
    tags: tags(TAG.spot),
  },
);
const force = card(
  'Force of Will',
  'Instant',
  5,
  "You may pay 1 life and exile a blue card from your hand rather than pay this spell's mana cost.\nCounter target spell.",
);
const solRing = card('Sol Ring', 'Artifact', 1, '{T}: Add {C}{C}.');
const ritual = card('Dark Ritual', 'Instant', 1, 'Add {B}{B}{B}.');
const tower = card('Command Tower', 'Land', 0, "{T}: Add one mana of any color in your commander's color identity.");
const temple = card(
  'Temple of Silence',
  'Land',
  0,
  'This land enters tapped.\nWhen this land enters, scry 1. (Look at the top card of your library. You may put that card on the bottom.)\n{T}: Add {W} or {B}.',
  { keywords: ['Scry'] },
);
const divination = card('Divination', 'Sorcery', 3, 'Draw two cards.');
const lightUp = card(
  'Light Up the Stage',
  'Sorcery',
  3,
  'Spectacle {R} (You may cast this spell for its spectacle cost rather than its mana cost if an opponent lost life this turn.)\nExile the top two cards of your library. Until the end of your next turn, you may play those cards.',
  { keywords: ['Spectacle'] },
);
const witness = card(
  'Eternal Witness',
  'Creature — Human Shaman',
  3,
  'When this creature enters, you may return target card from your graveyard to your hand.',
  {
    power: '2',
    toughness: '1',
  },
);
const intervention = card(
  'Heroic Intervention',
  'Instant',
  2,
  'Permanents you control gain hexproof and indestructible until end of turn.',
);
const safekeeping = card(
  "Tamiyo's Safekeeping",
  'Instant',
  1,
  'Target permanent you control gains hexproof and indestructible until end of turn. You gain 2 life.',
);
const arena = card('Phyrexian Arena', 'Enchantment', 3, 'At the beginning of your upkeep, you draw a card and lose 1 life.', {
  tags: tags(TAG.repeatableDraw),
});
const paladin = card('Northern Paladin', 'Creature — Human Knight', 4, '{W}{W}, {T}: Destroy target black permanent.', {
  tags: tags(TAG.repeatableRemoval, TAG.spot),
  power: '3',
  toughness: '3',
});
const braid = card(
  'Bloodbraid Elf',
  'Creature — Elf Berserker',
  4,
  'Haste (This creature can attack and {T} as soon as it comes under your control.)\nCascade (When you cast this spell, exile cards from the top of your library until you exile a nonland card that costs less. You may cast it without paying its mana cost. Put the exiled cards on the bottom in a random order.)',
  { keywords: ['Haste', 'Cascade'], power: '3', toughness: '2' },
);
const elves = card('Llanowar Elves', 'Creature — Elf Druid', 1, '{T}: Add {G}.', { power: '1', toughness: '1' });
const spyglass = card(
  'Sorcerous Spyglass',
  'Artifact',
  2,
  "As this artifact enters, look at an opponent's hand, then choose any card name.\nActivated abilities of sources with the chosen name can't be activated unless they're mana abilities.",
);

const unread = (c: SentenceCard): SentenceCard => ({ ...c, text: null });
const texts = (out: SentenceCard, into: SentenceCard): string[] => compareSentences(out, into).map((s) => s.text);
const find = (out: SentenceCard, into: SentenceCard, key: string): Sentence | undefined =>
  compareSentences(out, into).find((s) => s.key === key);

describe('Blasphemous Act to Call Forth the Tempest', () => {
  it('says what is gained and lost, all of it verified', () => {
    expect(compareSentences(act, tempest)).toEqual([
      {
        key: 'one-sided',
        text: 'Call Forth the Tempest spares your creatures, unlike Blasphemous Act.',
        kind: 'gain',
        evidence: 'verified',
      },
      { key: 'cost-reduction', text: "You lose Blasphemous Act's cost reduction.", kind: 'lose', evidence: 'verified' },
      { key: 'cascade', text: 'Call Forth the Tempest cascades twice when you cast it.', kind: 'gain', evidence: 'verified' },
    ]);
  });

  it('never calls the lower mana value cheaper', () => {
    for (const s of [...texts(act, tempest), ...texts(tempest, act)]) expect(s).not.toMatch(/cheap/i);
  });

  it('reads the other way round', () => {
    expect(texts(tempest, act)).toEqual([
      'Blasphemous Act hits your creatures too, unlike Call Forth the Tempest.',
      'Blasphemous Act deals 13 damage to each creature.',
      'Blasphemous Act can cost less for each creature on the battlefield.',
      "You lose Call Forth the Tempest's cascade.",
    ]);
  });

  it('only names the card that has a property when the other text is not loaded', () => {
    expect(compareSentences(act, unread(tempest))).toContainEqual({
      key: 'cost-reduction',
      text: 'Blasphemous Act can cost less for each creature on the battlefield.',
      kind: 'lose',
      evidence: 'attributed',
    });
    expect(texts(act, unread(tempest)).join(' ')).not.toMatch(/You lose|unlike/);
  });

  it('counts two cascades only from the text', () => {
    expect(find(wrath, unread(tempest), 'cascade')?.text).toBe('You gain cascade.');
  });
});

describe('evidence', () => {
  it('never takes a missing tag as proof', () => {
    // Untagged but its text wipes: neither a wipe nor proof against one. Untagged and no text: the same.
    expect(find(wrath, { ...tempest, tags: [] }, 'wipe')).toMatchObject({ evidence: 'attributed', text: 'Wrath of God is a board wipe.' });
    expect(find(wrath, { ...unread(murder), tags: [] }, 'wipe')).toMatchObject({
      evidence: 'attributed',
      text: 'Wrath of God is a board wipe.',
    });
    expect(find(wrath, { ...murder, tags: null, text: null }, 'wipe')?.evidence).toBe('attributed');
  });

  it('says nothing when neither card is known to have a property', () => {
    expect(find(unread(counterspell), unread(solRing), 'cost-reduction')).toBeUndefined();
  });

  it('ignores reminder text', () => {
    // Cascade's reminder says "costs less" and "without paying"; Tamiyo's says "destroy".
    expect(find(counterspell, braid, 'cost-reduction')).toBeUndefined();
    expect(find(counterspell, braid, 'alternative-cost')).toBeUndefined();
  });

  it('makes one sentence of a tag and its parent', () => {
    const all = compareSentences(counterspell, { ...rift, tags: tags(TAG.oneSided, TAG.sweeper, TAG.removal, TAG.spot) });
    expect(all.filter((s) => s.key === 'sweep')).toHaveLength(1);
    expect(new Set(all.map((s) => s.key)).size).toBe(all.length);
  });
});

describe('properties', () => {
  it('one-sided: needs printed proof on both sides', () => {
    expect(find(wrath, rift, 'one-sided')).toMatchObject({
      text: 'Cyclonic Rift spares your side, unlike Wrath of God.',
      kind: 'gain',
      evidence: 'verified',
    });
    expect(find(rift, wrath, 'one-sided')).toMatchObject({ text: 'Wrath of God hits your side too, unlike Cyclonic Rift.', kind: 'lose' });
    expect(find(wrath, act, 'one-sided')).toBeUndefined();
    // Tagged one-sided, but only for some decks: the text proves nothing either way.
    const calcify = card('Mass Calcify', 'Sorcery', 7, 'Destroy all nonwhite creatures.', { tags: tags(TAG.oneSided, TAG.sweeper) });
    expect(find(wrath, calcify, 'one-sided')).toBeUndefined();
  });

  it('one at a time is only said of a card that takes one', () => {
    // Real texts: each can take several permanents, so only the wipe lost or gained is named.
    const decimate = card(
      'Decimate',
      'Sorcery',
      4,
      "Destroy target artifact, target creature, target enchantment, and target land. (You can't cast this spell unless you have legal choices for all its targets.)",
      { tags: tags(TAG.spot) },
    );
    const casualties = card(
      'Casualties of War',
      'Sorcery',
      6,
      'Choose one or more —\n• Destroy target artifact.\n• Destroy target creature.\n• Destroy target enchantment.\n• Destroy target land.\n• Destroy target planeswalker.',
      { tags: tags(TAG.spot) },
    );
    const titan = card(
      'Inferno Titan',
      'Creature — Giant',
      6,
      '{R}: This creature gets +1/+0 until end of turn.\nWhenever this creature enters or attacks, it deals 3 damage divided as you choose among one, two, or three targets.',
      { tags: tags(TAG.spot) },
    );
    const dust = card(
      'Return to Dust',
      'Instant',
      4,
      'Exile target artifact or enchantment. If you cast this spell during your main phase, you may exile up to one other target artifact or enchantment.',
      { tags: tags(TAG.spot) },
    );
    const ulamog = card(
      'Ulamog, the Infinite Gyre',
      'Legendary Creature — Eldrazi',
      11,
      'When you cast this spell, destroy target permanent.\nIndestructible\nAnnihilator 4 (Whenever this creature attacks, defending player sacrifices four permanents of their choice.)',
      { tags: tags(TAG.spot) },
    );
    for (const several of [decimate, casualties, titan, dust, ulamog]) {
      expect(find(wrath, several, 'wipe')?.text ?? '').not.toContain('one thing');
      expect(find(several, wrath, 'wipe')?.text ?? '').not.toContain('one thing');
    }
    expect(find(wrath, decimate, 'wipe')?.text ?? "You lose Wrath of God's board wipe.").toBe("You lose Wrath of God's board wipe.");
    expect(find(casualties, wrath, 'wipe')?.text ?? 'You gain a board wipe.').toBe('You gain a board wipe.');
    expect(find(wrath, beast, 'wipe')?.text).toBe('Beast Within removes one thing at a time. Wrath of God is a board wipe.');
    // A long name gives way to a pronoun, so the line stays short.
    expect(find(wrath, chupacabra, 'wipe')?.text).toBe('This one removes one thing at a time. Wrath of God is a board wipe.');
  });

  it('a wipe by its tag alone, with no mass wording, is not said to clear the board', () => {
    const liliana = card(
      'Liliana of the Veil',
      'Legendary Planeswalker — Liliana',
      3,
      '+1: Each player discards a card.\n−2: Target player sacrifices a creature.\n−6: Separate all permanents target player controls into two piles. That player sacrifices all permanents in the pile of their choice.',
      { tags: tags(TAG.sweeper, TAG.removal) },
    );
    for (const other of [murder, counterspell]) {
      expect(find(other, liliana, 'wipe')).toBeUndefined();
      expect(find(liliana, other, 'wipe')).toBeUndefined();
    }
    expect(find(wrath, liliana, 'wipe')).toMatchObject({ evidence: 'attributed', text: 'Wrath of God is a board wipe.' });
    // With no text to read, the tag alone says nothing about which kind it is.
    expect(find(unread(murder), unread(liliana), 'wipe')).toBeUndefined();
    expect(find(unread(murder), unread(wrath), 'wipe')).toBeUndefined();
  });

  it('names team protection whatever the other card does', () => {
    const spirit = card(
      'Selfless Spirit',
      'Creature — Spirit Cleric',
      2,
      'Flying\nSacrifice this creature: Creatures you control gain indestructible until end of turn.',
      {
        keywords: ['Flying'],
      },
    );
    expect(find(wrath, spirit, 'team-protection')).toMatchObject({
      kind: 'gain',
      evidence: 'attributed',
      text: 'Selfless Spirit can protect your whole team.',
    });
    expect(find(spirit, wrath, 'team-protection')?.kind).toBe('lose');
    expect(find(murder, wrath, 'team-protection')).toBeUndefined();
  });

  it('wipe against targeted removal', () => {
    expect(find(wrath, murder, 'wipe')).toMatchObject({
      text: 'Murder removes one thing at a time. Wrath of God is a board wipe.',
      kind: 'lose',
      evidence: 'verified',
    });
    expect(find(murder, wrath, 'wipe')?.text).toBe('Wrath of God is a board wipe. Murder removes one thing at a time.');
    // Thirteen damage is not called a board wipe, nor proof against one: its own sentence tells the two apart.
    expect(find(wrath, act, 'wipe')).toBeUndefined();
    expect(find(wrath, act, 'sweep')?.text).toBe('Blasphemous Act deals 13 damage to each creature.');
  });

  it('a wipe worded without "all" or "each" is not proven to be targeted', () => {
    const duneblast = card('Duneblast', 'Sorcery', 7, 'Choose up to one creature. Destroy the rest.');
    expect(find(wrath, duneblast, 'wipe')?.evidence).toBe('attributed');
  });

  it('exile against destroy', () => {
    expect(find(murder, swords, 'exile')).toMatchObject({
      text: 'Swords to Plowshares exiles instead of destroying.',
      kind: 'gain',
      evidence: 'verified',
    });
    expect(find(swords, murder, 'exile')).toMatchObject({ text: 'Murder destroys instead of exiling.', kind: 'lose' });
    expect(find(murder, beast, 'exile')).toBeUndefined();
    expect(find(swords, counterspell, 'exile')).toBeUndefined();
    // Airbend exiles without the word.
    const lesson = card('Airbending Lesson', 'Instant', 3, 'Airbend target nonland permanent.\nDraw a card.', { tags: tags(TAG.spot) });
    expect(find(swords, lesson, 'exile')?.evidence).toBe('attributed');
  });

  it('a flicker is not removal, and a card that also destroys is not an exile card', () => {
    const flicker = card(
      'Flickerwisp',
      'Creature — Elemental',
      3,
      "When this creature enters, exile another target permanent. Return that card to the battlefield under its owner's control at the beginning of the next end step.",
    );
    expect(find(murder, flicker, 'exile')).toBeUndefined();
    expect(find(murder, flicker, 'targets-gain')).toBeUndefined();
    const both = card('Crush Contraband', 'Instant', 4, 'Choose one or both —\n• Exile target artifact.\n• Destroy target enchantment.', {
      tags: tags(TAG.spot),
    });
    expect(find(murder, both, 'exile')).toBeUndefined();
  });

  it('exile that gives the card back is not called exile', () => {
    const hunter = card(
      'Fiend Hunter',
      'Creature — Human Cleric',
      3,
      "When this creature enters, you may exile another target creature.\nWhen this creature leaves the battlefield, return the exiled card to the battlefield under its owner's control.",
      { tags: tags(TAG.spot) },
    );
    const ring = card(
      'Banishing Light',
      'Enchantment',
      3,
      'When this enchantment enters, exile target nonland permanent an opponent controls until this enchantment leaves the battlefield.',
      { tags: tags(TAG.spot) },
    );
    const serenity = card(
      'Angel of Serenity',
      'Creature — Angel',
      7,
      "Flying\nWhen this creature enters, you may exile up to three other target creatures from the battlefield and/or creature cards from graveyards.\nWhen this creature leaves the battlefield, return the exiled cards to their owners' hands.",
      { tags: tags(TAG.spot) },
    );
    for (const lent of [hunter, ring, serenity]) {
      expect(find(murder, lent, 'exile')).toBeUndefined();
      expect(find(lent, murder, 'exile')).toBeUndefined();
      expect(find(swords, lent, 'exile')).toMatchObject({ evidence: 'attributed', text: 'Swords to Plowshares exiles what it removes.' });
    }
  });

  const shatter = card('Shatter', 'Instant', 2, 'Destroy target artifact.', { tags: tags(TAG.spot) });
  const unmaking = card('Anguished Unmaking', 'Instant', 3, 'Exile target nonland permanent. You lose 3 life.', { tags: tags(TAG.spot) });
  const farewell = card(
    'Farewell',
    'Sorcery',
    6,
    'Choose one or more —\n• Exile all artifacts.\n• Exile all creatures.\n• Exile all enchantments.\n• Exile all graveyards.',
    { tags: tags(TAG.sweeper) },
  );

  it('says what each card removes, never what one cannot: an artifact creature is both', () => {
    // Shatter does destroy an artifact creature, so nothing says it can't remove creatures.
    expect(compareSentences(murder, shatter).filter((s) => s.key.startsWith('targets'))).toEqual([
      { key: 'targets', text: 'Shatter removes artifacts. Murder removes creatures.', kind: 'fact', evidence: 'verified' },
    ]);
    expect(find(shatter, murder, 'targets')?.text).toBe('Murder removes creatures. Shatter removes artifacts.');
    for (const [out, into] of [
      [murder, shatter],
      [shatter, murder],
      [beast, claim],
      [farewell, murder],
    ] as const) {
      for (const text of texts(out, into)) expect(text).not.toMatch(/can't remove/i);
    }
    // "Artifact creature" is a kind of creature, not every artifact.
    const molten = card('Hearth Charm', 'Instant', 1, 'Destroy target artifact creature.', { tags: tags(TAG.spot) });
    expect(find(murder, molten, 'targets')).toBeUndefined();
    expect(find(murder, molten, 'targets-gain')).toBeUndefined();
    expect(find(shatter, molten, 'targets')?.text).toBe('Hearth Charm can remove creatures. Shatter can remove artifacts.');
  });

  it('lists what each removes only when the lists are the whole of it', () => {
    const abrade = card('Abrade', 'Instant', 2, 'Choose one —\n• Abrade deals 3 damage to target creature.\n• Destroy target artifact.', {
      tags: tags(TAG.spot),
    });
    const mortify = card('Mortify', 'Instant', 3, 'Destroy target creature or enchantment.', { tags: tags(TAG.spot) });
    // Abrade burns creatures too, so "Abrade removes artifacts" would leave that out.
    expect(find(abrade, mortify, 'targets')).toEqual({
      key: 'targets',
      text: 'Mortify can remove creatures and enchantments. Abrade can remove artifacts.',
      kind: 'fact',
      evidence: 'attributed',
    });
  });

  it('names the other card’s types while they are three or fewer', () => {
    expect(find(murder, farewell, 'targets-gain')).toEqual({
      key: 'targets-gain',
      text: 'Farewell removes artifacts, creatures and enchantments. Murder removes only creatures.',
      kind: 'gain',
      evidence: 'verified',
    });
    expect(find(farewell, murder, 'targets-lose')).toEqual({
      key: 'targets-lose',
      text: 'Murder removes only creatures. Farewell removes artifacts, creatures and enchantments.',
      kind: 'lose',
      evidence: 'verified',
    });
    expect(find(murder, beast, 'targets-gain')?.text).toBe('Beast Within removes more kinds of permanents. Murder removes only creatures.');
    expect(find(beast, claim, 'targets-lose')?.text).toBe(
      "Nature's Claim removes only artifacts and enchantments. Beast Within removes more kinds of permanents.",
    );
    // Four types against five: neither list fits.
    expect(find(unmaking, beast, 'targets-gain')).toMatchObject({
      text: 'Beast Within removes more kinds of permanents than Anguished Unmaking.',
      evidence: 'verified',
    });
    expect(find(beast, unmaking, 'targets-lose')?.text).toBe('This one removes fewer kinds of permanents than Beast Within.');
    expect(find(beast, rift, 'targets-lose')).toBeUndefined();
    expect(find(beast, claim, 'targets-gain')).toBeUndefined();
    expect(find(murder, swords, 'targets-gain')).toBeUndefined();
    // Both reach creatures, though one says "nonblack".
    const snuff = card('Snuff Out', 'Instant', 4, "Destroy target nonblack creature. It can't be regenerated.");
    expect(find(murder, snuff, 'targets-lose')).toBeUndefined();
  });

  it('says "only" of a card just when nothing in its text could reach further', () => {
    const harvest = card('Treasure Harvest', 'Instant', 3, 'Destroy target creature. Create a Treasure token.', { tags: tags(TAG.spot) });
    expect(find(harvest, beast, 'targets-gain')).toMatchObject({
      text: 'Beast Within can remove artifacts, enchantments, planeswalkers and lands.',
      evidence: 'attributed',
    });
  });

  it('claims no land for a removal limited to colours or a mana value, nor any type chosen elsewhere', () => {
    const despark = card('Despark', 'Instant', 2, 'Exile target permanent with mana value 4 or greater.', { tags: tags(TAG.spot) });
    const ugin = card(
      'Ugin, the Spirit Dragon',
      'Legendary Planeswalker — Ugin',
      8,
      "−X: Exile each permanent with mana value X or less that's one or more colors.",
    );
    const season = card(
      'Season of Gathering',
      'Sorcery',
      6,
      '{P}{P} — Choose artifact or enchantment. Destroy all permanents of the chosen type.',
      { tags: tags(TAG.sweeper) },
    );
    for (const limited of [despark, ugin]) {
      expect(find(murder, limited, 'targets-gain')).toBeDefined();
      // Beast Within reaches the one type more, the land, which the other's text can't be proven to miss.
      expect(find(limited, beast, 'targets-gain')?.text).toBe('Beast Within can remove lands.');
    }
    expect(find(murder, season, 'targets-gain')).toBeUndefined();
    expect(find(wrath, season, 'targets-gain')).toBeUndefined();
  });

  it('instant speed', () => {
    expect(find(wrath, rift, 'instant')).toMatchObject({
      text: 'Cyclonic Rift can be cast at instant speed, unlike Wrath of God.',
      evidence: 'verified',
    });
    expect(find(murder, chupacabra, 'instant')).toMatchObject({
      text: 'Ravenous Chupacabra is cast at sorcery speed, unlike Murder.',
      kind: 'lose',
    });
    expect(find(murder, swords, 'instant')).toBeUndefined();
    // Lands aren't cast, so speed isn't compared.
    expect(find(murder, tower, 'instant')).toBeUndefined();
    const hellkite = card(
      'Blast-Furnace Hellkite',
      'Artifact Creature — Dragon',
      9,
      'Artifact offering (You may cast this spell as though it had flash.)',
    );
    expect(find(murder, hellkite, 'instant')?.evidence).toBe('attributed');
    // Cast slowly, but it works whenever its player likes: calling it sorcery speed would mislead.
    const resonator = card(
      'Strionic Resonator',
      'Artifact',
      2,
      '{2}, {T}: Copy target triggered ability you control. You may choose new targets for the copy.',
    );
    expect(find(murder, resonator, 'instant')).toBeUndefined();
  });

  it('cost reduction: keywords count, Phyrexian mana proves nothing', () => {
    const convoke = card(
      'Scatter the Seeds',
      'Instant',
      5,
      'Convoke (Your creatures can help cast this spell.)\nCreate three 1/1 green Saproling creature tokens.',
      {
        keywords: ['Convoke'],
      },
    );
    expect(find(divination, convoke, 'cost-reduction')?.text).toBe('You gain convoke, a cost reduction.');
    const probe = card(
      'Gitaxian Probe',
      'Sorcery',
      1,
      "({U/P} can be paid with either {U} or 2 life.)\nLook at target player's hand.\nDraw a card.",
    );
    expect(find(act, probe, 'cost-reduction')?.evidence).toBe('attributed');
  });

  it('alternative cost is only ever attributed', () => {
    expect(find(counterspell, force, 'alternative-cost')).toEqual({
      key: 'alternative-cost',
      text: 'Force of Will has another way to pay its cost.',
      kind: 'gain',
      evidence: 'attributed',
    });
    expect(find(counterspell, divination, 'alternative-cost')).toBeUndefined();
  });

  it('repeatable: the tag and a repeating line of text', () => {
    expect(find(divination, arena, 'repeatable-draw')).toMatchObject({
      text: 'Phyrexian Arena can draw cards more than once.',
      evidence: 'attributed',
    });
    expect(find(murder, paladin, 'repeatable-removal')?.text).toBe('Northern Paladin can remove things more than once.');
    expect(find(divination, { ...arena, tags: [] }, 'repeatable-draw')).toBeUndefined();
    expect(find(murder, chupacabra, 'repeatable-removal')).toBeUndefined();
    // Damage that can only reach a player removes nothing.
    const urabrask = card(
      'Urabrask',
      'Legendary Creature — Phyrexian Praetor',
      4,
      'First strike\nWhenever you cast an instant or sorcery spell, Urabrask deals 1 damage to target opponent. Add {R}.',
      { tags: tags(TAG.repeatableRemoval) },
    );
    const pinger = (aim: string) => ({ ...urabrask, text: `{T}: This creature deals 1 damage to ${aim}.` });
    expect(find(murder, urabrask, 'repeatable-removal')).toBeUndefined();
    expect(find(murder, pinger('target player'), 'repeatable-removal')).toBeUndefined();
    expect(find(murder, pinger('target player or planeswalker'), 'repeatable-removal')).toBeDefined();
    expect(find(murder, pinger('any target'), 'repeatable-removal')).toBeDefined();
  });

  it('lasting mana against one-time mana', () => {
    expect(find(solRing, ritual, 'mana')).toMatchObject({
      text: 'Dark Ritual only adds mana once. Sol Ring keeps giving it.',
      kind: 'lose',
    });
    expect(find(ritual, elves, 'mana')?.text).toBe('Llanowar Elves keeps giving mana. Dark Ritual only adds it once.');
    expect(find(solRing, elves, 'mana')).toBeUndefined();
    // The mana belongs to the tokens, not to the spell.
    const invasion = card(
      'Skittering Invasion',
      'Sorcery',
      7,
      'Create five 0/1 colorless Eldrazi Spawn creature tokens. They have "Sacrifice this token: Add {C}."',
    );
    expect(find(solRing, invasion, 'mana')).toBeUndefined();
  });

  it('cards drawn against cards lent', () => {
    expect(find(divination, lightUp, 'card-access')).toMatchObject({
      text: 'This one only lends you cards for a while. Divination draws them.',
      kind: 'lose',
    });
    expect(find(lightUp, divination, 'card-access')?.text).toBe('Divination draws cards you keep. Light Up the Stage only lends them.');
    expect(find(divination, arena, 'card-access')).toBeUndefined();
  });

  it('graveyard recursion', () => {
    expect(find(witness, chupacabra, 'recursion')?.text).toBe("You lose Eternal Witness' way to get cards back.");
    expect(find(chupacabra, witness, 'recursion')?.text).toBe(
      'Eternal Witness gets cards back from a graveyard, unlike Ravenous Chupacabra.',
    );
    expect(find(chupacabra, witness, 'recursion')).toMatchObject({ kind: 'gain', evidence: 'verified' });
    expect(find(chupacabra, murder, 'recursion')).toBeUndefined();
  });

  it('one protected against the whole team', () => {
    expect(find(intervention, safekeeping, 'protection')).toMatchObject({
      text: 'This one only protects one. Heroic Intervention covers your whole team.',
      kind: 'lose',
    });
    expect(find(safekeeping, intervention, 'protection')?.kind).toBe('gain');
    expect(find(safekeeping, murder, 'protection')).toBeUndefined();
  });

  it("can't be countered", () => {
    expect(find(murder, decay, 'uncounterable')).toMatchObject({
      text: "Abrupt Decay can't be countered, unlike Murder.",
      evidence: 'verified',
    });
    expect(find(decay, murder, 'uncounterable')?.text).toBe("Murder can be countered. Abrupt Decay can't be.");
    expect(find(murder, swords, 'uncounterable')).toBeUndefined();
  });

  it('cascade', () => {
    expect(find(counterspell, braid, 'cascade')?.text).toBe('You gain cascade.');
    expect(find(braid, tempest, 'cascade')).toMatchObject({
      text: 'Call Forth the Tempest cascades twice, not once like Bloodbraid Elf.',
      kind: 'gain',
    });
    const granter = card('Maelstrom Nexus', 'Enchantment', 5, 'The first spell you cast each turn has cascade.');
    expect(find(counterspell, granter, 'cascade')).toBeUndefined();
    expect(find(braid, granter, 'cascade')?.evidence).toBe('attributed');
  });

  it('enters tapped is a drawback', () => {
    expect(find(tower, temple, 'enters-tapped')).toMatchObject({
      text: 'Temple of Silence enters tapped, unlike Command Tower.',
      kind: 'lose',
      evidence: 'verified',
    });
    expect(find(temple, tower, 'enters-tapped')).toMatchObject({
      text: "Command Tower doesn't enter tapped, unlike Temple of Silence.",
      kind: 'gain',
    });
    const shire = card('The Shire', 'Legendary Land', 0, 'The Shire enters tapped unless you control a legendary creature.\n{T}: Add {G}.');
    expect(find(tower, shire, 'enters-tapped')).toBeUndefined();
  });

  it('enters tapped is compared between lands, or between cards that tap for mana', () => {
    const diamond = card('Fire Diamond', 'Artifact', 2, 'This artifact enters tapped.\n{T}: Add {R}.');
    expect(find(solRing, diamond, 'enters-tapped')?.text).toBe('Fire Diamond enters tapped, unlike Sol Ring.');
    expect(find(tower, diamond, 'enters-tapped')).toBeDefined();
    const forest = card('Forest', 'Basic Land — Forest', 0, '({T}: Add {G}.)');
    expect(find(forest, diamond, 'enters-tapped')).toBeDefined();
    const myr = card('Tapped Creature', 'Creature — Construct', 2, 'This creature enters tapped.');
    expect(find(chupacabra, myr, 'enters-tapped')).toBeUndefined();
    expect(find(solRing, myr, 'enters-tapped')).toBeUndefined();
  });

  it('keeps a card name that is also a rules word', () => {
    const exile = card('Exile', 'Instant', 3, 'Exile target nonwhite attacking creature. You gain life equal to its toughness.');
    expect(find(murder, exile, 'exile')?.text).toBe('Exile exiles instead of destroying.');
  });
});

describe('plain facts', () => {
  it('states type, mana value and body when the table has nothing', () => {
    expect(compareSentences(elves, witness).filter((s) => s.kind === 'fact')).toEqual([]);
    const bear = card('Grizzly Bears', 'Creature — Bear', 2, '', { power: '2', toughness: '2' });
    const giant = card('Hill Giant', 'Creature — Giant', 4, '', { power: '3', toughness: '3' });
    expect(texts(bear, giant)).toEqual([
      'Both are creatures.',
      'It has mana value 4; Grizzly Bears has 2.',
      'It has a 3/3 body; Grizzly Bears has 2/2.',
    ]);
  });

  it('says nothing of two lands with nothing to compare', () => {
    const forest = card('Forest', 'Basic Land — Forest', 0, '({T}: Add {G}.)');
    expect(texts(forest, tower)).toEqual([]);
  });

  it('names types that differ', () => {
    expect(find(unread(divination), unread(spyglass), 'type')?.text).toBe("It's an artifact; Divination is a sorcery.");
  });
});

describe('shownSentences', () => {
  const s = (key: string, kind: Sentence['kind']): Sentence => ({ key, kind, text: key, evidence: 'verified' });

  it('shows the first few in order', () => {
    const all = [s('a', 'gain'), s('b', 'gain'), s('c', 'gain'), s('d', 'gain')];
    expect(shownSentences(all).map((x) => x.key)).toEqual(['a', 'b', 'c']);
    expect(shownSentences(all)).toHaveLength(MAX_SENTENCES_SHOWN);
  });

  it('drops no disadvantage to make room for an advantage', () => {
    const all = [s('a', 'gain'), s('b', 'gain'), s('c', 'gain'), s('d', 'lose'), s('e', 'lose')];
    expect(shownSentences(all).map((x) => x.key)).toEqual(['a', 'd', 'e']);
  });
});

describe('a board wipe is what Deck impact counts', () => {
  const electrickery = card(
    'Electrickery',
    'Instant',
    1,
    "Electrickery deals 1 damage to target creature you don't control.\nOverload {1}{R}",
    { keywords: ['Overload'] },
  );
  const sweep = card('Fiery Cannonade', 'Instant', 3, "Fiery Cannonade deals 1 damage to each creature you don't control.");
  const liliana = card(
    'Liliana of the Veil',
    'Legendary Planeswalker — Liliana',
    3,
    '−6: Separate all permanents target player controls into two piles. That player sacrifices all permanents in the pile of their choice.',
    { tags: tags(TAG.sweeper) },
  );

  it('never calls a card a wipe on its text alone', () => {
    for (const untagged of [electrickery, sweep]) {
      for (const other of [murder, counterspell, divination]) {
        for (const text of [...texts(other, untagged), ...texts(untagged, other)]) expect(text).not.toMatch(/board wipe/);
      }
      // Beside a tagged wipe only that one is named, and nothing is said to be lost.
      expect(find(wrath, untagged, 'wipe')).toMatchObject({ evidence: 'attributed', text: 'Wrath of God is a board wipe.' });
    }
  });

  it('claims nothing is lost while the other card has no tags loaded', () => {
    expect(find(wrath, { ...murder, tags: null }, 'wipe')).toMatchObject({ evidence: 'attributed', text: 'Wrath of God is a board wipe.' });
  });

  it('agrees with the coverage count for every pair of real cards', () => {
    const cards = [wrath, act, tempest, rift, murder, swords, beast, counterspell, solRing, electrickery, sweep, liliana];
    const idOf = (c: SentenceCard) => (cards.indexOf(c) + 1) as CardId;
    const tagsOf = (id: CardId) => cards[id - 1]?.tags;
    const sweeperOf = (id: CardId) => classifySweeper(cards[id - 1]!);
    const isCounted = (c: SentenceCard) => coverageCounts([{ cardId: idOf(c), quantity: 1 }], tagsOf, sweeperOf)?.kinds?.counts.broad === 1;
    let said = 0;
    for (const out of cards) {
      for (const into of cards.filter((c) => c !== out)) {
        const sentence = find(out, into, 'wipe');
        if (!sentence) continue;
        said++;
        const changes = coverageChanges([{ cardId: idOf(out), quantity: 1 }], [], idOf(out), idOf(into), tagsOf, sweeperOf);
        const wipes = changes?.find((c) => c.key === 'broad');
        // The card a gain or loss is about is counted, and when the other is verified without it the count moves.
        expect(isCounted(sentence.kind === 'gain' ? into : out), `${out.name} -> ${into.name}`).toBe(true);
        if (sentence.evidence === 'verified') {
          expect(Math.sign((wipes?.to ?? 0) - (wipes?.from ?? 0)), `${out.name} -> ${into.name}`).toBe(sentence.kind === 'gain' ? 1 : -1);
        }
      }
    }
    expect(said).toBeGreaterThan(0);
  });
});

describe('mass removal told by its kind', () => {
  const farewell = card(
    'Farewell',
    'Sorcery',
    6,
    'Choose one or more —\n• Exile all artifacts.\n• Exile all creatures.\n• Exile all enchantments.\n• Exile all graveyards.',
    { tags: tags(TAG.sweeper) },
  );
  const austere = card(
    'Austere Command',
    'Sorcery',
    6,
    'Choose two —\n• Destroy all artifacts.\n• Destroy all enchantments.\n• Destroy all creatures with mana value 3 or less.\n• Destroy all creatures with mana value 4 or greater.',
    { tags: tags(TAG.sweeper) },
  );
  const wail = card(
    'Wail of the Nim',
    'Instant',
    3,
    'Choose one —\n• Regenerate each creature you control.\n• Wail of the Nim deals 1 damage to each creature and each player.\nEntwine {B}',
    { keywords: ['Entwine'], tags: tags(TAG.sweeper) },
  );

  it('says of Austere Command in place of Farewell what it can spare and what goes', () => {
    expect(texts(farewell, austere)).toEqual([
      'Austere Command can spare creatures by mana value.',
      'Farewell can also exile graveyards.',
      'Austere Command destroys instead of exiling.',
    ]);
    expect(shownSentences(compareSentences(farewell, austere)).map((s) => s.key)).toEqual(['spares', 'graveyards', 'exile']);
  });

  it('says it the other way round', () => {
    expect(texts(austere, farewell)).toEqual([
      'Austere Command can spare creatures by mana value.',
      'Farewell can also exile graveyards.',
      'Farewell exiles instead of destroying.',
    ]);
    expect(shownSentences(compareSentences(austere, farewell)).map((s) => s.key)).toEqual(['spares', 'graveyards', 'exile']);
  });

  it('says what a sweep of one kind takes', () => {
    const only = (name: string, text: string) => find(wrath, card(name, 'Sorcery', 2, text, { tags: tags(TAG.sweeper) }), 'left')?.text;
    expect(only("Martyr's Cry", 'Exile all white creatures. For each creature exiled this way, its controller draws a card.')).toBe(
      "Martyr's Cry only exiles white creatures.",
    );
    expect(only('Citywide Bust', 'Destroy all creatures with toughness 4 or greater.')).toBe(
      'Citywide Bust only destroys creatures with toughness 4 or greater.',
    );
    expect(only('Engineered Example', 'Choose a number. Destroy all creatures with that mana value.')).toBeUndefined();
  });

  it('claims no extra zone over a card whose text is not in', () => {
    expect(find(unread(austere), farewell, 'graveyards')?.evidence).toBe('attributed');
  });

  it('tells one damage as one damage, never as a board wipe', () => {
    expect(texts(wrath, wail)).toContain('Wail of the Nim can deal 1 damage to each creature.');
    for (const other of [wrath, murder, act]) {
      for (const text of [...texts(other, wail), ...texts(wail, other)]) expect(text).not.toMatch(/Wail[^.]*board wipe/);
    }
    expect(find(act, wail, 'sweep')?.text).toBe('Wail of the Nim can deal 1 damage; Blasphemous Act deals 13.');
    expect(find(murder, act, 'sweep')).toMatchObject({ kind: 'gain', text: 'Blasphemous Act deals 13 damage to each creature.' });
    expect(find(act, murder, 'sweep-out')).toMatchObject({ kind: 'lose' });
  });

  it('says nothing of a sweep the text narrows', () => {
    const breath = card('Breath Weapon', 'Instant', 3, 'Breath Weapon deals 2 damage to each non-Dragon creature.', {
      tags: tags(TAG.sweeper),
    });
    expect(find(murder, breath, 'sweep')).toBeUndefined();
  });
});

describe('a sweep that leaves some creatures out, beside a board wipe', () => {
  const swept = (name: string, manaValue: number, text: string) => card(name, 'Sorcery', manaValue, text, { tags: tags(TAG.sweeper) });
  const crux = swept('Crux of Fate', 5, 'Choose one —\n• Destroy all Dragon creatures.\n• Destroy all non-Dragon creatures.');
  const extinction = swept('Organic Extinction', 10, 'Destroy all nonartifact creatures.');
  const reckoning = swept('Hour of Reckoning', 7, 'Destroy all nontoken creatures.');
  const cannonade = swept('Fiery Cannonade', 3, 'Fiery Cannonade deals 2 damage to each non-Pirate creature.');

  it('says which creatures each takes or leaves', () => {
    expect(texts(wrath, crux)).toContain('Crux of Fate destroys only Dragon or only non-Dragon creatures.');
    expect(texts(wrath, extinction)).toEqual(
      expect.arrayContaining(['Wrath of God is a board wipe.', 'Organic Extinction spares artifact creatures.']),
    );
    expect(texts(wrath, reckoning)).toEqual(
      expect.arrayContaining(['Wrath of God is a board wipe.', 'Hour of Reckoning spares creature tokens.']),
    );
    expect(texts(extinction, wrath)).toContain('Organic Extinction spares artifact creatures.');
  });

  it('keeps the number beside what a damage-based one leaves', () => {
    expect(texts(wrath, cannonade)).toContain('Fiery Cannonade deals 2 damage and spares Pirate creatures.');
  });

  it('calls none of them a board wipe', () => {
    for (const other of [crux, extinction, reckoning, cannonade]) {
      for (const text of [...texts(wrath, other), ...texts(other, wrath)])
        expect(text).not.toMatch(/(Crux|Organic|Hour|Fiery)[^.]*board wipe/);
    }
  });
});

describe('sentenceText', () => {
  it('reads nothing into a face that did not come', () => {
    const boil = card('Sundering Eruption // Volcanic Fissure', 'Sorcery // Land', 3, null);
    const one = { oracleText: null, faces: [{ typeLine: 'Sorcery', oracleText: 'Destroy target land.' }] };
    const text = sentenceText(boil, one);
    expect(text).toBeNull();
    expect(sentenceText({ ...boil, typeLine: 'Sorcery' }, one)).toBeNull();
    expect(texts(act, { ...boil, text }).join(' ')).not.toMatch(/You lose/);
  });

  const bear = { typeLine: 'Creature — Bear', keywords: [] as string[], tags: [] as TagRef[] | null };
  const rules = (oracleText: string | null, faces: RulesSource['faces'] = null): RulesSource => ({ oracleText, faces });
  const face = (oracleText: string | null | undefined, typeLine = 'Creature — Human') => ({ typeLine, oracleText });

  it('reads the text as it is', () => {
    expect(sentenceText(bear, rules('Trample'))).toBe('Trample');
  });

  it('gives an empty text only to a card that is printed blank', () => {
    expect(sentenceText(bear, rules(null))).toBe('');
    expect(sentenceText(bear, rules(''))).toBe('');
  });

  it('takes missing text as not loaded for a card that should have some', () => {
    expect(sentenceText({ ...bear, typeLine: 'Instant' }, rules(null))).toBeNull();
    expect(sentenceText({ ...bear, keywords: ['Flying'] }, rules(null))).toBeNull();
    expect(sentenceText({ ...bear, tags: tags(TAG.spot) }, rules(null))).toBeNull();
    expect(sentenceText({ ...bear, tags: null }, rules(null))).toBeNull();
  });

  it('has nothing to read when the rules request found nothing', () => {
    expect(sentenceText(bear, null)).toBeNull();
    expect(sentenceText(bear, undefined)).toBeNull();
  });

  it('joins both faces of a card that has them', () => {
    expect(sentenceText(bear, rules(null, [face('Flying'), face('Draw a card.', 'Sorcery — Adventure')]))).toBe('Flying\nDraw a card.');
  });

  it('needs every face', () => {
    expect(sentenceText(bear, rules('Flying', [face('Flying'), face(undefined)]))).toBeNull();
    expect(sentenceText(bear, rules('Flying', [face('Flying'), face(null)]))).toBeNull();
    // A blank spell face is a missing one.
    expect(sentenceText(bear, rules(null, [face('Flying'), face('', 'Sorcery — Adventure')]))).toBeNull();
  });

  it('believes a blank creature face beside a printed one, when the printed one accounts for the keywords', () => {
    const adventure = [face(''), face('Create a Food token.', 'Sorcery — Adventure')];
    expect(sentenceText(bear, rules(null, adventure))).toBe('\nCreate a Food token.');
    expect(sentenceText({ ...bear, keywords: ['Food'], tags: tags(TAG.spot) }, rules(null, adventure))).toBe('\nCreate a Food token.');
    expect(sentenceText({ ...bear, keywords: ['Flying'] }, rules(null, adventure))).toBeNull();
    expect(sentenceText(bear, rules(null, [face(''), face('')]))).toBe('');
    expect(sentenceText({ ...bear, tags: tags(TAG.spot) }, rules(null, [face(''), face('')]))).toBeNull();
  });
});
