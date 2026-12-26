import { describe, expect, it } from 'vitest';
import {
  CARD_COLUMNS,
  NON_DECK_LAYOUTS,
  rarityCode,
  type ScryfallCard,
  type ScryfallPrinting,
  toCardRows,
  TOKEN_LAYOUTS,
  toTokenPrintingRow,
} from './scryfall-card';

const PRICES_AS_OF = '2026-12-14T00:00:00Z';

/** A synthetic Scryfall card: an artifact with nothing special about it. */
const synthetic = (overrides: Partial<ScryfallCard> = {}): ScryfallCard => ({
  id: '00000000-0000-4000-8000-000000000001',
  oracle_id: '00000000-0000-4000-8000-000000000002',
  name: 'Synthetic Relic',
  lang: 'en',
  layout: 'normal',
  cmc: 1,
  mana_cost: '{1}',
  type_line: 'Artifact',
  oracle_text: '{T}: Add {C}.',
  color_identity: [],
  legalities: { commander: 'legal' },
  games: ['paper'],
  prices: { usd: '1.00', usd_foil: null, usd_etched: null },
  scryfall_uri: 'https://example.test/card',
  ...overrides,
});

describe('toCardRows and the Game Changer flag (T141)', () => {
  it("writes Scryfall's flag to scryfall_game_changer only", () => {
    const row = toCardRows(synthetic({ game_changer: true }), PRICES_AS_OF)?.card;
    expect(row?.scryfall_game_changer).toBe(true);
    expect(row).not.toHaveProperty('game_changer');
    expect(toCardRows(synthetic(), PRICES_AS_OF)?.card.scryfall_game_changer).toBe(false);
  });

  it('never stages cards.game_changer, which our list sets', () => {
    expect(CARD_COLUMNS).toContain('scryfall_game_changer');
    expect(CARD_COLUMNS).not.toContain('game_changer');
  });

  it("puts Scryfall's flag in the content hash", () => {
    const off = toCardRows(synthetic(), PRICES_AS_OF)?.card.content_hash;
    const on = toCardRows(synthetic({ game_changer: true }), PRICES_AS_OF)?.card.content_hash;
    expect(off?.equals(on ?? Buffer.alloc(0))).toBe(false);
  });
});

describe('toTokenPrintingRow', () => {
  const imageUris = (label: string) => ({
    small: `${label}/small`,
    normal: `${label}/normal`,
    large: `${label}/large`,
    art_crop: `${label}/art`,
  });
  const imageSet = (label: string) => ({
    small: `${label}/small`,
    normal: `${label}/normal`,
    large: `${label}/large`,
    artCrop: `${label}/art`,
  });
  const token = (overrides: Partial<ScryfallPrinting> = {}): ScryfallPrinting => ({
    ...synthetic({ layout: 'token', name: 'Synthetic Token', type_line: 'Token Creature — Synthetic', image_uris: imageUris('front') }),
    set: 'tzzt',
    set_name: 'Synthetic Tokens',
    set_type: 'token',
    collector_number: '7a',
    finishes: ['nonfoil', 'foil'],
    promo: false,
    oversized: false,
    digital: false,
    tcgplayer_id: 123,
    ...overrides,
  });

  it('keeps a token as its exact printing, with that printing’s images', () => {
    expect(toTokenPrintingRow(token())).toMatchObject({
      id: '00000000-0000-4000-8000-000000000001',
      name: 'Synthetic Token',
      type_line: 'Token Creature — Synthetic',
      set_code: 'TZZT',
      collector_number: '7a',
      finishes: ['nonfoil', 'foil'],
      tcgplayer_id: 123,
      images: { front: imageSet('front'), back: null },
    });
  });

  it('keeps both faces of a two-faced token', () => {
    const row = toTokenPrintingRow(
      token({
        layout: 'double_faced_token',
        name: 'One // Two',
        type_line: undefined,
        image_uris: undefined,
        tcgplayer_id: undefined,
        card_faces: [
          { name: 'One', type_line: 'Token Artifact', image_uris: imageUris('one') },
          { name: 'Two', type_line: 'Token Creature', image_uris: imageUris('two') },
        ],
      }),
    );
    expect(row?.images).toEqual({ front: imageSet('one'), back: imageSet('two') });
    expect(row?.type_line).toBe('Token Artifact // Token Creature');
    expect(row?.tcgplayer_id).toBeNull();
  });

  it('takes English paper tokens and emblems with an image, nothing else', () => {
    expect(toTokenPrintingRow(token({ layout: 'emblem' }))).not.toBeNull();
    expect(toTokenPrintingRow(token({ lang: 'de' }))).toBeNull();
    expect(toTokenPrintingRow(token({ digital: true }))).toBeNull();
    expect(toTokenPrintingRow(token({ games: ['arena'] }))).toBeNull();
    expect(toTokenPrintingRow(token({ image_uris: undefined }))).toBeNull();
    for (const layout of ['normal', 'art_series', 'planar']) expect(toTokenPrintingRow(token({ layout }))).toBeNull();
  });

  it('hashes what the row holds and not the price', () => {
    const hash = (overrides?: Partial<ScryfallPrinting>) => toTokenPrintingRow(token(overrides))?.content_hash.toString('hex');
    expect(hash({ prices: { usd: '9.99', usd_foil: null, usd_etched: null } })).toBe(hash());
    expect(hash({ image_uris: imageUris('new') })).not.toBe(hash());
  });

  it('keeps every token layout out of the card catalog', () => {
    for (const layout of TOKEN_LAYOUTS) {
      expect(NON_DECK_LAYOUTS.has(layout)).toBe(true);
      expect(toCardRows(token({ layout }), PRICES_AS_OF)).toBeNull();
    }
  });
});

describe('what code search reads from a card', () => {
  const face = (name: string, colors?: string[]) => ({ name, type_line: 'Creature', oracle_text: '', ...(colors ? { colors } : {}) });

  it('takes the colors from the faces when Scryfall gives the card none', () => {
    const card = synthetic({ layout: 'modal_dfc', card_faces: [face('Front', ['U']), face('Back', ['B', 'R'])] });
    expect(toCardRows(card, PRICES_AS_OF)?.card.colors).toBe(2 | 4 | 8);
  });

  it("keeps the card's own colors where it has them, and none where neither does", () => {
    const split = synthetic({ layout: 'split', colors: ['R'], card_faces: [face('One'), face('Two')] });
    expect(toCardRows(split, PRICES_AS_OF)?.card.colors).toBe(8);
    expect(toCardRows(synthetic(), PRICES_AS_OF)?.card.colors).toBeNull();
  });

  it('numbers rarities from common', () => {
    // Lowest first, so r> and r< compare the numbers: special sits between rare and mythic.
    expect(['common', 'uncommon', 'rare', 'special', 'mythic', 'bonus'].map(rarityCode)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(rarityCode(undefined)).toBeNull();
    expect(rarityCode('promo')).toBeNull();
  });
});
