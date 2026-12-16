import { describe, expect, it } from 'vitest';
import type { CardId, CardSummary, ParsedLine, PrintingId, ResolvedLine } from '../contract';
import { cardAsPrinting } from '../collection/printings';
import { parseDecklist } from '../parse/decklist';
import { decklistFor } from './journey';
import { deckPrintings, listedPrintings } from './listed-printings';

const SOL = 5 as CardId;
const BOLT = 6 as CardId;
const SOL_C21 = '0afa0e33-4804-4b00-b625-c2d6b61090fc' as PrintingId;
const SOL_IMAGE = 'https://cards.scryfall.io/normal/front/1/2/12345678-1234-4234-8234-123456789abc.jpg?1700000000';

const card = (id: CardId, name: string, overrides: Partial<CardSummary> = {}): CardSummary => ({
  id,
  oracleId: `oracle-${id}` as CardSummary['oracleId'],
  name,
  slug: name.toLowerCase().replace(/ /g, '-'),
  manaCost: '',
  manaValue: 1,
  typeLine: 'Artifact',
  colorIdentity: '',
  images: null,
  gameChanger: false,
  released: true,
  price: null,
  keywords: [],
  ...overrides,
});

const line = (overrides: Partial<ParsedLine>): ParsedLine => ({
  lineNo: 1,
  raw: '',
  quantity: 1,
  name: '',
  section: 'main',
  flags: [],
  ...overrides,
});

const resolved = (parsed: Partial<ParsedLine>, c: CardSummary, printingId?: PrintingId): ResolvedLine => ({
  line: line(parsed),
  resolution: { status: 'resolved', card: c, via: 'exact', ...(printingId ? { printingId } : {}) },
});

describe('listedPrintings', () => {
  it("keeps a line's printing with the set code and number that named it", () => {
    const listed = listedPrintings([
      resolved({ name: 'Sol Ring', setCode: 'C21', collectorNumber: '263' }, card(SOL, 'Sol Ring'), SOL_C21),
      resolved({ name: 'Lightning Bolt' }, card(BOLT, 'Lightning Bolt')),
    ]);
    expect([...listed]).toEqual([[SOL, { printingId: SOL_C21, setCode: 'C21', collectorNumber: '263' }]]);
  });

  it('names none for a line the server found no printing for', () => {
    expect(listedPrintings([resolved({ name: 'Sol Ring', setCode: 'C21', collectorNumber: '999' }, card(SOL, 'Sol Ring'))]).size).toBe(0);
  });
});

describe('deckPrintings', () => {
  it('sends only the printings of cards the deck still holds', () => {
    const listed = new Map([[SOL, { printingId: SOL_C21, setCode: 'C21', collectorNumber: '263' }]]);
    expect(deckPrintings({ commanders: [], cards: [{ cardId: SOL, quantity: 1, section: 'main' }] }, listed)).toEqual([
      { cardId: SOL, printingId: SOL_C21 },
    ]);
    expect(deckPrintings({ commanders: [], cards: [{ cardId: BOLT, quantity: 1, section: 'main' }] }, listed)).toEqual([]);
  });
});

describe('decklistFor with listed printings', () => {
  it('writes a listed printing back onto its line, so the parser reads it again', () => {
    const listed = new Map([[SOL, { printingId: SOL_C21, setCode: 'C21', collectorNumber: '263' }]]);
    const names = new Map([
      [SOL, 'Sol Ring'],
      [BOLT, 'Lightning Bolt'],
    ]);
    const text = decklistFor(
      {
        commanders: [],
        cards: [
          { cardId: SOL, quantity: 1, section: 'main' },
          { cardId: BOLT, quantity: 1, section: 'main' },
        ],
      },
      (id) => names.get(id) ?? null,
      listed,
    );
    expect(text).toContain('1 Sol Ring (C21) 263');
    expect(text).toContain('1 Lightning Bolt\n');
    const sol = parseDecklist(text).lines.find((l) => l.name === 'Sol Ring');
    expect(sol).toMatchObject({ setCode: 'C21', collectorNumber: '263' });
  });
});

describe('cardAsPrinting', () => {
  it("shows the printing's images and artist, keeping the card's price", () => {
    const set = { small: SOL_IMAGE, normal: SOL_IMAGE, large: SOL_IMAGE, artCrop: SOL_IMAGE };
    const sol = card(SOL, 'Sol Ring', { images: { front: set, back: null }, artist: 'Mark Tedin' });
    const shown = cardAsPrinting(sol, { printingId: SOL_C21, artist: 'Mike Bierek' });
    expect(shown.images?.front.normal).toBe(`https://cards.scryfall.io/normal/front/0/a/${SOL_C21}.jpg`);
    expect(shown.artist).toBe('Mike Bierek');
    expect(shown.price).toBe(sol.price);
  });

  it("drops the card's artist when the printing's is unknown", () => {
    const shown = cardAsPrinting(card(SOL, 'Sol Ring', { artist: 'Mark Tedin' }), { printingId: SOL_C21, artist: null });
    expect(shown.artist).toBeUndefined();
  });
});
