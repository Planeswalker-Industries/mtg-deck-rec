import { describe, expect, it } from 'vitest';
import type { CardId, CardSummary, IsoDateTime, OracleId, PriceEstimate, RecContext } from '../contract';
import { recContextSchema } from '../contract/schemas';
import type { RankCard, SwapPool } from '../scoring/rank';
import {
  parseStorePriceMap,
  priceAt,
  pricedStoreOf,
  priceFor,
  storeOfPrice,
  storePricing,
  TCGPLAYER_PRICING,
  tcgplayerPriceOf,
  withStore,
  type ListedPrices,
} from './store-pricing';

const TCG_AS_OF = '2026-12-26T00:00:00Z' as IsoDateTime;
const LIST_AS_OF = '2026-12-26T06:00:00Z' as IsoDateTime;
const NONE: ListedPrices = new Map();

const tcg = (usd: number): PriceEstimate => ({ usd, finish: 'foil', asOf: TCG_AS_OF, source: 'scryfall' });
const listedAt = (store: 'manapool' | 'cardkingdom', usd: number): ListedPrices => new Map([[store, { usd, asOf: LIST_AS_OF }]]);

const card = (id: number, price: PriceEstimate | null): CardSummary => ({
  id: id as CardId,
  oracleId: `oracle-${id}` as OracleId,
  name: `Card ${id}`,
  slug: `card-${id}`,
  manaValue: 2,
  manaCost: '{2}',
  typeLine: 'Artifact',
  colorIdentity: '',
  images: null,
  gameChanger: false,
  keywords: [],
  price,
});

describe('priceFor', () => {
  it("is the store's price where it lists the card, TCGplayer's carried beside it", () => {
    expect(priceFor(tcg(2), ['cardkingdom', 'tcgplayer'], listedAt('cardkingdom', 4.5))).toEqual({
      usd: 4.5,
      finish: 'nonfoil',
      asOf: LIST_AS_OF,
      source: 'cardkingdom',
      tcgplayer: tcg(2),
    });
  });

  it("is TCGplayer's own price where the store doesn't list the card", () => {
    const price = tcg(2);
    expect(priceFor(price, ['cardkingdom', 'tcgplayer'], NONE)).toBe(price);
  });

  it("is another store's for a card neither the pick nor TCGplayer prices", () => {
    const price = priceFor(null, ['cardkingdom', 'tcgplayer', 'manapool'], listedAt('manapool', 1));
    expect(price).toMatchObject({ usd: 1, source: 'manapool', tcgplayer: null });
  });

  it('is nothing when no store in the order prices it', () => {
    expect(priceFor(null, ['cardkingdom', 'tcgplayer'], NONE)).toBeNull();
  });
});

describe('priceAt', () => {
  const read = card(1, tcg(2));
  const atKingdom = priceAt(read, ['cardkingdom', 'tcgplayer'], listedAt('cardkingdom', 4.5));

  it('gives the same answer applied twice, and the card itself the second time', () => {
    expect(priceAt(atKingdom, ['cardkingdom', 'tcgplayer'], listedAt('cardkingdom', 4.5))).toBe(atKingdom);
  });

  it('switches store from the same TCGplayer price, and back to the card as read', () => {
    const atManaPool = priceAt(atKingdom, ['manapool', 'tcgplayer'], listedAt('manapool', 1.5));
    expect(atManaPool.price).toMatchObject({ usd: 1.5, source: 'manapool', tcgplayer: tcg(2) });
    expect(priceAt(atManaPool, ['tcgplayer'], NONE)).toEqual(read);
  });

  it('keeps the price a card carries while its lists are on their way', () => {
    expect(priceAt(atKingdom, ['cardkingdom', 'tcgplayer'], NONE)).toBe(atKingdom);
  });

  it('leaves a card alone without a pick', () => {
    expect(priceAt(read, ['tcgplayer'], NONE)).toBe(read);
  });

  it("reads TCGplayer's price and the store from either kind of price", () => {
    expect(tcgplayerPriceOf(atKingdom.price)).toEqual(tcg(2));
    expect(storeOfPrice(atKingdom.price)).toBe('cardkingdom');
    expect(storeOfPrice(read.price)).toBe('tcgplayer');
    expect(tcgplayerPriceOf(null)).toBeNull();
  });
});

describe('the store a request names', () => {
  const context: RecContext = {
    deck: { commanders: [1 as CardId], cards: [] },
    bracket: 3,
    bracketSource: 'user',
    includeGameChangers: false,
    ownership: null,
  };

  it('is the pick while it is on, never TCGplayer', () => {
    expect(pricedStoreOf('cardkingdom', ['tcgplayer', 'cardkingdom'])).toBe('cardkingdom');
    expect(pricedStoreOf('manapool', ['tcgplayer', 'cardkingdom'])).toBeUndefined();
    expect(pricedStoreOf('tcgplayer', ['tcgplayer'])).toBeUndefined();
    expect(pricedStoreOf(null, ['tcgplayer'])).toBeUndefined();
  });

  it('goes on and comes off a context', () => {
    const at = withStore(context, 'manapool');
    expect(at.store).toBe('manapool');
    expect(withStore(at, 'manapool')).toBe(at);
    expect(withStore(at, undefined)).toEqual(context);
    expect(withStore(context, undefined)).toBe(context);
  });

  it('passes the request schema, and TCGplayer is never named', () => {
    expect(recContextSchema.parse({ ...context, store: 'cardkingdom' }).store).toBe('cardkingdom');
    expect(recContextSchema.safeParse({ ...context, store: 'tcgplayer' }).success).toBe(false);
  });
});

describe('parseStorePriceMap', () => {
  it('reads cents into dollars by card', () => {
    const map = parseStorePriceMap({ as_of: LIST_AS_OF, ids: [1, 2], cents: [450, 7] });
    expect(map?.asOf).toBe(LIST_AS_OF);
    expect([...(map?.usd ?? [])]).toEqual([
      [1, 4.5],
      [2, 0.07],
    ]);
  });

  it('is null before the first sync and for anything else', () => {
    expect(parseStorePriceMap({ as_of: null, ids: [], cents: [] })).toBeNull();
    expect(parseStorePriceMap({ as_of: LIST_AS_OF, ids: [1], cents: [] })).toBeNull();
    expect(parseStorePriceMap({ as_of: LIST_AS_OF, ids: ['1'], cents: [2] })).toBeNull();
    expect(parseStorePriceMap(null)).toBeNull();
  });
});

describe('storePricing', () => {
  const ranked = (id: number, usd: number): RankCard => ({
    summary: card(id, tcg(usd)),
    colorIdentity: 0,
    legal: true,
    isBasicLand: false,
  });
  const pricing = storePricing('cardkingdom', { asOf: LIST_AS_OF, usd: new Map([[1, 4.5]]) });

  it('prices a swap pool without touching the one it was given', () => {
    const pool: SwapPool = {
      target: ranked(1, 2),
      corpus: {} as SwapPool['corpus'],
      candidates: [
        { cardId: 1, card: ranked(1, 2), tagSimilarity: 1, stapleScore: 0, functionalTwin: false, matchedTags: [], rates: null },
        { cardId: 2, card: ranked(2, 3), tagSimilarity: 1, stapleScore: 0, functionalTwin: false, matchedTags: [], rates: null },
      ],
    };
    const before = structuredClone(pool);
    const priced = pricing.pool(pool);
    expect(pool).toEqual(before);
    expect(priced.target.summary.price?.usd).toBe(4.5);
    expect(priced.candidates.map((c) => c.card.summary.price?.usd)).toEqual([4.5, 3]);
    expect(priced.candidates[1]?.card).toBe(pool.candidates[1]?.card);
  });

  it('changes nothing without a pick', () => {
    const cards = new Map([[1, ranked(1, 2)]]);
    expect(TCGPLAYER_PRICING.ranks(cards)).toBe(cards);
  });
});
