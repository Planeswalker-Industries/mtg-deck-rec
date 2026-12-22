import { describe, expect, it } from 'vitest';
import type { TagRef } from '../contract/cards';
import type { TagId } from '../contract/ids';
import { compareSentences, MAX_SENTENCES_SHOWN, shownSentences, type Sentence, type SentenceCard } from './sentences';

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
      { key: 'one-sided', text: 'Spares your creatures, unlike Blasphemous Act.', kind: 'gain', evidence: 'verified' },
      { key: 'cost-reduction', text: "You lose Blasphemous Act's cost reduction.", kind: 'lose', evidence: 'verified' },
      { key: 'cascade', text: 'Cascades twice when you cast it.', kind: 'gain', evidence: 'verified' },
    ]);
  });

  it('never calls the lower mana value cheaper', () => {
    for (const s of [...texts(act, tempest), ...texts(tempest, act)]) expect(s).not.toMatch(/cheap/i);
  });

  it('reads the other way round', () => {
    expect(texts(tempest, act)).toEqual([
      'Blasphemous Act hits your creatures too, unlike Call Forth the Tempest.',
      'Can cost less for each creature on the battlefield.',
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
    // Untagged but its text wipes: still a wipe. Untagged and no text: no claim that it isn't one.
    expect(find(wrath, { ...tempest, tags: [] }, 'wipe')).toBeUndefined();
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
    expect(all.filter((s) => s.key === 'wipe')).toHaveLength(1);
    expect(new Set(all.map((s) => s.key)).size).toBe(all.length);
  });
});

describe('properties', () => {
  it('one-sided: needs printed proof on both sides', () => {
    expect(find(wrath, rift, 'one-sided')).toMatchObject({
      text: 'Spares your side, unlike Wrath of God.',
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
    expect(find(wrath, beast, 'wipe')?.text).toBe('Removes one thing at a time, where Wrath of God is a board wipe.');
    expect(find(wrath, chupacabra, 'wipe')?.text).toBe('Removes one thing at a time, where Wrath of God is a board wipe.');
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
    // With no text to read, the tag is still the word on it.
    expect(find(unread(murder), unread(liliana), 'wipe')?.text).toBe('Liliana of the Veil is a board wipe.');
  });

  it('wipe against targeted removal', () => {
    expect(find(wrath, murder, 'wipe')).toMatchObject({
      text: 'Removes one thing at a time, where Wrath of God is a board wipe.',
      kind: 'lose',
      evidence: 'verified',
    });
    expect(find(murder, wrath, 'wipe')?.text).toBe('A board wipe, where Murder removes one thing at a time.');
    expect(find(wrath, act, 'wipe')).toBeUndefined();
  });

  it('a wipe worded without "all" or "each" is not proven to be targeted', () => {
    const duneblast = card('Duneblast', 'Sorcery', 7, 'Choose up to one creature. Destroy the rest.');
    expect(find(wrath, duneblast, 'wipe')?.evidence).toBe('attributed');
  });

  it('exile against destroy', () => {
    expect(find(murder, swords, 'exile')).toMatchObject({ text: 'Exiles, where Murder destroys.', kind: 'gain', evidence: 'verified' });
    expect(find(swords, murder, 'exile')).toMatchObject({ text: 'Destroys, where Swords to Plowshares exiles.', kind: 'lose' });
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

  it('target types', () => {
    expect(find(murder, beast, 'targets-gain')?.text).toBe('Also removes artifacts, enchantments, planeswalkers and lands.');
    expect(find(beast, claim, 'targets-lose')?.text).toBe("Can't remove creatures, planeswalkers or lands.");
    expect(find(beast, rift, 'targets-lose')).toBeUndefined();
    // "Nonland permanent" is proof it can't remove lands.
    const unmaking = card('Anguished Unmaking', 'Instant', 3, 'Exile target nonland permanent. You lose 3 life.', { tags: tags(TAG.spot) });
    expect(find(unmaking, beast, 'targets-gain')).toMatchObject({
      text: 'Also removes lands, unlike Anguished Unmaking.',
      evidence: 'verified',
    });
    expect(find(beast, claim, 'targets-gain')).toBeUndefined();
    expect(find(murder, swords, 'targets-gain')).toBeUndefined();
    // Both reach creatures, though one says "nonblack".
    const snuff = card('Snuff Out', 'Instant', 4, "Destroy target nonblack creature. It can't be regenerated.");
    expect(find(murder, snuff, 'targets-lose')).toBeUndefined();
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
      expect(find(murder, limited, 'targets-gain')?.text).toContain('artifacts');
      expect(find(murder, limited, 'targets-gain')?.text).not.toContain('land');
    }
    expect(find(murder, season, 'targets-gain')).toBeUndefined();
    expect(find(wrath, season, 'targets-gain')).toBeUndefined();
  });

  it('instant speed', () => {
    expect(find(wrath, rift, 'instant')).toMatchObject({
      text: 'Instant speed, where Wrath of God is sorcery speed.',
      evidence: 'verified',
    });
    expect(find(murder, chupacabra, 'instant')).toMatchObject({ text: 'Sorcery speed, where Murder is instant speed.', kind: 'lose' });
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
    expect(find(solRing, ritual, 'mana')).toMatchObject({ text: 'Adds mana once, not turn after turn like Sol Ring.', kind: 'lose' });
    expect(find(ritual, elves, 'mana')?.text).toBe('Keeps giving mana, where Dark Ritual adds it once.');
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
      text: 'Lends cards for a short time; Divination draws them.',
      kind: 'lose',
    });
    expect(find(lightUp, divination, 'card-access')?.text).toBe("Draws cards you keep; Light Up the Stage's are only on loan.");
    expect(find(divination, arena, 'card-access')).toBeUndefined();
  });

  it('graveyard recursion', () => {
    expect(find(witness, chupacabra, 'recursion')?.text).toBe("You lose Eternal Witness' graveyard recursion.");
    expect(find(chupacabra, witness, 'recursion')).toMatchObject({ kind: 'gain', evidence: 'verified' });
    expect(find(chupacabra, murder, 'recursion')).toBeUndefined();
  });

  it('one protected against the whole team', () => {
    expect(find(intervention, safekeeping, 'protection')).toMatchObject({
      text: 'Protects just one, where Heroic Intervention covers your team.',
      kind: 'lose',
    });
    expect(find(safekeeping, intervention, 'protection')?.kind).toBe('gain');
    expect(find(safekeeping, murder, 'protection')).toBeUndefined();
  });

  it("can't be countered", () => {
    expect(find(murder, decay, 'uncounterable')).toMatchObject({ text: "Can't be countered, unlike Murder.", evidence: 'verified' });
    expect(find(decay, murder, 'uncounterable')?.text).toBe("Can be countered, where Abrupt Decay can't.");
    expect(find(murder, swords, 'uncounterable')).toBeUndefined();
  });

  it('cascade', () => {
    expect(find(counterspell, braid, 'cascade')?.text).toBe('You gain cascade.');
    expect(find(braid, tempest, 'cascade')).toMatchObject({ text: 'Cascades twice, not once like Bloodbraid Elf.', kind: 'gain' });
    const granter = card('Maelstrom Nexus', 'Enchantment', 5, 'The first spell you cast each turn has cascade.');
    expect(find(counterspell, granter, 'cascade')).toBeUndefined();
    expect(find(braid, granter, 'cascade')?.evidence).toBe('attributed');
  });

  it('enters tapped is a drawback', () => {
    expect(find(tower, temple, 'enters-tapped')).toMatchObject({
      text: 'Enters tapped, unlike Command Tower.',
      kind: 'lose',
      evidence: 'verified',
    });
    expect(find(temple, tower, 'enters-tapped')).toMatchObject({ text: "Doesn't enter tapped, unlike Temple of Silence.", kind: 'gain' });
    const shire = card('The Shire', 'Legendary Land', 0, 'The Shire enters tapped unless you control a legendary creature.\n{T}: Add {G}.');
    expect(find(tower, shire, 'enters-tapped')).toBeUndefined();
  });

  it('enters tapped is compared between lands, or between cards that tap for mana', () => {
    const diamond = card('Fire Diamond', 'Artifact', 2, 'This artifact enters tapped.\n{T}: Add {R}.');
    expect(find(solRing, diamond, 'enters-tapped')?.text).toBe('Enters tapped, unlike Sol Ring.');
    expect(find(tower, diamond, 'enters-tapped')).toBeDefined();
    const forest = card('Forest', 'Basic Land — Forest', 0, '({T}: Add {G}.)');
    expect(find(forest, diamond, 'enters-tapped')).toBeDefined();
    const myr = card('Tapped Creature', 'Creature — Construct', 2, 'This creature enters tapped.');
    expect(find(chupacabra, myr, 'enters-tapped')).toBeUndefined();
    expect(find(solRing, myr, 'enters-tapped')).toBeUndefined();
  });

  it('keeps a card name that is also a rules word', () => {
    const exile = card('Exile', 'Instant', 3, 'Exile target nonwhite attacking creature. You gain life equal to its toughness.');
    expect(find(murder, exile, 'exile')?.text).toBe('Exiles, where Murder destroys.');
  });
});

describe('plain facts', () => {
  it('states type, mana value and body when the table has nothing', () => {
    expect(compareSentences(elves, witness).filter((s) => s.kind === 'fact')).toEqual([]);
    const bear = card('Grizzly Bears', 'Creature — Bear', 2, '', { power: '2', toughness: '2' });
    const giant = card('Hill Giant', 'Creature — Giant', 4, '', { power: '3', toughness: '3' });
    expect(texts(bear, giant)).toEqual([
      'Both are creatures.',
      'Mana value 4, where Grizzly Bears has 2.',
      'A 3/3 body, where Grizzly Bears has 2/2.',
    ]);
  });

  it('says nothing of two lands with nothing to compare', () => {
    const forest = card('Forest', 'Basic Land — Forest', 0, '({T}: Add {G}.)');
    expect(texts(forest, tower)).toEqual([]);
  });

  it('names types that differ', () => {
    expect(find(unread(divination), unread(spyglass), 'type')?.text).toBe('An artifact, where Divination is a sorcery.');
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
