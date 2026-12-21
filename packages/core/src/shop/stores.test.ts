import { describe, expect, it } from 'vitest';
import {
  base64Url,
  cardKingdomCarts,
  cardKingdomDeckUrl,
  manaPoolCarts,
  manaPoolDeckUrl,
  refCode,
  storeProductPage,
  storeProductUrl,
} from './stores';
import type { CartLine } from './tcgplayer';

// Placeholder codes: the real ones live only in the deploy's environment.
const REF = 'demo-ref';
const PARTNER = 'demopartner';

const lines: CartLine[] = [
  { name: "Urza's Saga", quantity: 2 },
  { name: 'Fire // Ice', quantity: 1 },
  { name: 'Lim-Dûl the Necromancer', quantity: 1 },
];

/** base64url back to text, as Mana Pool reads it. */
function fromBase64Url(encoded: string): string {
  return Buffer.from(encoded.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8');
}

describe('refCode', () => {
  it.each(['spellchasm', 'mzhmnwu', 'demo-partner_1'])('accepts %s', (raw) => {
    expect(refCode(raw)).toBe(raw);
  });

  it('trims whitespace', () => {
    expect(refCode('  spellchasm\n')).toBe('spellchasm');
  });

  it.each(['', '   ', 'a&utm_source=x', 'spell chasm', 'https://manapool.com/?ref=x', 'x'.repeat(65)])('rejects %j', (raw) => {
    expect(refCode(raw)).toBeNull();
  });

  it('rejects undefined and null', () => {
    expect(refCode(undefined)).toBeNull();
    expect(refCode(null)).toBeNull();
  });
});

describe('base64Url', () => {
  it("matches Mana Pool's example", () => {
    expect(base64Url('4 Plains [M20] 261')).toBe('NCBQbGFpbnMgW00yMF0gMjYx');
  });

  it('uses the URL-safe alphabet without padding', () => {
    const encoded = base64Url('??>>~~ û');
    expect(encoded).not.toMatch(/[+/=]/);
    expect(fromBase64Url(encoded)).toBe('??>>~~ û');
  });
});

describe('manaPoolDeckUrl', () => {
  it('sends the lines one per line, base64url-encoded, with the ref code', () => {
    const url = new URL(manaPoolDeckUrl(lines, REF));
    expect(url.origin + url.pathname).toBe('https://manapool.com/add-deck');
    expect(url.searchParams.get('ref')).toBe(REF);
    expect(fromBase64Url(url.searchParams.get('deck') ?? '')).toBe("2 Urza's Saga\n1 Fire // Ice\n1 Lim-Dûl the Necromancer");
  });
});

describe('cardKingdomDeckUrl', () => {
  it('sends the lines CRLF-separated with the partner and tracking parameters', () => {
    const href = cardKingdomDeckUrl(lines, PARTNER);
    const url = new URL(href);
    expect(url.origin + url.pathname).toBe('https://www.cardkingdom.com/builder');
    expect(url.searchParams.get('partner')).toBe(PARTNER);
    expect(url.searchParams.get('utm_source')).toBe(PARTNER);
    expect(url.searchParams.get('utm_medium')).toBe('affiliate');
    expect(url.searchParams.get('utm_campaign')).toBe(PARTNER);
    expect(url.searchParams.get('c')).toBe("2 Urza's Saga\r\n1 Fire // Ice\r\n1 Lim-Dûl the Necromancer");
  });

  it("writes spaces and line breaks as Card Kingdom's examples do", () => {
    expect(
      cardKingdomDeckUrl(
        [
          { name: 'Gurmag Angler', quantity: 2 },
          { name: 'Snapcaster Mage', quantity: 4 },
        ],
        PARTNER,
      ),
    ).toContain('c=2%20Gurmag%20Angler%0D%0A4%20Snapcaster%20Mage');
  });
});

describe('store carts', () => {
  const hundred: CartLine[] = Array.from({ length: 100 }, (_, i) => ({ name: `Card Number ${i}`, quantity: 1 }));

  it('fit a 100-card deck in one link each', () => {
    expect(manaPoolCarts(hundred, REF)).toHaveLength(1);
    expect(cardKingdomCarts(hundred, PARTNER)).toHaveLength(1);
  });

  it('split a long list into links under the limit, every line kept in order', () => {
    const maxChars = 800;
    const mana = manaPoolCarts(hundred, REF, maxChars);
    const kingdom = cardKingdomCarts(hundred, PARTNER, maxChars);
    expect(mana.length).toBeGreaterThan(1);
    expect(kingdom.length).toBeGreaterThan(1);
    for (const href of [...mana, ...kingdom]) expect(href.length).toBeLessThanOrEqual(maxChars);
    const expected = hundred.map((l) => `1 ${l.name}`);
    expect(mana.flatMap((href) => fromBase64Url(new URL(href).searchParams.get('deck') ?? '').split('\n'))).toEqual(expected);
    expect(kingdom.flatMap((href) => (new URL(href).searchParams.get('c') ?? '').split('\r\n'))).toEqual(expected);
  });

  it('return no links for no lines', () => {
    expect(manaPoolCarts([], REF)).toEqual([]);
    expect(cardKingdomCarts([], PARTNER)).toEqual([]);
  });
});

describe('storeProductPage', () => {
  it("joins Card Kingdom's path to its site", () => {
    expect(storeProductPage('cardkingdom', 'mtg/4th-edition/abomination')).toBe('https://www.cardkingdom.com/mtg/4th-edition/abomination');
  });

  it("keeps Mana Pool's own product pages", () => {
    expect(storeProductPage('manapool', 'https://manapool.com/card/unh/116/ach-hans-run')).toBe(
      'https://manapool.com/card/unh/116/ach-hans-run',
    );
  });

  it('keeps the encoded collector numbers and names in Mana Pool pages', () => {
    const page = 'https://manapool.com/card/oarc/8%E2%98%85/a-display-of-my-dark-power';
    expect(storeProductPage('manapool', page)).toBe(page);
    expect(storeProductPage('manapool', 'https://manapool.com/card/mb2/589/anax-and-cymede-&-kynaios-and-tiro')).toBe(
      'https://manapool.com/card/mb2/589/anax-and-cymede-&-kynaios-and-tiro',
    );
  });

  it.each([
    ['cardkingdom', 'https://evil.example/mtg/x'],
    ['cardkingdom', '//evil.example/mtg/x'],
    ['cardkingdom', 'mtg/../../account'],
    ['cardkingdom', 'catalog/search?x=1'],
    ['cardkingdom', 'mtg/'],
    ['cardkingdom', 'mtg/x?partner=other'],
    ['manapool', 'https://manapool.com.evil.example/card/x'],
    ['manapool', 'http://manapool.com/card/x'],
    ['manapool', 'https://manapool.com/card/x?ref=other'],
    ['manapool', 'https://manapool.com/account'],
    ['manapool', 'card/unh/116/x'],
    ['manapool', ''],
    ['manapool', null],
    ['cardkingdom', 42],
  ] as const)('refuses %s %j', (store, raw) => {
    expect(storeProductPage(store, raw)).toBeNull();
  });
});

describe('storeProductUrl', () => {
  it("credits Mana Pool's page to the ref code", () => {
    expect(storeProductUrl('manapool', 'https://manapool.com/card/unh/116/ach-hans-run', REF)).toBe(
      'https://manapool.com/card/unh/116/ach-hans-run?ref=demo-ref',
    );
  });

  it("credits Card Kingdom's page to the partner, with its partners' tags", () => {
    const url = new URL(storeProductUrl('cardkingdom', 'https://www.cardkingdom.com/mtg/4th-edition/abomination', PARTNER) ?? '');
    expect(url.pathname).toBe('/mtg/4th-edition/abomination');
    expect(Object.fromEntries(url.searchParams)).toEqual({
      partner: PARTNER,
      utm_source: PARTNER,
      utm_medium: 'affiliate',
      utm_campaign: PARTNER,
    });
  });

  it("refuses a page on another store's site", () => {
    expect(storeProductUrl('manapool', 'https://www.cardkingdom.com/mtg/4th-edition/abomination', REF)).toBeNull();
  });
});
