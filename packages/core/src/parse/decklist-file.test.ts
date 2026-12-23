import { describe, expect, it } from 'vitest';
import { parseDecklist } from './decklist';
import { decklistFromFile } from './decklist-file';

const dek = (cards: [name: string, quantity: number, sideboard: boolean][]) =>
  `<?xml version="1.0" encoding="utf-8"?>\n<Deck>\n  <NetDeckID>0</NetDeckID>\n${cards
    .map(
      ([name, quantity, side], i) =>
        `  <Cards CatID="${i + 1}" Quantity="${quantity}" Sideboard="${side}" Name="${name}" Annotation="0" />`,
    )
    .join('\n')}\n</Deck>`;

describe('decklistFromFile', () => {
  it('turns a CSV export into quantity, name and printing', () => {
    const csv =
      'Name,Set code,Collector number,Foil,Quantity,Scryfall ID\nSol Ring,C21,263,normal,1,\n"Page, Loose Leaf",SOS,250,normal,2,\n';
    expect(decklistFromFile(csv)).toBe('1 Sol Ring (C21) 263\n2 Page, Loose Leaf (SOS) 250');
  });

  it('adds copies of the same card that arrived on separate rows', () => {
    const csv = 'Name,Set code,Foil,Quantity\nSol Ring,C21,foil,1\nSol Ring,LTC,normal,2\n';
    expect(decklistFromFile(csv)).toBe('3 Sol Ring');
  });

  it('leaves a text decklist alone, so its sections survive', () => {
    const text = 'Commander\n1 Liesa, Forgotten Archangel\n\nDeck\n1 Sol Ring (C21) 263';
    expect(decklistFromFile(text)).toBe(text);
  });

  it('adds two printings together under the first one', () => {
    const csv = 'Quantity,Name,Edition Code,Collector Number\n4,Forest,LTR,280\n3,Forest,MH3,319\n';
    expect(decklistFromFile(csv)).toBe('7 Forest (LTR) 280');
  });

  it("keeps an Archidekt deck's commander and leaves its maybeboard, sideboard and tokens out of the deck", () => {
    const csv =
      'Quantity,Name,Category,Edition Code,Collector Number\n' +
      '1,"Liesa, Forgotten Archangel",Commander{top},mid,232\n' +
      '1,Sol Ring,"Ramp,Artifact",c21,263\n' +
      '1,Arcane Signet,Maybeboard{noDeck},,\n' +
      '1,Swords to Plowshares,Sideboard,,\n' +
      '1,Lightning Greaves,Wishlist{noDeck},,\n' +
      '2,Spirit,Tokens & Extras,,\n';
    const text = decklistFromFile(csv);
    expect(text).toBe(
      'Commander\n1 Liesa, Forgotten Archangel (MID) 232\n\nDeck\n1 Sol Ring (C21) 263\n\n' +
        'Sideboard\n1 Swords to Plowshares\n\nMaybeboard\n1 Arcane Signet\n1 Lightning Greaves',
    );
    expect(parseDecklist(text).lines.map((l) => [l.name, l.section])).toEqual([
      ['Liesa, Forgotten Archangel', 'commander'],
      ['Sol Ring', 'main'],
      ['Swords to Plowshares', 'sideboard'],
      ['Arcane Signet', 'maybeboard'],
      ['Lightning Greaves', 'maybeboard'],
    ]);
  });

  it('reads a TappedOut deck CSV, whose commander has a column of its own', () => {
    const csv =
      'Board,Qty,Name,Printing,Foil,Alter,Signed,Condition,Language,Commander\r\n' +
      'main,1,"Liesa, Forgotten Archangel",MID,,,,,,True\r\n' +
      'main,1,Sol Ring,,,,,,,\r\n' +
      'side,1,Arcane Signet,,,,,,,\r\n' +
      'acquire,1,Lightning Greaves,,,,,,,\r\n';
    expect(decklistFromFile(csv)).toBe(
      'Commander\n1 Liesa, Forgotten Archangel\n\nDeck\n1 Sol Ring\n\nSideboard\n1 Arcane Signet\n\nMaybeboard\n1 Lightning Greaves',
    );
  });

  it('keeps a row whose quantity it cannot read as a line that matches no card', () => {
    const text = decklistFromFile('Quantity,Name\n1,Sol Ring\ntwo,Arcane Signet\n');
    expect(text).toBe('1 Sol Ring\n1 Arcane Signet (quantity "two" unreadable)');
    expect(parseDecklist(text).lines[1]?.name).toBe('Arcane Signet (quantity "two" unreadable)');
  });

  it('reads tab separated text, as a spreadsheet pastes it', () => {
    expect(decklistFromFile('Quantity\tName\n1\tPage, Loose Leaf\n2\tSol Ring')).toBe('1 Page, Loose Leaf\n2 Sol Ring');
  });

  it('reads a Magic Online file, with the one-card sideboard as the commander', () => {
    expect(
      decklistFromFile(
        dek([
          ['Sol Ring', 1, false],
          ['Swamp', 30, false],
          ['Liesa, Forgotten Archangel', 1, true],
        ]),
      ),
    ).toBe('Commander\n1 Liesa, Forgotten Archangel\n\nDeck\n1 Sol Ring\n30 Swamp');
  });

  it('leaves a full Magic Online sideboard a sideboard', () => {
    expect(
      decklistFromFile(
        dek([
          ['Sol Ring', 1, false],
          ['Duress', 3, true],
          ['Negate', 1, true],
        ]),
      ),
    ).toBe('Deck\n1 Sol Ring\n\nSideboard\n3 Duress\n1 Negate');
  });
});
