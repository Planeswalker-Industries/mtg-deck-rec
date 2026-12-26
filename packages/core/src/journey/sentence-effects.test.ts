import { describe, expect, it } from 'vitest';
import type { TagId } from '../contract/ids';
import { compareSentences, shownSentences, type Sentence, type SentenceCard } from './sentences';

function card(name: string, typeLine: string, manaValue: number, text: string | null, more: Partial<SentenceCard> = {}): SentenceCard {
  return { name, typeLine, manaValue, text, keywords: [], power: null, toughness: null, tags: [], ...more };
}
const find = (outgoing: SentenceCard, incoming: SentenceCard, key: string): Sentence | undefined =>
  compareSentences(outgoing, incoming).find((s) => s.key === key);
const said = (outgoing: SentenceCard, incoming: SentenceCard, key: string): string | undefined => find(outgoing, incoming, key)?.text;

// Real cards, rules text as printed.

const cloudblazer = card(
  'Cloudblazer',
  'Creature — Human Scout',
  5,
  'Flying\nWhen this creature enters, you gain 2 life and draw two cards.',
  {
    keywords: ['Flying'],
    power: '2',
    toughness: '2',
  },
);
const solemn = card(
  'Solemn Simulacrum',
  'Artifact Creature — Golem',
  4,
  'When this creature enters, you may search your library for a basic land card, put that card onto the battlefield tapped, then shuffle.\nWhen this creature dies, you may draw a card.',
  { power: '2', toughness: '2' },
);
const bear = card('Grizzly Bears', 'Creature — Bear', 2, '', { power: '2', toughness: '2' });
const divination = card('Divination', 'Sorcery', 3, 'Draw two cards.');
const growth = card(
  'Rampant Growth',
  'Sorcery',
  2,
  'Search your library for a basic land card, put that card onto the battlefield tapped, then shuffle.',
);
const cultivate = card(
  'Cultivate',
  'Sorcery',
  3,
  'Search your library for up to two basic land cards, reveal those cards, put one onto the battlefield tapped and the other into your hand, then shuffle.',
);
const solRing = card('Sol Ring', 'Artifact', 1, '{T}: Add {C}{C}.');
const signet = card('Arcane Signet', 'Artifact', 2, "{T}: Add one mana of any color in your commander's color identity.");
const counterspell = card('Counterspell', 'Instant', 2, 'Counter target spell.');

describe('Cloudblazer to Solemn Simulacrum', () => {
  it('says what each really does, not that both are 2/2', () => {
    const all = compareSentences(cloudblazer, solemn);
    expect(all.map((s) => s.text)).toEqual([
      'This one draws a card when it dies. Cloudblazer draws two when it enters.',
      'Solemn Simulacrum puts a basic land onto the battlefield.',
      'You lose flying.',
      'You lose the 2 life Cloudblazer gains you.',
    ]);
    // The life only gets a line when there is room.
    expect(shownSentences(all).map((s) => s.key)).toEqual(['draw-amount', 'land-ramp', 'keywords-lost']);
  });

  it('reads the other way round', () => {
    expect(said(solemn, cloudblazer, 'draw-amount')).toBe(
      'Cloudblazer draws two cards when it enters. Solemn Simulacrum draws one when it dies.',
    );
    expect(said(solemn, cloudblazer, 'land-ramp')).toBe("You lose Solemn Simulacrum's land ramp.");
    expect(said(solemn, cloudblazer, 'keywords-gained')).toBe('Cloudblazer has flying, unlike Solemn Simulacrum.');
  });
});

describe('what a card is said to lack', () => {
  const exploration = card('Exploration', 'Enchantment', 1, 'You may play an additional land on each of your turns.');
  const ramp = [{ id: '2f3e4ad7-5e60-41b4-bdbc-653f16869cf6' as TagId, slug: 'ramp', label: 'ramp' }];

  it('is never a job Tagger says it does', () => {
    const dryads = card(
      'Song of the Dryads',
      'Enchantment — Aura',
      3,
      'Enchant permanent\nEnchanted permanent is a colorless Forest land.',
    );
    const removal = [{ id: '444f824c-f910-4530-9dbe-ede7a84cd7f9' as TagId, slug: 'removal', label: 'removal' }];
    const bolt = card('Lightning Bolt', 'Instant', 1, 'Lightning Bolt deals 3 damage to any target.');
    expect(find(bolt, dryads, 'removal')).toMatchObject({ text: "You lose Lightning Bolt's removal.", evidence: 'verified' });
    expect(find(bolt, { ...dryads, tags: removal }, 'removal')).toMatchObject({
      text: 'Lightning Bolt can deal 3 damage to any target.',
      evidence: 'attributed',
    });
    expect(find(growth, { ...exploration, tags: ramp }, 'land-ramp')?.evidence).toBe('attributed');
  });

  it('is nothing while its text or its tags are not in', () => {
    for (const unread of [
      { ...bear, tags: null },
      { ...bear, text: null },
    ])
      expect(find(growth, unread, 'land-ramp')).toMatchObject({
        text: 'Rampant Growth puts a basic land onto the battlefield.',
        evidence: 'attributed',
      });
  });
});

describe('cards', () => {
  it('a trigger on drawing is not a draw', () => {
    const corrosion = card('Psychic Corrosion', 'Enchantment', 3, 'Whenever you draw a card, each opponent mills two cards.');
    expect(find(bear, corrosion, 'draw')).toBeUndefined();
    expect(said(bear, corrosion, 'mills-others')).toBe("Psychic Corrosion mills others' libraries.");
  });

  it('says a draw once, and gives no number it cannot be sure of', () => {
    const expertise = card("Rishkar's Expertise", 'Sorcery', 6, 'Draw cards equal to the greatest power among creatures you control.');
    expect(said(bear, expertise, 'draw')).toBe("Rishkar's Expertise can draw cards.");
    expect(find(divination, expertise, 'draw-amount')).toBeUndefined();
    const arena = card('Phyrexian Arena', 'Enchantment', 3, 'At the beginning of your upkeep, you draw a card and you lose 1 life.', {
      tags: [{ id: '544b4fd6-abf7-4ae3-846f-d8d1e134054c' as TagId, slug: 'repeatable-draw', label: 'repeatable-draw' }],
    });
    expect(compareSentences(bear, arena).filter((s) => s.text.includes('draw'))).toHaveLength(1);
  });

  it('a discard that comes with the draw', () => {
    const looting = card('Faithless Looting', 'Sorcery', 1, 'Draw two cards, then discard two cards.');
    expect(find(divination, looting, 'loot')).toMatchObject({
      text: 'Faithless Looting makes you discard too, unlike Divination.',
      kind: 'lose',
    });
  });
});

describe('lands and mana', () => {
  it("counts the lands put onto the battlefield, and names Cultivate's other one", () => {
    expect(find(cultivate, growth, 'land-ramp-amount')).toBeUndefined();
    expect(said(cultivate, growth, 'land-to-hand')).toBe('Cultivate also puts a land into your hand.');
    const vegetation = card(
      'Explosive Vegetation',
      'Sorcery',
      4,
      'Search your library for up to two basic land cards, put them onto the battlefield tapped, then shuffle.',
    );
    expect(said(growth, vegetation, 'land-ramp-amount')).toBe('This one puts two lands onto the battlefield. Rampant Growth puts one.');
  });

  it('compares plain mana by amount and colour', () => {
    expect(said(signet, solRing, 'mana-amount')).toBe('Sol Ring taps for two mana. Arcane Signet taps for one.');
    expect(find(signet, solRing, 'mana-colors')).toMatchObject({
      text: 'Sol Ring makes colorless mana. Arcane Signet makes any color.',
      kind: 'lose',
    });
    const heart = card(
      'Coldsteel Heart',
      'Artifact',
      2,
      'This artifact enters tapped.\nAs this artifact enters, choose a color.\n{T}: Add one mana of the chosen color.',
    );
    expect(find(signet, heart, 'mana-colors')).toBeUndefined();
  });

  it("a land on a spell's back is not the spell's mana", () => {
    const trawler = card(
      'Boggart Trawler // Boggart Bog',
      'Creature — Goblin // Land',
      3,
      "When this creature enters, exile target player's graveyard.\n{T}: Add {B}.",
    );
    expect(find(bear, trawler, 'taps-for-mana')).toBeUndefined();
    const petal = card('Lotus Petal', 'Artifact', 0, '{T}, Sacrifice this artifact: Add one mana of any color.');
    expect(said(bear, petal, 'taps-for-mana')).toBe('Lotus Petal gives mana once.');
  });
});

describe('tutors and counterspells', () => {
  const demonic = card('Demonic Tutor', 'Sorcery', 2, 'Search your library for a card, put that card into your hand, then shuffle.');
  const vampiric = card(
    'Vampiric Tutor',
    'Instant',
    1,
    'Search your library for a card, then shuffle and put that card on top. You lose 2 life.',
  );
  const entomb = card('Entomb', 'Instant', 1, 'Search your library for a card, put that card into your graveyard, then shuffle.');

  it('what a tutor finds and where it goes', () => {
    expect(find(demonic, vampiric, 'tutor-place')).toMatchObject({
      text: 'Vampiric Tutor puts what it finds on top of your library. Demonic Tutor puts it into your hand.',
      kind: 'lose',
    });
    const worldly = card(
      'Worldly Tutor',
      'Instant',
      1,
      'Search your library for a creature card, reveal it, then shuffle and put that card on top.',
    );
    expect(said(vampiric, worldly, 'tutor-reach')).toBe('Worldly Tutor finds a creature card. Vampiric Tutor finds any card.');
    expect(said(bear, entomb, 'tutor')).toBe('Entomb puts any card from your library into your graveyard.');
    expect(find(bear, growth, 'tutor')).toBeUndefined();
  });

  it('what a counterspell hits, and whether it can be paid off', () => {
    const leak = card('Mana Leak', 'Instant', 2, 'Counter target spell unless its controller pays {3}.');
    const negate = card('Negate', 'Instant', 2, 'Counter target noncreature spell.');
    expect(find(counterspell, leak, 'counter-toll')).toMatchObject({
      text: 'Mana Leak can be stopped by paying 3, unlike Counterspell.',
      kind: 'lose',
    });
    expect(said(counterspell, negate, 'counter-target')).toBe('Negate counters only noncreature spells. Counterspell counters any spell.');
    expect(said(counterspell, divination, 'counterspell')).toBe("You lose Counterspell's counterspell.");
  });
});

describe('the rest of the board', () => {
  it('keywords: only those the other card never mentions', () => {
    const angel = card('Serra Angel', 'Creature — Angel', 5, 'Flying, vigilance', { keywords: ['Flying', 'Vigilance'] });
    const baneslayer = card(
      'Baneslayer Angel',
      'Creature — Angel',
      5,
      'Flying, first strike, lifelink, protection from Demons and from Dragons',
      {
        keywords: ['Flying', 'First strike', 'Lifelink', 'Protection'],
      },
    );
    expect(find(angel, baneslayer, 'keywords-lost')).toMatchObject({ text: 'You lose vigilance.', minor: true });
    expect(said(angel, baneslayer, 'keywords-gained')).toBe('Baneslayer Angel has lifelink and first strike, unlike Serra Angel.');
    const granter = card('Sky Granter', 'Creature — Bird', 3, '{1}: This creature gains flying until end of turn.');
    expect(find(angel, granter, 'keywords-lost')?.text).toBe('You lose vigilance.');
    // A sorcery has no body to compare.
    expect(find(angel, divination, 'keywords-lost')).toBeUndefined();
  });

  it('team boosts say how long they last, and a penalty is none', () => {
    const anthem = card('Glorious Anthem', 'Enchantment', 3, 'Creatures you control get +1/+1.');
    const overrun = card('Overrun', 'Sorcery', 5, 'Creatures you control get +3/+3 and gain trample until end of turn.');
    expect(said(anthem, overrun, 'team-boost-kind')).toBe(
      'Overrun gives your creatures +3/+3 and trample for a turn. Glorious Anthem gives them +1/+1.',
    );
    expect(said(anthem, divination, 'team-boost')).toBe('You lose the +1/+1 Glorious Anthem gives your creatures.');
    const summoning = card(
      'Heartless Summoning',
      'Enchantment',
      2,
      'Creature spells you cast cost {2} less to cast.\nCreatures you control get -1/-1.',
    );
    expect(find(divination, summoning, 'team-boost')).toBeUndefined();
    expect(said(divination, summoning, 'reduces-costs')).toBe('Heartless Summoning makes your spells cost less.');
  });

  it('equipment: what it gives and what it costs', () => {
    const greaves = card(
      'Lightning Greaves',
      'Artifact — Equipment',
      2,
      "Equipped creature has haste and shroud. (It can't be the target of spells or abilities.)\nEquip {0}",
    );
    const boots = card(
      'Swiftfoot Boots',
      'Artifact — Equipment',
      2,
      "Equipped creature has hexproof and haste. (It can't be the target of spells or abilities your opponents control.)\nEquip {1} ({1}: Attach to target creature you control.)",
    );
    expect(said(greaves, boots, 'holder-gets')).toBe('Swiftfoot Boots gives hexproof and haste. Lightning Greaves gives shroud and haste.');
    expect(find(greaves, boots, 'equip-cost')).toMatchObject({
      text: 'Swiftfoot Boots costs 1 to equip. Lightning Greaves costs 0.',
      kind: 'lose',
    });
  });

  it('tokens: kept coming or made once, and never the ones another player gets', () => {
    const bitterblossom = card(
      'Bitterblossom',
      'Kindred Enchantment — Faerie',
      2,
      'At the beginning of your upkeep, you lose 1 life and create a 1/1 black Faerie Rogue creature token with flying.',
    );
    const alarm = card('Raise the Alarm', 'Instant', 2, 'Create two 1/1 white Soldier creature tokens.');
    expect(said(alarm, bitterblossom, 'tokens-again')).toBe('Bitterblossom keeps making creature tokens. Raise the Alarm makes them once.');
    const beast = card('Beast Within', 'Instant', 3, 'Destroy target permanent. Its controller creates a 3/3 green Beast creature token.');
    expect(find(bear, beast, 'creature-tokens')).toBeUndefined();
  });

  it('sacrifice: an outlet, against a cost to cast', () => {
    const altar = card("Ashnod's Altar", 'Artifact', 3, 'Sacrifice a creature: Add {C}{C}.');
    expect(said(solRing, altar, 'sac-outlet')).toBe("Ashnod's Altar lets you sacrifice creatures for free.");
    const rites = card('Village Rites', 'Instant', 1, 'As an additional cost to cast this spell, sacrifice a creature.\nDraw two cards.');
    expect(find(divination, rites, 'sac-cost')).toMatchObject({
      text: 'Village Rites makes you sacrifice a creature to cast it.',
      kind: 'lose',
    });
    expect(find(divination, rites, 'sac-outlet')).toBeUndefined();
  });
});

describe('removal on one side only', () => {
  const murder = card('Murder', 'Instant', 3, 'Destroy target creature.');

  it('says what goes, or what comes', () => {
    expect(said(murder, divination, 'removal')).toBe("You lose Murder's removal.");
    expect(said(divination, murder, 'removal')).toBe('Murder can remove creatures.');
  });

  it('something that comes straight back was not removed', () => {
    const staff = card(
      'Voyager Staff',
      'Artifact',
      1,
      "{2}, Sacrifice this artifact: Exile target creature. Return the exiled card to the battlefield under its owner's control at the beginning of the next end step.",
    );
    expect(find(divination, staff, 'removal')).toBeUndefined();
  });
});

describe('length', () => {
  it('never lists more than five, and a loss is the last to go', () => {
    const busy = card(
      'Busy Card',
      'Creature — Wizard',
      6,
      'Flying\nWhen this creature enters, draw a card.\nWhenever you cast a spell, create a 1/1 white Bird creature token.\nCreatures you control have haste.\nSacrifice a creature: You gain 1 life.\n{T}: Add {G}.\nYou may play an additional land on each of your turns.',
      { keywords: ['Flying'] },
    );
    expect(compareSentences(busy, bear)).toHaveLength(5);
    expect(compareSentences(busy, bear).every((s) => s.kind === 'lose' && !s.minor)).toBe(true);
  });
});
