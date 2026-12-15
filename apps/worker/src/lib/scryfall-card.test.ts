import { describe, expect, it } from 'vitest';
import { CARD_COLUMNS, type ScryfallCard, toCardRows } from './scryfall-card';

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
