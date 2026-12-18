import { describe, expect, it } from 'vitest';
import {
  manaMade,
  readCard,
  readCosts,
  simDecks,
  simulate,
  SIM_OUTCOMES,
  SIM_TURNS,
  type CardSource,
  type SimCard,
  type SimDeck,
} from './deck-sim';

const W = 1;
const U = 2;
const G = 16;
const C = 32;
const ANY = W | U | 4 | 8 | G;

const source = (over: Partial<CardSource>): CardSource => ({ typeLine: 'Artifact', manaCost: '', text: '', entersTapped: false, ...over });
const basic = (name: string, letter: string) =>
  readCard(source({ typeLine: `Basic Land — ${name}`, producedMana: letter, text: `({t}: add {${letter.toLowerCase()}}.)` }));
const FOREST = basic('Forest', 'G');
const ISLAND = basic('Island', 'U');
const PLAINS = basic('Plains', 'W');
const spell = (manaCost: string, typeLine = 'Sorcery') => readCard(source({ typeLine, manaCost }));
const copies = (card: SimCard, n: number) => Array<SimCard>(n).fill(card);
const GAMES = 3000;
const SEED = 7;

describe('reading a card for the simulation (T132)', () => {
  it('reads costs pip by pip: hybrid either way, Phyrexian free, X as 0, a split card both ways', () => {
    expect(readCosts('{2}{W}{W}')).toEqual([{ generic: 2, pips: [W, W], total: 4 }]);
    expect(readCosts('{W/U}{C}')).toEqual([{ generic: 0, pips: [W | U, C], total: 2 }]);
    expect(readCosts('{X}{G}{G/P}')).toEqual([{ generic: 0, pips: [G], total: 1 }]);
    expect(readCosts('{1}{U} // {3}{W}').map((c) => c.total)).toEqual([4, 2]);
    expect(readCosts('')).toEqual([]);
    expect(readCosts('{0}')).toEqual([{ generic: 0, pips: [], total: 0 }]);
  });

  it('reads mana amounts from the text', () => {
    expect(manaMade('{t}: add {g}.', 'G')).toEqual([G]);
    expect(manaMade('{t}: add {c}{c}.', 'C')).toEqual([C, C]);
    expect(manaMade('{t}: add one mana of any color.', 'WUBRG')).toEqual([ANY]);
    expect(manaMade('{t}: add three mana of any one color.', 'WUBRG')).toEqual([ANY, ANY, ANY]);
    expect(manaMade('this land enters tapped.\n{t}: add {g}{w}.', 'WG')).toEqual([G, W]);
    // A signet turns one mana into two: one more than it costs.
    expect(manaMade('{1}, {t}: add {w}{u}.', 'WU')).toEqual([W | U]);
    // A pain land: either ability, one mana.
    expect(manaMade('{t}: add {c}.\n{t}: add {w} or {u}. this land deals 1 damage to you.', 'WUC')).toEqual([W | U | C]);
    // A basic's mana is reminder text.
    expect(manaMade('({t}: add {g}.)', 'G')).toEqual([G]);
  });

  it('reads text it cannot read as one mana, and mana made once as none', () => {
    expect(manaMade('{t}: add {g} for each creature you control.', 'G')).toEqual([G]);
    expect(manaMade('{t}: add {c}{c}. activate only if you control five or more lands.', 'C')).toEqual([C]);
    expect(
      manaMade(
        'whenever an opponent draws a card, you create a treasure token. (it\'s an artifact with "{t}, sacrifice this token: add one mana of any color.")',
        'WUBRG',
      ),
    ).toEqual([ANY]);
    expect(manaMade('{t}, sacrifice this artifact: add one mana of any color.', 'WUBRG')).toEqual([]);
    expect(manaMade('draw a card.', undefined)).toEqual([]);
  });

  it('reads a land search: how many lands, tapped or not, and what it can find', () => {
    const growth = readCard(
      source({
        typeLine: 'Sorcery',
        manaCost: '{1}{G}',
        findsMana: 'WUBRGC',
        findsBasicOnly: true,
        text: 'search your library for a basic land card, put that card onto the battlefield tapped, then shuffle.',
      }),
    );
    expect(growth.search).toEqual({ finds: 63, basicOnly: true, count: 1, toHand: 0, tapped: true });
    const cultivate = readCard(
      source({
        typeLine: 'Sorcery',
        manaCost: '{2}{G}',
        findsMana: 'WUBRGC',
        findsBasicOnly: true,
        text: 'search your library for up to two basic land cards, reveal those cards, put one onto the battlefield tapped and the other into your hand, then shuffle.',
      }),
    );
    expect(cultivate.search).toMatchObject({ count: 1, toHand: 1, tapped: true });
    const claim = readCard(
      source({
        typeLine: 'Sorcery',
        manaCost: '{3}{G}',
        findsMana: 'G',
        text: 'search your library for up to two forest cards, put them onto the battlefield, then shuffle.',
      }),
    );
    expect(claim.search).toEqual({ finds: G, basicOnly: false, count: 2, toHand: 0, tapped: false });
  });

  it('pays a search that costs mana with the card, and leaves such a search off a land', () => {
    const bauble = readCard(
      source({
        manaCost: '{1}',
        findsMana: 'WUBRGC',
        findsBasicOnly: true,
        text: '{2}, {t}, sacrifice this artifact: search your library for a basic land card, put that card onto the battlefield tapped, then shuffle.',
      }),
    );
    expect(bauble.costs).toEqual([{ generic: 3, pips: [], total: 3 }]);
    expect(bauble.search?.count).toBe(1);
    const landscape = readCard(
      source({
        typeLine: 'Land',
        producedMana: 'C',
        findsMana: 'WUBRGC',
        findsBasicOnly: true,
        entersTapped: true,
        text: 'this land enters tapped.\n{t}: add {c}.\n{2}, {t}, sacrifice this land: search your library for up to two basic land cards that share a land type, put them onto the battlefield tapped, then shuffle.',
      }),
    );
    expect(landscape).toMatchObject({ land: true, search: null, makes: [C], entersTapped: true });
    const wilds = readCard(
      source({
        typeLine: 'Land',
        findsMana: 'WUBRGC',
        findsBasicOnly: true,
        text: '{t}, sacrifice this land: search your library for a basic land card, put it onto the battlefield tapped, then shuffle.',
      }),
    );
    expect(wilds).toMatchObject({ land: true, makes: [], search: { count: 1, tapped: true } });
  });

  it('reads types: lands, a land on the back, creatures, tapped permanents, a land that returns a land', () => {
    expect(FOREST).toMatchObject({ land: true, basic: true, landTypes: G, costs: [], makes: [G] });
    expect(readCard(source({ typeLine: 'Basic Land', producedMana: 'C', text: '{t}: add {c}.' })).landTypes).toBe(C);
    const modal = readCard(
      source({
        typeLine: 'Sorcery // Land',
        manaCost: '{2}{G}',
        layout: 'modal_dfc',
        producedMana: 'G',
        text: 'return target card from your graveyard to your hand.\nthis land enters tapped.\n{t}: add {g}.',
      }),
    );
    expect(modal).toMatchObject({ land: false, landBack: true, makes: [G], entersTapped: true });
    // A card that transforms into a land makes no mana until it has.
    const flips = readCard(
      source({
        typeLine: 'Legendary Enchantment // Legendary Land',
        manaCost: '{1}{U}',
        layout: 'transform',
        producedMana: 'U',
        text: '{t}: add {u}.',
      }),
    );
    expect(flips).toMatchObject({ landBack: false, makes: [] });
    expect(readCard(source({ typeLine: 'Creature — Elf Druid', manaCost: '{G}', producedMana: 'G', text: '{t}: add {g}.' }))).toMatchObject(
      {
        creature: true,
        makes: [G],
      },
    );
    expect(readCard(source({ manaCost: '{2}', producedMana: 'R', text: 'this artifact enters tapped.\n{t}: add {r}.' })).entersTapped).toBe(
      true,
    );
    // A ritual makes mana once: none.
    expect(readCard(source({ typeLine: 'Instant', manaCost: '{B}', producedMana: 'B', text: 'add {b}{b}{b}.' })).makes).toEqual([]);
    const bounce = readCard(
      source({
        typeLine: 'Land',
        producedMana: 'WG',
        entersTapped: true,
        text: "this land enters tapped.\nwhen this land enters, return a land you control to its owner's hand.\n{t}: add {g}{w}.",
      }),
    );
    expect(bounce).toMatchObject({ returnsLand: true, makes: [G, W] });
  });
});

describe('the opening-turns simulation (T132)', () => {
  const deckOf = (lands: number, landCard: SimCard, spells: SimCard[], commander = spell('{2}{G}{G}', 'Legendary Creature')): SimDeck => ({
    commanders: [commander],
    library: [...copies(landCard, lands), ...spells.slice(0, 99 - lands)],
  });
  const curve = (costs: string[]) => Array.from({ length: 99 }, (_, i) => spell(costs[i % costs.length] ?? '{1}'));
  const MIDDLE = curve(['{1}{G}', '{2}{G}', '{3}{G}', '{4}{G}', '{5}{G}']);

  it('gives the same numbers for the same seed, and others for another', () => {
    const deck = deckOf(37, FOREST, MIDDLE);
    expect(simulate(deck, 500, SEED)).toEqual(simulate(deck, 500, SEED));
    expect(simulate(deck, 500, SEED)).not.toEqual(simulate(deck, 500, SEED + 1));
    expect(Object.keys(simulate(deck, 10, SEED)).sort()).toEqual([...SIM_OUTCOMES].sort());
  });

  it('plays one land a turn: all lands spend nothing, and mana spent never passes 1 + 2 + … a turn', () => {
    const allLands = simulate({ commanders: [], library: copies(FOREST, 99) }, 200, SEED);
    expect(allLands).toMatchObject({ missedLandDrop: 0, manaSpentBy6: 0, playBy3: 0, unspentMana: 21 });
    const fed = simulate(deckOf(45, FOREST, curve(['{G}'])), 500, SEED);
    expect(fed.manaSpentBy3).toBeLessThanOrEqual(6);
    expect(fed.manaSpentBy6).toBeLessThanOrEqual(21);
  });

  it('never misses fewer land drops with fewer lands', () => {
    const missed = [30, 34, 38, 42].map((lands) => simulate(deckOf(lands, FOREST, MIDDLE), GAMES, SEED).missedLandDrop);
    expect(missed[0]).toBeGreaterThan(missed[1] ?? 1);
    expect(missed[1]).toBeGreaterThan(missed[2] ?? 1);
    expect(missed[2]).toBeGreaterThan(missed[3] ?? 1);
  });

  it('finds colour trouble when a two-colour deck holds basics of one colour', () => {
    const spells = curve(['{1}{G}', '{1}{U}', '{2}{G}', '{2}{U}{U}']);
    const split: SimDeck = {
      commanders: [spell('{G}{U}', 'Legendary Creature')],
      library: [...copies(FOREST, 19), ...copies(ISLAND, 19), ...spells.slice(0, 61)],
    };
    const oneColour: SimDeck = { ...split, library: [...copies(FOREST, 38), ...spells.slice(0, 61)] };
    const even = simulate(split, GAMES, SEED);
    const skewed = simulate(oneColour, GAMES, SEED);
    expect(skewed.colourTrouble).toBeGreaterThan(even.colourTrouble + 0.2);
    expect(skewed.commanderTurn).toBe(SIM_TURNS + 1);
    expect(simulate(deckOf(38, FOREST, MIDDLE), GAMES, SEED).colourTrouble).toBe(0);
  });

  it('plays a lower curve earlier', () => {
    const low = simulate(deckOf(37, FOREST, curve(['{G}', '{1}{G}', '{2}{G}'])), GAMES, SEED);
    const high = simulate(deckOf(37, FOREST, curve(['{3}{G}', '{4}{G}', '{5}{G}'])), GAMES, SEED);
    expect(low.playBy2).toBeGreaterThan(high.playBy2 + 0.5);
    expect(low.playBy3).toBeGreaterThan(high.playBy3);
    expect(low.manaSpentBy3).toBeGreaterThan(high.manaSpentBy3);
    expect(high.playBy3).toBe(0);
  });

  it('casts the commander from the command zone, on curve when the lands come', () => {
    const lands = simulate({ commanders: [spell('{2}{G}{G}', 'Legendary Creature')], library: copies(FOREST, 99) }, 200, SEED);
    expect(lands.commanderTurn).toBe(4);
    expect(lands.manaSpentBy6).toBe(4);
    const pair = simulate(
      { commanders: [spell('{1}{G}', 'Legendary Creature'), spell('{2}{G}', 'Legendary Creature')], library: copies(FOREST, 99) },
      200,
      SEED,
    );
    // The two-mana one on turn 2, the other on turn 3.
    expect(pair.commanderTurn).toBe(2.5);
  });

  it('counts a tapped land a turn late', () => {
    const tapped = readCard(
      source({ typeLine: 'Land', producedMana: 'G', entersTapped: true, text: 'this land enters tapped.\n{t}: add {g}.' }),
    );
    const late = simulate({ commanders: [spell('{2}{G}{G}', 'Legendary Creature')], library: copies(tapped, 99) }, 200, SEED);
    expect(late.commanderTurn).toBe(5);
  });

  it('counts a mana rock at once and a mana creature a turn later', () => {
    const rock = readCard(source({ manaCost: '{1}', producedMana: 'C', text: '{t}: add {c}{c}.' }));
    const elf = readCard(source({ typeLine: 'Creature — Elf', manaCost: '{1}', producedMana: 'C', text: '{t}: add {c}{c}.' }));
    const commander = spell('{4}', 'Legendary Creature');
    const library = (ramp: SimCard) => Array.from({ length: 99 }, (_, i) => (i % 2 === 0 ? FOREST : ramp));
    const withRocks = simulate({ commanders: [commander], library: library(rock) }, GAMES, SEED);
    const withElves = simulate({ commanders: [commander], library: library(elf) }, GAMES, SEED);
    const plain = simulate({ commanders: [commander], library: library(spell('{6}')) }, GAMES, SEED);
    expect(withRocks.commanderTurn).toBeLessThan(withElves.commanderTurn);
    expect(withElves.commanderTurn).toBeLessThan(plain.commanderTurn);
    // A rock's two mana pay for the next rock the same turn; an elf's first mana comes on turn 2.
    expect(withRocks.commanderTurn).toBeLessThan(2);
    expect(withElves.commanderTurn).toBeGreaterThanOrEqual(2);
  });

  it('puts a searched land down, from the library', () => {
    const growth = readCard(
      source({
        typeLine: 'Sorcery',
        manaCost: '{1}{G}',
        findsMana: 'WUBRGC',
        findsBasicOnly: true,
        text: 'search your library for a basic land card, put that card onto the battlefield tapped, then shuffle.',
      }),
    );
    const commander = spell('{5}{G}', 'Legendary Creature');
    const library = (other: SimCard) => Array.from({ length: 99 }, (_, i) => (i % 3 === 0 ? other : FOREST));
    const ramped = simulate({ commanders: [commander], library: library(growth) }, GAMES, SEED);
    const plain = simulate({ commanders: [commander], library: library(spell('{7}')) }, GAMES, SEED);
    expect(ramped.commanderTurn).toBeLessThan(plain.commanderTurn - 0.5);
    // With nothing to find, a search does nothing.
    const fetch = readCard(
      source({
        typeLine: 'Land',
        findsMana: 'WUBRGC',
        findsBasicOnly: true,
        text: '{t}, sacrifice this land: search your library for a basic land card, put it onto the battlefield tapped, then shuffle.',
      }),
    );
    const empty = simulate({ commanders: [spell('{G}', 'Legendary Creature')], library: copies(fetch, 99) }, 100, SEED);
    expect(empty).toMatchObject({ commanderTurn: SIM_TURNS + 1, missedLandDrop: 0 });
  });

  it('pays a hybrid pip with either colour and a {C} pip with colourless only', () => {
    const hybrid = spell('{W/U}{W/U}', 'Legendary Creature');
    expect(simulate({ commanders: [hybrid], library: copies(PLAINS, 99) }, 50, SEED).commanderTurn).toBe(2);
    expect(simulate({ commanders: [hybrid], library: copies(ISLAND, 99) }, 50, SEED).commanderTurn).toBe(2);
    expect(simulate({ commanders: [hybrid], library: copies(FOREST, 99) }, 50, SEED).commanderTurn).toBe(SIM_TURNS + 1);
    const colourless = spell('{C}', 'Legendary Creature');
    expect(simulate({ commanders: [colourless], library: copies(FOREST, 99) }, 50, SEED).commanderTurn).toBe(SIM_TURNS + 1);
  });

  it('takes mulligans: a deck of few lands keeps more land-light hands than it draws', () => {
    // 10 lands in 99: without mulligans about half of opening sevens hold under two lands.
    const few = simulate(deckOf(10, FOREST, curve(['{G}'])), GAMES, SEED);
    const none = simulate(deckOf(0, FOREST, curve(['{G}'])), 200, SEED);
    expect(none.missedLandDrop).toBe(1);
    expect(few.missedLandDrop).toBeLessThan(1);
    expect(few.playBy2).toBeGreaterThan(0.6);
  });
});

describe('reading decks from the eval data (T132)', () => {
  it('builds the library from the cards and the basics by colour', () => {
    const summary = (id: number, typeLine: string, manaCost: string) => ({ summary: { id, typeLine, manaCost } });
    const data = {
      cards: new Map([
        [1, summary(1, 'Legendary Creature — Elf', '{1}{G}')],
        [2, summary(2, 'Artifact', '{1}')],
        [3, summary(3, 'Land', '')],
        [10, summary(10, 'Basic Land — Forest', '')],
      ]),
      mana: new Map([
        [2, { producedMana: 'C' }],
        [3, { producedMana: 'G' }],
        [10, { producedMana: 'G' }],
      ]),
      basics: new Map([['G', summary(10, 'Basic Land — Forest', '')]]),
      text: new Map([
        [2, '{t}: add {c}{c}.'],
        [3, 'this land enters tapped.\n{t}: add {g}.'],
        [10, '({t}: add {g}.)'],
      ]),
      tapped: new Set([3]),
    } as unknown as Parameters<typeof simDecks>[0];
    const deck = simDecks(data)({ commanderIds: [1], cardIds: [2, 3, 99], basics: new Map([['G', 4]]) });
    expect(deck.commanders).toHaveLength(1);
    // Card 99 isn't in the catalog: left out.
    expect(deck.library).toHaveLength(6);
    expect(deck.library[0]?.makes).toEqual([C, C]);
    expect(deck.library[1]).toMatchObject({ land: true, entersTapped: true });
    expect(deck.library.filter((card) => card.basic)).toHaveLength(4);
  });
});
