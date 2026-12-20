import { splitByLength, type CartLine } from './tcgplayer';

// Mana Pool and Card Kingdom deck links (owner, 2026-12-20): a whole list sent to each store's deck importer, carrying
// the owner's referral code. Pure: the web app passes in the codes it read from its environment, so the public repo
// carries none. Links never decide which cards are suggested or how they rank.

export const MANA_POOL_ORIGIN = 'https://manapool.com';
export const CARD_KINGDOM_ORIGIN = 'https://www.cardkingdom.com';
/**
 * Longest store deck link. Neither store publishes a limit; 8,000 stays under the common 8 KB request line, and a
 * 100-card deck is about 2,500 (Mana Pool) to 4,000 (Card Kingdom) characters, so most decks fit one link.
 */
export const MAX_STORE_URL_CHARS = 8000;

/** A referral code as the stores issue them (`spellchasm`, `mzhmnwu`): letters, digits, `-` and `_`. */
const REF_CODE = /^[A-Za-z0-9_-]{1,64}$/;
/** Mana Pool reads its deck one card per line. */
const MANA_POOL_LINE_BREAK = '\n';
/** Card Kingdom's deck builder wants its cards separated by CRLF. */
const CARD_KINGDOM_LINE_BREAK = '\r\n';
/** The Google Analytics medium Card Kingdom asks its partners to send. */
const CARD_KINGDOM_UTM_MEDIUM = 'affiliate';

/** The referral code, or null when `raw` is unset or not one (anything else could inject URL parameters). */
export function refCode(raw: string | undefined | null): string | null {
  const value = raw?.trim();
  return value && REF_CODE.test(value) ? value : null;
}

function deckText(lines: readonly CartLine[], lineBreak: string): string {
  return lines.map((l) => `${l.quantity} ${l.name}`).join(lineBreak);
}

/** UTF-8 bytes as unpadded base64url, the encoding Mana Pool's `deck` parameter takes. */
export function base64Url(text: string): string {
  const bytes = new TextEncoder().encode(text);
  const binary = Array.from(bytes, (byte) => String.fromCharCode(byte)).join('');
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=/g, '');
}

/** Mana Pool's deck importer prefilled with `<qty> <Name>` lines, credited to `ref`. */
export function manaPoolDeckUrl(lines: readonly CartLine[], ref: string): string {
  return `${MANA_POOL_ORIGIN}/add-deck?deck=${base64Url(deckText(lines, MANA_POOL_LINE_BREAK))}&ref=${encodeURIComponent(ref)}`;
}

/** Card Kingdom's deck builder prefilled with `<qty> <Name>` lines, credited to `partner` and tagged as its partners' links are. */
export function cardKingdomDeckUrl(lines: readonly CartLine[], partner: string): string {
  const params = new URLSearchParams({
    partner,
    utm_source: partner,
    utm_medium: CARD_KINGDOM_UTM_MEDIUM,
    utm_campaign: partner,
  });
  // `c` by hand: URLSearchParams writes spaces as `+`, and Card Kingdom's examples use `%20`.
  return `${CARD_KINGDOM_ORIGIN}/builder?${params.toString()}&c=${encodeURIComponent(deckText(lines, CARD_KINGDOM_LINE_BREAK))}`;
}

/** The lines as Mana Pool deck links, split so no link is too long. */
export function manaPoolCarts(lines: readonly CartLine[], ref: string, maxChars = MAX_STORE_URL_CHARS): string[] {
  return splitByLength(lines, (part) => manaPoolDeckUrl(part, ref), maxChars);
}

/** The lines as Card Kingdom deck builder links, split so no link is too long. */
export function cardKingdomCarts(lines: readonly CartLine[], partner: string, maxChars = MAX_STORE_URL_CHARS): string[] {
  return splitByLength(lines, (part) => cardKingdomDeckUrl(part, partner), maxChars);
}
