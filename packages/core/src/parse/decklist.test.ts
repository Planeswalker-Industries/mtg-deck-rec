import { describe, expect, it } from 'vitest';
import type { CardSummary, ResolvedLine } from '../contract';
import { parseDecklist, settleHeadings } from './decklist';

const only = (text: string) => {
  const { lines } = parseDecklist(text);
  expect(lines).toHaveLength(1);
  return lines[0]!;
};

describe('parseDecklist: single lines', () => {
  it.each([
    ['1 Sol Ring', 1, 'Sol Ring'],
    ['1x Sol Ring', 1, 'Sol Ring'],
    ['3x  Relentless Rats', 3, 'Relentless Rats'],
    ['Sol Ring', 1, 'Sol Ring'],
    ["1 Lim-Dûl's Vault", 1, "Lim-Dûl's Vault"],
    ['1 Jötun Grunt', 1, 'Jötun Grunt'],
    ['1 Fire // Ice', 1, 'Fire // Ice'],
    ['1 Delver of Secrets // Insectile Aberration', 1, 'Delver of Secrets // Insectile Aberration'],
  ])('%s', (text, quantity, name) => {
    expect(only(text)).toMatchObject({ quantity, name, flags: [] });
  });

  it('reads set, collector number and finish', () => {
    expect(only('1 Sol Ring (C21) 263 *F*')).toMatchObject({ name: 'Sol Ring', setCode: 'C21', collectorNumber: '263', finish: 'foil' });
    expect(only('1 Sol Ring (cmm) 400 *E*')).toMatchObject({ setCode: 'CMM', collectorNumber: '400', finish: 'etched' });
    expect(only('1 Arcane Signet (SLD) 1234★')).toMatchObject({ collectorNumber: '1234★' });
  });

  it('strips Archidekt and Moxfield decorations', () => {
    expect(only('1x Sol Ring (cmm) 400 [Ramp]')).toMatchObject({ name: 'Sol Ring', setCode: 'CMM' });
    expect(only('1 Cultivate #!Ramp #Lands')).toMatchObject({ name: 'Cultivate' });
    expect(only('1x Swords to Plowshares [Removal] ^Have^')).toMatchObject({ name: 'Swords to Plowshares' });
  });

  it('maps Alchemy A- names to the paper card and flags them', () => {
    expect(only('1 A-Luminarch Aspirant')).toMatchObject({ name: 'Luminarch Aspirant', flags: ['alchemy_mapped'] });
  });

  it('skips quantity 0 lines and comments', () => {
    expect(parseDecklist('0 Sol Ring\n// just a note\n# another note\n1 Cultivate').lines.map((l) => l.name)).toEqual(['Cultivate']);
  });
});

describe('parseDecklist: sections', () => {
  it('follows headers in their common forms', () => {
    const { lines, usedHeaders } = parseDecklist(
      [
        '// Commander',
        '1 Chulane, Teller of Tales',
        '',
        'Deck (2)',
        '1 Sol Ring',
        '1 Cultivate',
        'Sideboard:',
        '1 Counterspell',
        'Maybeboard',
        '1 Rhystic Study',
      ].join('\n'),
    );
    expect(usedHeaders).toBe(true);
    expect(lines.map((l) => [l.name, l.section])).toEqual([
      ['Chulane, Teller of Tales', 'commander'],
      ['Sol Ring', 'main'],
      ['Cultivate', 'main'],
      ['Counterspell', 'sideboard'],
      ['Rhystic Study', 'maybeboard'],
    ]);
  });

  it('treats SB: prefixes as sideboard', () => {
    expect(only('SB: 2 Counterspell')).toMatchObject({ quantity: 2, name: 'Counterspell', section: 'sideboard' });
  });

  it('handles a BOM and Windows line endings', () => {
    expect(parseDecklist('﻿Commander\r\n1 Chulane, Teller of Tales\r\nDeck\r\n1 Sol Ring\r\n').lines.map((l) => l.section)).toEqual([
      'commander',
      'main',
    ]);
  });

  it('treats a short trailing block as the commander when there are no headers (MTGO)', () => {
    const { lines } = parseDecklist('1 Sol Ring\n1 Cultivate\n\n1 Chulane, Teller of Tales');
    expect(lines.map((l) => l.section)).toEqual(['main', 'main', 'commander']);
  });

  it('makes the first card the commander when headers name none (no trailing-block guess)', () => {
    const { lines } = parseDecklist('Deck\n1 Sol Ring\n\n1 Cultivate');
    expect(lines.map((l) => l.section)).toEqual(['commander', 'main']);
  });

  it('makes the first card the commander when nothing names one (Archidekt/ManaBox text export)', () => {
    const { lines } = parseDecklist('1 Captain America, Team Leader (MSC) 879 *F*\n1 Arcane Signet (MSC) 191 *F*\n5 Island (MSH) 279 *F*');
    expect(lines.map((l) => l.section)).toEqual(['commander', 'main', 'main']);
  });

  it('takes no first card for an empty Commander header when it can ask, and still does for the corpus', () => {
    const text = 'Commander\n\nDeck\n1 Chulane, Teller of Tales\n1 Sol Ring';
    const sections = (askForCommander: boolean) => parseDecklist(text, { askForCommander }).lines.map((l) => l.section);
    expect(sections(true)).toEqual(['main', 'main']);
    expect(sections(false)).toEqual(['commander', 'main']);
    // A header with its card, or no header at all, reads the same either way.
    for (const list of ['Commander\n1 Chulane, Teller of Tales\n\nDeck\n1 Sol Ring', '1 Chulane, Teller of Tales\n1 Sol Ring'])
      expect(parseDecklist(list, { askForCommander: true })).toEqual(parseDecklist(list));
  });

  it('skips sideboard lines when picking the first card as commander', () => {
    const { lines } = parseDecklist('SB: 1 Counterspell\n1 Chulane, Teller of Tales\n1 Sol Ring');
    expect(lines.map((l) => l.section)).toEqual(['sideboard', 'commander', 'main']);
  });

  it('keeps a named commander and does not also take the first card', () => {
    const { lines, commanderGuessed } = parseDecklist('1 Sol Ring\n1 Cultivate\n\n1 Chulane, Teller of Tales');
    expect(lines.filter((l) => l.section === 'commander').map((l) => l.name)).toEqual(['Chulane, Teller of Tales']);
    expect(commanderGuessed).toBe(false);
  });

  it('guesses no commander from a first card with more than one copy', () => {
    const { lines, commanderGuessed } = parseDecklist('5 Island\n1 Sol Ring\n1 Chulane, Teller of Tales');
    expect(lines.map((l) => l.section)).toEqual(['main', 'main', 'main']);
    expect(lines[0]?.quantity).toBe(5);
    expect(commanderGuessed).toBe(false);
  });

  it('says when the commander was guessed from the first card', () => {
    expect(parseDecklist('1 Thrasios, Triton Hero\n1 Tymna the Weaver\n1 Sol Ring').commanderGuessed).toBe(true);
    expect(parseDecklist('Commander\n1 Thrasios, Triton Hero\nDeck\n1 Sol Ring').commanderGuessed).toBe(false);
  });

  it('asks rather than guesses when a Commander section is there and empty, only where that is asked for', () => {
    const list = 'Commander\n\nDeck\n1 Sol Ring\n1 Cultivate';
    expect(parseDecklist(list).lines.map((l) => l.section)).toEqual(['commander', 'main']);
    const asked = parseDecklist(list, { askForCommander: true });
    expect(asked.lines.map((l) => l.section)).toEqual(['main', 'main']);
    expect(asked.commanderGuessed).toBe(false);
    expect(parseDecklist('Deck\n1 Sol Ring\n1 Cultivate', { askForCommander: true }).commanderGuessed).toBe(true);
  });

  it('records 1-based line numbers', () => {
    expect(parseDecklist('Commander\n1 Chulane, Teller of Tales').lines[0]?.lineNo).toBe(2);
  });

  it('ends a commander block at its blank line when no Deck header follows (Moxfield "// COMMANDER" export)', () => {
    const { lines } = parseDecklist('// COMMANDER\n1 Liesa, Forgotten Archangel\n\n1 Sol Ring\n12 Plains');
    expect(lines.map((l) => l.section)).toEqual(['commander', 'main', 'main']);
  });

  it('keeps partner commanders together when a blank line follows the header', () => {
    const { lines } = parseDecklist('Commander:\n\n1 Thrasios, Triton Hero\n1 Tymna the Weaver\n\nDeck\n1 Sol Ring');
    expect(lines.map((l) => l.section)).toEqual(['commander', 'commander', 'main']);
  });
});

/** Every line as [section, quantity, name], with "?" after a name flagged as a possible heading. */
const read = (...text: string[]) =>
  parseDecklist(text.join('\n')).lines.map((l) => [l.section, l.quantity, l.name + (l.flags.includes('heading') ? '?' : '')]);

describe('parseDecklist: each site', () => {
  it('Archidekt: categories name the commander and keep cards out of the deck', () => {
    expect(
      read(
        '1x Sol Ring (cmm) 400 *F* [Ramp] ^Have,#37d67a^',
        '1x Chulane, Teller of Tales (eld) 326 [Commander{top}]',
        '1x Cultivate (cmm) 281 [Ramp,Draw]',
        '1x Rhystic Study (cmm) 115 [Maybeboard{noDeck}{noPrice}]',
        '1x Brainstorm (cmm) 81 [Cuts{noDeck},Draw]',
        '1x Counterspell (cmm) 85 [Sideboard]',
        '1x Treasure (tcmm) 33 [Tokens & Extras{noDeck}]',
        '1x Secure the Wastes (cmm) 55 [Tokens]',
      ),
    ).toEqual([
      ['main', 1, 'Sol Ring'],
      ['commander', 1, 'Chulane, Teller of Tales'],
      ['main', 1, 'Cultivate'],
      ['maybeboard', 1, 'Rhystic Study'],
      ['maybeboard', 1, 'Brainstorm'],
      ['sideboard', 1, 'Counterspell'],
      ['main', 1, 'Secure the Wastes'],
    ]);
    expect(only('1x Sol Ring (cmm) 400 *F* [Commander{top}] ^Have,#37d67a^')).toMatchObject({
      setCode: 'CMM',
      collectorNumber: '400',
      finish: 'foil',
    });
  });

  it('Archidekt: a category after the maybeboard is back in the deck', () => {
    expect(
      read(
        'Commander',
        '1 Chulane, Teller of Tales',
        '',
        'Maybeboard',
        '1 Rhystic Study',
        '1 Opt',
        '',
        'Ramp',
        '1 Sol Ring',
        '1 Cultivate',
      ),
    ).toEqual([
      ['commander', 1, 'Chulane, Teller of Tales'],
      ['maybeboard', 1, 'Rhystic Study'],
      ['maybeboard', 1, 'Opt'],
      ['main', 1, 'Ramp?'],
      ['main', 1, 'Sol Ring'],
      ['main', 1, 'Cultivate'],
    ]);
  });

  it('Moxfield by type: headings with counts are not cards, and end the commander block', () => {
    expect(
      read(
        'Commander (1)',
        '1 Chulane, Teller of Tales',
        'Creatures (1)',
        '1 Birds of Paradise',
        '',
        'Lands (12)',
        '12 Forest',
        'Sideboard:',
        'Creatures (1)',
        '1 Coiling Oracle',
        '',
        'Instants (1)',
        '1 Opt',
      ),
    ).toEqual([
      ['commander', 1, 'Chulane, Teller of Tales'],
      ['main', 1, 'Birds of Paradise'],
      ['main', 12, 'Forest'],
      ['sideboard', 1, 'Coiling Oracle'],
      ['sideboard', 1, 'Opt'],
    ]);
  });

  it('Moxfield: one-slash names, List and promo numbers, tags of several words', () => {
    expect(only('1 Gwen Stacy / Ghost-Spider (SPM) 1')).toMatchObject({ name: 'Gwen Stacy / Ghost-Spider', setCode: 'SPM' });
    expect(only('1 Command Tower (PLST) C21-284')).toMatchObject({ setCode: 'PLST', collectorNumber: 'C21-284' });
    expect(only('1 Cori Mountain Monastery (PTDM) 252p *F*')).toMatchObject({ setCode: 'PTDM', collectorNumber: '252p', finish: 'foil' });
    expect(only('1 Sol Ring (SLD) 633Φ')).toMatchObject({ name: 'Sol Ring', collectorNumber: '633Φ' });
    expect(only('1 Cultivate (CMM) 281 #Card Draw #Ramp')).toMatchObject({ name: 'Cultivate', collectorNumber: '281' });
  });

  it('Arena: the About block is not cards', () => {
    expect(read('About', 'Name Sol Ring deck', '', 'Commander', '1 Chulane, Teller of Tales', '', 'Deck', '1 Sol Ring')).toEqual([
      ['commander', 1, 'Chulane, Teller of Tales'],
      ['main', 1, 'Sol Ring'],
    ]);
  });

  it('TappedOut: *CMDR* and (SET:number)', () => {
    const { lines, commanderGuessed } = parseDecklist(
      '1x Sol Ring (CMM:400) *F*\n1x Chulane, Teller of Tales (ELD:326) *F* *CMDR*\n1x Opt *f-etch*',
    );
    expect(lines).toMatchObject([
      { name: 'Sol Ring', section: 'main', setCode: 'CMM', collectorNumber: '400', finish: 'foil' },
      { name: 'Chulane, Teller of Tales', section: 'commander', setCode: 'ELD', collectorNumber: '326', finish: 'foil' },
      { name: 'Opt', section: 'main', finish: 'etched' },
    ]);
    expect(commanderGuessed).toBe(false);
  });

  it('Deckstats: # !Commander, [SET#number] and comments', () => {
    const { lines, commanderGuessed } = parseDecklist(
      '//Main\n1 [CMM#400] Sol Ring # a gift\n1 Chulane, Teller of Tales # !Commander\n\n//Sideboard\nSB: 1 [CMM] Opt',
    );
    expect(lines).toMatchObject([
      { name: 'Sol Ring', section: 'main', setCode: 'CMM', collectorNumber: '400' },
      { name: 'Chulane, Teller of Tales', section: 'commander' },
      { name: 'Opt', section: 'sideboard', setCode: 'CMM' },
    ]);
    expect(commanderGuessed).toBe(false);
  });

  it('MTGGoldfish: <number> [SET] (F)', () => {
    expect(only('1 Sol Ring <400> [CMM] (F)')).toMatchObject({ name: 'Sol Ring', setCode: 'CMM', collectorNumber: '400', finish: 'foil' });
    expect(only('1 Opt <borderless> [CMM]')).toEqual(expect.not.objectContaining({ collectorNumber: expect.anything() }));
    expect(only('1 Opt <borderless> [CMM]')).toMatchObject({ name: 'Opt', setCode: 'CMM' });
  });

  it('hand-written: trailing quantities, bullets and "Commander: name"', () => {
    expect(read('Commander: Chulane, Teller of Tales', 'Sol Ring x1', 'Forest ×12', '- 1 Opt', '• 2x Island', '* 1 Cultivate')).toEqual([
      ['commander', 1, 'Chulane, Teller of Tales'],
      ['main', 1, 'Sol Ring'],
      ['main', 12, 'Forest'],
      ['main', 1, 'Opt'],
      ['main', 2, 'Island'],
      ['main', 1, 'Cultivate'],
    ]);
  });
});

describe('parseDecklist: treatments and spaced quantities', () => {
  it('reads "x 2" after the name as its quantity', () => {
    expect(read('1 Sol Ring', 'Opt x 2', '1 Cultivate').slice(1, 2)).toEqual([['main', 2, 'Opt']]);
  });

  it('leaves a treatment in brackets out of the name, and takes the finish it names', () => {
    expect(only('The One Ring (borderless)')).toMatchObject({ name: 'The One Ring', flags: [] });
    expect(only('The One Ring (borderless)').setCode).toBeUndefined();
    expect(only('1 The One Ring (Extended Art) (Foil) (LTR) 451')).toMatchObject({
      name: 'The One Ring',
      setCode: 'LTR',
      collectorNumber: '451',
      finish: 'foil',
    });
    expect(only('1 Sol Ring (foil etched)')).toMatchObject({ name: 'Sol Ring', finish: 'etched' });
    expect(only('1 Need for Speed (Not the Odyssey One)').name).toBe('Need for Speed (Not the Odyssey One)');
    expect(only('1 Sol Ring (C21) 263')).toMatchObject({ setCode: 'C21' });
    // Not a heading: it stays a line, whatever it matches.
    expect(read('1 Sol Ring', 'The Oen Ring (borderless)', '1 Cultivate')[1]).toEqual(['main', 1, 'The Oen Ring']);
  });
});

describe('parseDecklist: commander marks', () => {
  it('beat the trailing block and the first card, and may name two', () => {
    expect(read('1 Sol Ring', '1 Thrasios, Triton Hero *CMDR*', '1 Tymna the Weaver *CMDR*', '', '1 Opt')).toEqual([
      ['main', 1, 'Sol Ring'],
      ['commander', 1, 'Thrasios, Triton Hero'],
      ['commander', 1, 'Tymna the Weaver'],
      ['main', 1, 'Opt'],
    ]);
  });

  it('lose to a Commander header, so a list rewritten with another commander keeps it', () => {
    expect(read('Commander', '1 Tymna the Weaver', '', 'Deck', '1 Thrasios, Triton Hero [Commander{top}]')).toEqual([
      ['commander', 1, 'Tymna the Weaver'],
      ['main', 1, 'Thrasios, Triton Hero'],
    ]);
  });

  it('does not take a category-placed card in the last block as the commander', () => {
    expect(read('1 Chulane, Teller of Tales', '1 Sol Ring', '', '1 Opt [Maybeboard{noDeck}]').map(([section]) => section)).toEqual([
      'commander',
      'main',
      'maybeboard',
    ]);
  });
});

describe('parseDecklist: tokens', () => {
  it('drops a tokens section, up to its blank line', () => {
    expect(
      read(
        'Commander',
        '1 Chulane, Teller of Tales',
        '',
        'Deck',
        '1 Sol Ring',
        '',
        'Tokens',
        '1 Treasure (TCMM) 33',
        '3 Beast',
        '',
        '1 Opt',
      ),
    ).toEqual([
      ['commander', 1, 'Chulane, Teller of Tales'],
      ['main', 1, 'Sol Ring'],
      ['main', 1, 'Opt'],
    ]);
  });

  it('still finds a trailing commander above the tokens', () => {
    expect(read('1 Sol Ring', '1 Opt', '', '1 Chulane, Teller of Tales', '', 'Tokens', '1 Treasure')).toEqual([
      ['main', 1, 'Sol Ring'],
      ['main', 1, 'Opt'],
      ['commander', 1, 'Chulane, Teller of Tales'],
    ]);
  });

  it('leaves a "Tokens" category for the catalog to decide', () => {
    expect(read('Ramp', '1 Sol Ring', '', 'Tokens (2)', '1 Secure the Wastes', '1 Treasure', '', 'Draw', '1 Opt').slice(2, 4)).toEqual([
      ['main', 1, 'Secure the Wastes?'],
      ['main', 1, 'Treasure?'],
    ]);
  });
});

describe('parseDecklist: headings', () => {
  it('flags a line with no quantity in a list that has them, notes where a heading would be, and guesses no commander from it', () => {
    const { lines } = parseDecklist('Ramp\n1 Chulane, Teller of Tales\nRhystic Study\n1 Sol Ring\n\nLands\n1 Command Tower');
    expect(lines.map((l) => [l.name, l.section, l.flags])).toEqual([
      ['Ramp', 'main', ['heading', 'ambiguous']],
      ['Chulane, Teller of Tales', 'commander', []],
      ['Rhystic Study', 'main', ['heading']],
      ['Sol Ring', 'main', []],
      ['Lands', 'main', ['heading', 'ambiguous']],
      ['Command Tower', 'main', []],
    ]);
  });

  it('flags nothing when no line has a quantity, or only a few do', () => {
    expect(read('Chulane, Teller of Tales', 'Sol Ring', 'Opt')).toEqual([
      ['commander', 1, 'Chulane, Teller of Tales'],
      ['main', 1, 'Sol Ring'],
      ['main', 1, 'Opt'],
    ]);
    expect(read('Chulane, Teller of Tales', 'Sol Ring', 'Opt', '12 Forest')).toEqual([
      ['commander', 1, 'Chulane, Teller of Tales'],
      ['main', 1, 'Sol Ring'],
      ['main', 1, 'Opt'],
      ['main', 12, 'Forest'],
    ]);
  });

  it('keeps lines that cannot be headings: a printing, a commander under its header, the last line', () => {
    expect(
      read('Commander', 'Chulane, Teller of Tales', 'Deck', '1 Opt', 'Sol Rong (CMM) 400', '1 Cultivate', '1 Island', 'Rhystic Stdy'),
    ).toEqual([
      ['commander', 1, 'Chulane, Teller of Tales'],
      ['main', 1, 'Opt'],
      ['main', 1, 'Sol Rong'],
      ['main', 1, 'Cultivate'],
      ['main', 1, 'Island'],
      ['main', 1, 'Rhystic Stdy'],
    ]);
  });
});

/** The catalog the settling tests resolve against: exact names, and what a trigram search finds for the others. */
const CATALOG = [
  'Chulane, Teller of Tales',
  'Sol Ring',
  'Opt',
  'Cultivate',
  'Rhystic Study',
  'Lightning Bolt',
  'Counterspell',
  'Sacrifice',
  'Turn // Burn',
  'Creature Guy',
  'Tax Draw',
  'Pounce',
  'Secure the Wastes',
  'Korvold, Fae-Cursed King',
];
const cardOf = (name: string) => ({ id: CATALOG.indexOf(name), name }) as unknown as CardSummary;
const exactly = (name: string) => CATALOG.find((card) => card === name || card.split(' // ').includes(name));

/** What the server hands `settleHeadings`: `accepted` are names its fuzzy match takes, `similar` ones it only suggests. */
const settle = (
  text: string,
  { accepted = {}, similar = {} }: { accepted?: Record<string, string>; similar?: Record<string, string> } = {},
) => {
  const parsed = parseDecklist(text);
  const lines = parsed.lines.map((line): ResolvedLine => {
    const exact = exactly(line.name);
    if (exact) return { line, resolution: { status: 'resolved', card: cardOf(exact), via: 'exact' } };
    const near = accepted[line.name];
    if (near)
      return { line: { ...line, flags: [...line.flags, 'fuzzy'] }, resolution: { status: 'resolved', card: cardOf(near), via: 'fuzzy' } };
    const like = similar[line.name];
    return {
      line: { ...line, flags: [...line.flags, 'unresolved'] },
      resolution: { status: 'unresolved', suggestions: like ? [cardOf(like)] : [] },
    };
  });
  const settled = settleHeadings(lines, parsed.commanderGuessed, (card) => card.name.includes(', '));
  // No line keeps a flag that is only the parser's.
  expect(settled.lines.flatMap((l) => l.line.flags).filter((flag) => flag === 'heading' || flag === 'ambiguous')).toEqual([]);
  return {
    commanderGuessed: settled.commanderGuessed,
    dropped: [...parsed.dropped, ...settled.dropped].map(({ raw }) => raw),
    lines: settled.lines.map(({ line, resolution }) =>
      resolution.status === 'unresolved'
        ? `${line.section}: ${line.name}? ${resolution.suggestions.map((card) => card.name).join(', ')}`.trim()
        : `${line.section}: ${line.name}`,
    ),
  };
};

describe('settleHeadings', () => {
  it('drops ordinary headings with no question', () => {
    const similar = { Creatures: 'Creature Guy', 'Card Draw': 'Tax Draw', Bounce: 'Pounce' };
    expect(
      settle('1 Chulane, Teller of Tales\n\nRamp\n1 Sol Ring\n\nCard Draw\n1 Rhystic Study\n\nCreatures\n1 Opt\n\nBounce\n1 Cultivate', {
        similar,
      }).lines,
    ).toEqual(['commander: Chulane, Teller of Tales', 'main: Sol Ring', 'main: Rhystic Study', 'main: Opt', 'main: Cultivate']);
  });

  it('keeps a card typed without a quantity inside a block', () => {
    expect(settle('1 Chulane, Teller of Tales\n1 Sol Ring\nRhystic Study\n1 Opt').lines).toEqual([
      'commander: Chulane, Teller of Tales',
      'main: Sol Ring',
      'main: Rhystic Study',
      'main: Opt',
    ]);
  });

  it.each(['Burn', 'Sacrifice', 'Counterspell'])('asks about "%s" above its cards, and keeps it elsewhere', (name) => {
    const card = exactly(name);
    expect(settle(`1 Chulane, Teller of Tales\n1 Opt\n\n${name}\n1 Lightning Bolt`).lines).toEqual([
      'commander: Chulane, Teller of Tales',
      'main: Opt',
      `main: ${name}? ${card}`,
      'main: Lightning Bolt',
    ]);
    expect(settle(`${name}\n1 Lightning Bolt\n1 Opt`).lines[0]).toBe(`main: ${name}? ${card}`);
    expect(settle(`1 Chulane, Teller of Tales\n1 Opt\n${name}\n1 Lightning Bolt`).lines[2]).toBe(`main: ${name}`);
    expect(settle(`1 Chulane, Teller of Tales\n1 Opt\n\n${name}\n\n1 Lightning Bolt\n1 Sol Ring\n1 Cultivate`).lines[2]).toBe(
      `main: ${name}`,
    );
  });

  it('asks about a near miss the server accepts, and about one slip it scores too low', () => {
    const near = {
      accepted: { Counterspells: 'Counterspell' },
      similar: { 'Sol Rimg': 'Sol Ring', 'Rhystic Stduy': 'Rhystic Study', Burms: 'Turn // Burn' },
    };
    expect(
      settle(
        '1 Chulane, Teller of Tales\n1 Opt\nSol Rimg\n1 Cultivate\nRhystic Stduy\n1 Lightning Bolt\nBurms\n1 Opt\n\nCounterspells\n1 Opt',
        near,
      ).lines,
    ).toEqual([
      'commander: Chulane, Teller of Tales',
      'main: Opt',
      'main: Sol Rimg? Sol Ring',
      'main: Cultivate',
      'main: Rhystic Stduy? Rhystic Study',
      'main: Lightning Bolt',
      'main: Opt',
      'main: Counterspells? Counterspell',
      'main: Opt',
    ]);
  });

  it('lets a commander typed bare above a numbered list lead without a question', () => {
    expect(settle('Chulane, Teller of Tales\n1 Sol Ring\n1 Opt')).toEqual({
      lines: ['commander: Chulane, Teller of Tales', 'main: Sol Ring', 'main: Opt'],
      dropped: [],
      commanderGuessed: true,
    });
    expect(settle('Chulane, Teller of Tales\n12 Opt\n1 Sol Ring').lines[0]).toBe('commander: Chulane, Teller of Tales');
  });

  it('asks about a misspelled one in the command zone, so the next card does not lead unseen', () => {
    const accepted = { 'Chulane, Teler of Tales': 'Chulane, Teller of Tales' };
    expect(settle('Chulane, Teler of Tales\n1 Sol Ring\n1 Opt', { accepted }).lines).toEqual([
      'commander: Chulane, Teler of Tales? Chulane, Teller of Tales',
      'main: Sol Ring',
      'main: Opt',
    ]);
  });

  it('never replaces a named commander', () => {
    expect(settle('Chulane, Teller of Tales\n1 Sol Ring\n1 Opt *CMDR*').lines).toEqual([
      'main: Chulane, Teller of Tales? Chulane, Teller of Tales',
      'main: Sol Ring',
      'commander: Opt',
    ]);
  });

  it('settles tokens under category headings the same way', () => {
    expect(
      settle('1 Chulane, Teller of Tales\n1 Opt\n\nTokens\n1 Secure the Wastes\n1 Treasure\n1 Counterspells', {
        accepted: { Counterspells: 'Counterspell' },
      }).lines,
    ).toEqual(['commander: Chulane, Teller of Tales', 'main: Opt']);
    expect(
      settle('1 Chulane, Teller of Tales\n\nRamp\n1 Sol Ring\n\nTokens\n1 Secure the Wastes\n1 Treasure\n1 Counterspells', {
        accepted: { Counterspells: 'Counterspell' },
      }).lines,
    ).toEqual(['commander: Chulane, Teller of Tales', 'main: Sol Ring', 'main: Secure the Wastes', 'main: Counterspells? Counterspell']);
  });

  it('leaves an ordinary line that matched nothing as it was', () => {
    expect(settle('1 Chulane, Teller of Tales\n1 Xyzzy\n\nRamp\n1 Opt').lines).toEqual([
      'commander: Chulane, Teller of Tales',
      'main: Xyzzy?',
      'main: Opt',
    ]);
  });

  describe('names what it drops', () => {
    const list = (...block: string[]) => ['1 Chulane, Teller of Tales', '1 Opt', ...block, '1 Sol Ring', '1 Cultivate'].join('\n');

    it('but not ordinary headings, in words or by the count under them', () => {
      expect(settle(list('', 'Ramp', '1 Opt', '', 'Board Wipes (1)', '1 Opt', '', 'Mana Rocks & Dorks:')).dropped).toEqual([]);
      expect(settle(list('', "Gwen's friends (2)")).dropped).toEqual([]);
    });

    it('a line that may have been a card, as it was pasted', () => {
      expect(settle(list('  Cyc Rift ')).dropped).toEqual(['  Cyc Rift ']);
      expect(settle(list('', "Gwen's friends")).dropped).toEqual(["Gwen's friends"]);
      // A quantity written after the name, not a count of the two cards below.
      expect(settle(list('Forest (12)')).dropped).toEqual(['Forest (12)']);
      expect(settle(list('Rhystic Study:')).dropped).toEqual(['Rhystic Study:']);
    });

    it('a first line that is a title, while the first card still leads', () => {
      expect(settle('My Gwen deck\n1 Chulane, Teller of Tales\n1 Opt')).toEqual({
        lines: ['commander: Chulane, Teller of Tales', 'main: Opt'],
        dropped: ['My Gwen deck'],
        commanderGuessed: true,
      });
    });
  });

  it("asks about a first line that begins a commander's name, unless that commander leads the list or another is named", () => {
    const similar = { Korvold: 'Korvold, Fae-Cursed King' };
    expect(settle('Korvold\n1 Sol Ring\n1 Opt', { similar })).toEqual({
      lines: ['commander: Korvold? Korvold, Fae-Cursed King', 'main: Sol Ring', 'main: Opt'],
      dropped: [],
      commanderGuessed: true,
    });
    const titled = settle('Korvold\n\n1 Korvold, Fae-Cursed King\n1 Sol Ring', { similar });
    expect(titled.lines).toEqual(['commander: Korvold, Fae-Cursed King', 'main: Sol Ring']);
    expect(titled.dropped).toEqual(['Korvold']);
    expect(settle('Korvold\n\nCommander\n1 Chulane, Teller of Tales\n\nDeck\n1 Opt', { similar }).lines).toEqual([
      'commander: Chulane, Teller of Tales',
      'main: Opt',
    ]);
  });
});
