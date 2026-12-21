import { describe, expect, it } from 'vitest';
import { cardKingdomPriceList, manaPoolPriceList } from './store-price-lists';

const A = 'a363bc91-8278-448e-9d5c-564e4b51eb62';
const B = 'e5cfaefb-764c-4c56-bdb3-5f0375168597';

describe('cardKingdomPriceList', () => {
  const ck = (rows: object[]) => cardKingdomPriceList({ meta: { created_at: '2026-12-20 10:08:33' }, data: rows });
  const sku = (over: object) => ({
    scryfall_id: A,
    is_foil: 'false',
    price_retail: '0.35',
    qty_retail: 30,
    url: 'mtg/4th-edition/abomination',
    ...over,
  });
  const usd = (list: ReturnType<typeof ck>) => Object.fromEntries([...list.prices].map(([id, p]) => [id, p.usd]));

  it('keeps the lowest in-stock non-foil price per printing', () => {
    const list = ck([sku({}), sku({ price_retail: '0.25' }), sku({ scryfall_id: B, price_retail: '1.99' })]);
    expect(usd(list)).toEqual({ [A]: 0.25, [B]: 1.99 });
    expect(list).toMatchObject({ rows: 3, malformed: 0 });
  });

  it('leaves out foils and SKUs with no retail stock', () => {
    const list = ck([sku({ is_foil: 'true', price_retail: '0.10' }), sku({ qty_retail: 0, price_retail: '0.05' }), sku({})]);
    expect(list.prices.get(A)?.usd).toBe(0.35);
  });

  it("keeps the cheapest SKU's product page, on Card Kingdom's site", () => {
    const list = ck([sku({ price_retail: '0.50', url: 'mtg/alpha/abomination' }), sku({ price_retail: '0.35' })]);
    expect(list.prices.get(A)).toEqual({ usd: 0.35, url: 'https://www.cardkingdom.com/mtg/4th-edition/abomination' });
  });

  it("keeps a price whose page is missing or not Card Kingdom's, without a page", () => {
    const list = ck([sku({ url: 'https://evil.example/mtg/x' }), sku({ scryfall_id: B, url: undefined })]);
    expect(list.prices.get(A)).toEqual({ usd: 0.35, url: null });
    expect(list.prices.get(B)).toEqual({ usd: 0.35, url: null });
    expect(list.malformed).toBe(0);
  });

  it('prefers a page between equal prices', () => {
    const list = ck([sku({ url: null }), sku({})]);
    expect(list.prices.get(A)?.url).toBe('https://www.cardkingdom.com/mtg/4th-edition/abomination');
  });

  it('takes a zero or empty price as no price', () => {
    const list = ck([sku({ price_retail: '' }), sku({ price_retail: '0.00' })]);
    expect(list.prices.size).toBe(0);
    expect(list.malformed).toBe(0);
  });

  it('leaves out SKUs with no Scryfall id without counting them as unreadable', () => {
    const list = ck([sku({ scryfall_id: null }), sku({ scryfall_id: '' }), sku({ scryfall_id: undefined }), sku({})]);
    expect(list).toMatchObject({ rows: 4, malformed: 0 });
    expect(list.prices.size).toBe(1);
  });

  it('counts rows it cannot read', () => {
    const list = ck([sku({ scryfall_id: 'nope' }), sku({ price_retail: 'free' }), sku({ scryfall_id: 42 }), sku({})]);
    expect(list).toMatchObject({ rows: 4, malformed: 3 });
    expect(list.prices.size).toBe(1);
  });

  it('reads nothing from a list of the wrong shape', () => {
    expect(cardKingdomPriceList({ data: 'x' })).toMatchObject({ rows: 0, malformed: 0 });
    expect(cardKingdomPriceList(null).prices.size).toBe(0);
  });
});

describe('manaPoolPriceList', () => {
  const mp = (rows: object[]) => manaPoolPriceList({ meta: { as_of: '2026-12-20T17:00:00Z' }, data: rows });
  const single = (over: object) => ({
    scryfall_id: A,
    price_cents: 125,
    is_oversized: false,
    promo_types: [],
    url: 'https://manapool.com/card/4ed/117/abomination',
    ...over,
  });

  it('reads cents as dollars, the lowest per printing, with the export date', () => {
    const list = mp([single({}), single({ price_cents: 99 }), single({ scryfall_id: B, price_cents: 1000 })]);
    expect(Object.fromEntries([...list.prices].map(([id, p]) => [id, p.usd]))).toEqual({ [A]: 0.99, [B]: 10 });
    expect(list.asOf).toBe('2026-12-20T17:00:00.000Z');
  });

  it('leaves out foil-only, oversized and thick display cards, double-faced tokens and zero prices', () => {
    const list = mp([
      single({ price_cents: null }),
      single({ scryfall_id: B, is_oversized: true }),
      single({ scryfall_id: B, promo_types: ['thick'] }),
      single({ scryfall_id: null }),
      single({ price_cents: 0 }),
    ]);
    expect(list.prices.size).toBe(0);
    expect(list.malformed).toBe(0);
  });

  it('counts rows it cannot read', () => {
    const list = mp([single({ scryfall_id: 'x' }), single({ price_cents: '12' }), single({ price_cents: -1 })]);
    expect(list.malformed).toBe(3);
  });

  it("keeps the printing's page only when it is on Mana Pool", () => {
    expect(mp([single({})]).prices.get(A)?.url).toBe('https://manapool.com/card/4ed/117/abomination');
    expect(mp([single({ url: 'https://evil.example/card/x' })]).prices.get(A)).toEqual({ usd: 1.25, url: null });
  });

  it('has no date when the export gives none', () => {
    expect(manaPoolPriceList({ data: [] }).asOf).toBeNull();
  });
});
