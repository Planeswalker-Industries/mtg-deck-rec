import { describe, expect, it } from 'vitest';
import type { CardId, CollectionPrintingDetail, PrintingId } from '../contract';
import { collectionValue, ownedPrintings, printingImageUrl, shownPrinting } from './printings';

const CARD = 7 as CardId;
const A = '11111111-1111-4111-8111-111111111111' as PrintingId;
const B = '22222222-2222-4222-8222-222222222222' as PrintingId;

const detail = (id: PrintingId, setCode: string, nonfoil: number | null, foil: number | null): CollectionPrintingDetail => ({
  id,
  cardId: CARD,
  setCode,
  collectorNumber: '1',
  artist: null,
  prices: { nonfoil, foil, etched: null },
});
const details = new Map([
  [A, detail(A, 'C21', 1.5, 3)],
  [B, detail(B, 'SLD', 20, null)],
]);

describe('ownedPrintings', () => {
  it('prices each printing at its finish, most valuable first', () => {
    const owned = ownedPrintings(
      [
        { printingId: A, finish: 'nonfoil', quantity: 3 },
        { printingId: A, finish: 'foil', quantity: 1 },
        { printingId: B, finish: 'nonfoil', quantity: 1 },
      ],
      details,
      null,
    );
    expect(owned.map((p) => [p.setCode, p.finish, p.price])).toEqual([
      ['SLD', 'nonfoil', 20],
      ['C21', 'foil', 3],
      ['C21', 'nonfoil', 1.5],
    ]);
  });
  it('falls back to the card price where a printing has none, and unpriced ones go last', () => {
    const owned = ownedPrintings(
      [
        { printingId: B, finish: 'foil', quantity: 5 },
        { printingId: A, finish: 'nonfoil', quantity: 1 },
        { printingId: null, finish: 'nonfoil', quantity: 2 },
      ],
      details,
      null,
    );
    expect(owned.map((p) => [p.printingId, p.price])).toEqual([
      [A, 1.5],
      [B, null],
      [null, null],
    ]);
    const withCardPrice = ownedPrintings([{ printingId: null, finish: 'nonfoil', quantity: 2 }], details, 0.75);
    expect(withCardPrice[0]?.price).toBe(0.75);
  });
  it('breaks a price tie by copies', () => {
    const owned = ownedPrintings(
      [
        { printingId: A, finish: 'foil', quantity: 1 },
        { printingId: null, finish: 'nonfoil', quantity: 4 },
      ],
      details,
      3,
    );
    expect(owned[0]?.printingId).toBeNull();
  });
});

describe('shownPrinting', () => {
  const owned = ownedPrintings(
    [
      { printingId: A, finish: 'nonfoil', quantity: 3 },
      { printingId: B, finish: 'nonfoil', quantity: 1 },
    ],
    details,
    null,
  );
  it('shows the most valuable without a choice', () => {
    expect(shownPrinting(owned, null)?.printingId).toBe(B);
  });
  it('shows the chosen printing while it is still owned', () => {
    expect(shownPrinting(owned, { printingId: A, finish: 'nonfoil' })?.printingId).toBe(A);
    expect(shownPrinting(owned, { printingId: A, finish: 'foil' })?.printingId).toBe(B);
  });
});

describe('collectionValue', () => {
  it('adds every copy at its own price, skipping unpriced copies', () => {
    const owned = ownedPrintings(
      [
        { printingId: A, finish: 'nonfoil', quantity: 3 },
        { printingId: A, finish: 'foil', quantity: 1 },
        { printingId: B, finish: 'foil', quantity: 2 },
      ],
      details,
      null,
    );
    expect(collectionValue([owned])).toBeCloseTo(3 * 1.5 + 3);
  });
});

describe('printingImageUrl', () => {
  it('swaps the Scryfall id in an image URL for the printing', () => {
    const url = 'https://cards.scryfall.io/normal/front/f/c/fc817e07-c1f3-469f-9cf7-0945dea7400f.jpg?1793021181';
    expect(printingImageUrl(url, A)).toBe(`https://cards.scryfall.io/normal/front/1/1/${A}.jpg`);
  });
  it('keeps the face', () => {
    const url = 'https://cards.scryfall.io/large/back/a/b/abcdef01-2345-4678-9abc-def012345678.jpg?1';
    expect(printingImageUrl(url, B)).toBe(`https://cards.scryfall.io/large/back/2/2/${B}.jpg`);
  });
  it('leaves a URL it does not recognise alone', () => {
    expect(printingImageUrl('https://example.com/card.png', A)).toBe('https://example.com/card.png');
  });
});
