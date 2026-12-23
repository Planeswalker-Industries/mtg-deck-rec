import { describe, expect, it } from 'vitest';
import { DECK_SITES } from './deck-links';
import { parseDecklist } from './decklist';

/** The deck as the app reads it: section, quantity, name. The samples are written by hand after each site's layout. */
const read = (site: keyof typeof DECK_SITES, body: string) => {
  const text = DECK_SITES[site].read(body);
  return text === null ? null : parseDecklist(text, { emptyCommanderAsks: true }).lines.map((l) => [l.section, l.quantity, l.name]);
};

describe('Deckstats', () => {
  const entry = (zone: string, name: string, amount = 1, more = {}) => ({
    zone,
    name,
    amount,
    is_commander: zone === 'commander',
    is_foil: false,
    ...more,
  });
  const page = (entries: unknown[], size: number) =>
    `<html><script>var a = 1;</script><script data-page="app" type="application/json">${JSON.stringify({ component: 'Deck', props: { deck: { name: 'Birds', number_cards_main: size }, entries } })}</script><div id="app"></div></html>`;
  const deck = [
    entry('commander', 'Kykar, Wind\u0027s Fury'),
    entry('main', 'Sol Ring', 1, { is_foil: true, printing: { set_abbr: 'C21', collector_number: '263' } }),
    entry('main', 'Island', 3),
    entry('sideboard', 'Counterspell'),
    entry('maybeboard', 'Ponder'),
    entry('tokens', 'Spirit'),
  ];

  it('reads the deck and its commander, without the sideboard, maybeboard and tokens', () => {
    expect(read('deckstats', page(deck, 5))).toEqual([
      ['commander', 1, "Kykar, Wind's Fury"],
      ['main', 1, 'Sol Ring'],
      ['main', 3, 'Island'],
    ]);
    expect(DECK_SITES.deckstats.read(page(deck, 5))).toContain('1 Sol Ring (C21) 263 *F*');
  });

  it('is null for a page it can only read part of, or not at all', () => {
    expect(read('deckstats', page(deck, 60))).toBeNull();
    expect(read('deckstats', page([{ zone: 'main', title: 'Sol Ring' }], 1))).toBeNull();
    expect(read('deckstats', '<html><title>Not found</title></html>')).toBeNull();
  });
});

describe('MTGTop8', () => {
  const file = (format: string, side: string[]) =>
    [
      '// Deck file created with mtgtop8.com',
      '// NAME : Birds',
      `// FORMAT : ${format}`,
      "1 [IA] Lim-Dûl's Vault",
      '3 [] Island',
      ...side,
    ].join('\r\n');

  it.each(['Duel Commander', 'cEDH', 'EDH'])('takes the sideboard line as the commander in %s', (format) => {
    expect(read('mtgtop8', file(format, ["SB:  1 [] Kykar, Wind's Fury"]))).toEqual([
      ['commander', 1, "Kykar, Wind's Fury"],
      ['main', 1, "Lim-Dûl's Vault"],
      ['main', 3, 'Island'],
    ]);
  });

  it('leaves the sideboard of any other format out, and names no commander', () => {
    expect(read('mtgtop8', file('Legacy', ['SB:  2 [A] Counterspell']))).toEqual([
      ['main', 1, "Lim-Dûl's Vault"],
      ['main', 3, 'Island'],
    ]);
  });

  it('keeps more sideboard cards than a pair in the deck, since none is named the commander', () => {
    const lines = read(
      'mtgtop8',
      file('Duel Commander', ['SB:  1 [] Tymna the Weaver', "SB:  1 [] Kraum, Ludevic's Opus", 'SB:  1 [] Lurrus of the Dream-Den']),
    );
    expect(lines?.map(([section]) => section)).toEqual(['main', 'main', 'main', 'main', 'main']);
  });

  it('is null for anything but a deck file', () => {
    expect(read('mtgtop8', '')).toBeNull();
    expect(read('mtgtop8', '<html>event</html>')).toBeNull();
    expect(read('mtgtop8', `${file('EDH', [])}\nSol Ring`)).toBeNull();
  });
});

describe('Deckbox', () => {
  const row = (name: string, count: number, attributes = '') =>
    `<tr data-id="7"${attributes} id="7">\n<td class="card_count print_keep">${count}</td>\n<td class="card_name print_keep">\n<a class='simple' href='https://deckbox.org/mtg/x?printing=1' target='_blank'>${name}</a>\n</td>\n<td><a class='simple' href='/external'>$1.26</a></td>\n</tr>`;
  const table = (board: string, rows: string) =>
    `<table class="set_cards with_details simple_table ${board} print_simplified">\n<tr><th>Name</th></tr>\n${rows}\n</table>`;
  const page = (size: number, main: string) =>
    `<span class="deck_section_title" id="deck_main">Main Deck - ${size} cards, 4 distinct</span>${table('main', main)}
     <span class="deck_section_title" id="deck_sideboard">Sideboard - 1 cards, 1 distinct</span>${table('sideboard', row('Counterspell', 1))}`;
  const main = [
    row('Rograkh, Son of Rohgahh', 1, ' data-is-commander="1"'),
    row('Ardenn, Intrepid Archaeologist', 1, ' data-is-partner="1"'),
    row('Akroma&#39;s Will', 1),
    row('Plains', 12),
  ].join('\n');

  it('reads the main deck with both commanders, without the sideboard', () => {
    expect(read('deckbox', page(15, main))).toEqual([
      ['commander', 1, 'Rograkh, Son of Rohgahh'],
      ['commander', 1, 'Ardenn, Intrepid Archaeologist'],
      ['main', 1, "Akroma's Will"],
      ['main', 12, 'Plains'],
    ]);
  });

  it('names no commander when the page marks none', () => {
    expect(read('deckbox', page(2, row('Krenko, Mob Boss', 1) + row('Mountain', 1)))?.map(([section]) => section)).toEqual([
      'main',
      'main',
    ]);
  });

  it('is null for a page it can only read part of, or an inventory', () => {
    expect(read('deckbox', page(100, main))).toBeNull();
    expect(read('deckbox', page(15, main.replace('card_name', 'title')))).toBeNull();
    expect(read('deckbox', table('inventory', main))).toBeNull();
  });
});

describe('EDHREC average deck', () => {
  const push = (text: string) => `<script>self.__next_f.push([1,${JSON.stringify(text).replace(/</g, '\\u003c')}])</script>`;
  const deck = {
    categories: [{ slug: 'type-commander', label: 'Commander {x}' }],
    recs: [
      { category: 'type-commander', count: 1, role: 'commander', name: "Kykar, Wind's Fury" },
      { category: 'type-artifact', count: 1, name: 'Sol Ring' },
      { category: 'type-land', count: 7, name: 'Island' },
    ],
  };
  const data = `5:["$","div",{"decklist":${JSON.stringify(deck)},"salt":"$undefined"}]`;

  it('reads the deck from the page data, wherever the pieces are cut', () => {
    const half = Math.floor(data.length / 2);
    const html = `<html><li>Sol Ring</li>${push('1:"$Sreact.fragment"\n')}${push(data.slice(0, half))}${push(data.slice(half))}</html>`;
    expect(read('edhrec', html)).toEqual([
      ['commander', 1, "Kykar, Wind's Fury"],
      ['main', 1, 'Sol Ring'],
      ['main', 7, 'Island'],
    ]);
  });

  it('is null when the deck is missing, cut short, or points elsewhere for a name', () => {
    expect(read('edhrec', `<html>${push('1:{"cards":[]}')}</html>`)).toBeNull();
    expect(read('edhrec', push(data.slice(0, -60)))).toBeNull();
    expect(read('edhrec', push(data.replace('"Sol Ring"', '"$3a:name"')))).toBeNull();
  });
});

describe('AetherHub', () => {
  const card = (name: string, count: number) =>
    `<div class="hover-imglink">\n  ${count}\n  <a href="/Card/x" class="cardLink" data-card-name="${name.split(' // ')[0]}" data-toggle="modal">\n ${name}\n <span><img alt="image" /></span></a></div>`;
  const page = (mainSize: number) => `
    <div class="tab-pane fade" id="tab_visual_9"><h5>Main 1 cards (1 distinct) </h5><a class="cardLink" data-card-name="Ponder"></a></div>
    <div class="tab-pane active" id="tab_full_9">
      <h5>Commander 1 cards (1 distinct) </h5>${card('Kykar, Wind&#x27;s Fury', 1)}
      <h5>Main ${mainSize} cards (2 distinct) </h5>${card('Wear // Tear', 1)}${card('Island', 8)}
      <h5>Maybeboard 1 cards (1 distinct) </h5>${card('Counterspell', 1)}
    </div><div id="tab_tools_9"></div>`;

  it('reads the table once, with whole names, without the maybeboard', () => {
    expect(read('aetherhub', page(9))).toEqual([
      ['commander', 1, "Kykar, Wind's Fury"],
      ['main', 1, 'Wear // Tear'],
      ['main', 8, 'Island'],
    ]);
  });

  it('is null for a page it can only read part of, or not at all', () => {
    expect(read('aetherhub', page(99))).toBeNull();
    expect(read('aetherhub', '<html><h5>Main 1 cards (1 distinct)</h5></html>')).toBeNull();
  });
});

describe('Scryfall', () => {
  const entry = (name: string | null, count: number, more = {}) => ({
    count,
    raw_text: name ? `${count} ${name}` : '',
    printing_specified: false,
    finish: null,
    card_digest: name ? { name, set: 'c21', collector_number: '263' } : null,
    ...more,
  });
  const deck = (entries: unknown) => JSON.stringify({ object: 'deck', name: 'Birds', entries });

  it("reads every section of the deck, a player's own printing included", () => {
    const body = deck({
      commanders: [entry("Kykar, Wind's Fury", 1)],
      nonlands: [
        entry('Sol Ring', 1, { printing_specified: true, finish: 'foil' }),
        entry(null, 1),
        entry(null, 1, { raw_text: '1 Sol Rimg' }),
      ],
      lands: [entry('Island', 8)],
      outside: [entry('Counterspell', 1)],
      maybeboard: [entry('Ponder', 1)],
    });
    expect(read('scryfall', body)).toEqual([
      ['commander', 1, "Kykar, Wind's Fury"],
      ['main', 1, 'Sol Ring'],
      ['main', 1, 'Sol Rimg'],
      ['main', 8, 'Island'],
    ]);
    expect(DECK_SITES.scryfall.read(body)).toContain('1 Sol Ring (C21) 263 *F*\n');
    expect(DECK_SITES.scryfall.read(body)).toContain('8 Island\n');
  });

  it('is null for anything but a deck', () => {
    expect(read('scryfall', '{"object":"error","status":404}')).toBeNull();
    expect(read('scryfall', deck({ nonlands: [{ name: 'Sol Ring' }] }))).toBeNull();
    expect(read('scryfall', '<html></html>')).toBeNull();
  });
});
