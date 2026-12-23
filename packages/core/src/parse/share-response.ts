/**
 * Share-link imports fetch a deck or collection link a user pasted (`DECK_SITES` lists the sites).
 * These helpers classify what came back, so a bot-protection block can switch that site's imports off instead of
 * being retried or worked around.
 */

export type ShareResponseKind = 'ok' | 'bot_blocked' | 'not_public' | 'not_found' | 'moved' | 'rate_limited' | 'unavailable';

export interface ShareResponseFacts {
  status: number;
  headers: { get(name: string): string | null };
  /** The start of the body is enough; challenge pages identify themselves early. */
  body: string;
  /** What the site normally answers this request with. */
  expects: 'json' | 'html' | 'text';
}

/** Titles of bot-protection pages. The whole title, so no deck's name or description can stand in for one. */
const CHALLENGE_TITLES = [/<title>\s*just a moment\.\.\.\s*<\/title>/i, /<title>\s*attention required!\s*\|\s*cloudflare\s*<\/title>/i];

/**
 * Text elsewhere on those pages. Not looked for on a page that answered normally: a deck's description can hold any of
 * it, and one player's words must not switch a site off for everyone.
 */
const CHALLENGE_MARKERS = [
  // Not "scripts/jsd/", the passive script Cloudflare adds to the ordinary pages of AetherHub and Deckstats.
  /\/cdn-cgi\/challenge-platform\/(?!scripts\/jsd\/)/i,
  /\bcf[-_]chl[-_]/i,
  /cf-browser-verification/i,
];

/**
 * Text on the page Cloudflare refuses a visitor with ("error code: 1010", "Error 1020: Access denied"), as HTML, plain
 * text or JSON. It comes with a 403, and is looked for only there: a deck's own words can hold any of it.
 */
const BLOCK_PAGE_MARKERS = [/\berror code: 10\d\d\b/i, /\bcf-error-details\b/i, /"cloudflare_error"\s*:\s*true\b/i];
const FORBIDDEN = 403;

/** Statuses that count as a block when they don't come back in the site's usual format. */
const BLOCK_STATUSES = new Set([FORBIDDEN, 409]);

const isSuccess = (status: number) => status >= 200 && status < 300;

function looksLikeBlock({ status, headers, body }: ShareResponseFacts): boolean {
  if (/challenge/i.test(headers.get('cf-mitigated') ?? '')) return true;
  if (status === FORBIDDEN && BLOCK_PAGE_MARKERS.some((marker) => marker.test(body))) return true;
  if (CHALLENGE_TITLES.some((title) => title.test(body))) return true;
  return !isSuccess(status) && CHALLENGE_MARKERS.some((marker) => marker.test(body));
}

/**
 * Sorts a share-link response. A Cloudflare challenge is a block at any status, and its block page at 403. Any other
 * 403 or 409 is a block when the site answered in a different format than usual (an HTML page where its API returns
 * JSON); in the usual format it means the list is private or unavailable to anyone, so it only affects that link.
 */
export function classifyShareResponse(facts: ShareResponseFacts): ShareResponseKind {
  if (looksLikeBlock(facts)) return 'bot_blocked';

  const { status, headers, expects } = facts;
  const contentType = headers.get('content-type') ?? '';
  const unusualFormat = expects === 'json' ? !/json/i.test(contentType) : false;

  if (BLOCK_STATUSES.has(status)) return unusualFormat ? 'bot_blocked' : 'not_public';
  if (status === 404 || status === 410) return 'not_found';
  // A 400 in the API's own JSON is the API refusing that id: Archidekt's collection export answers an unknown
  // collection with 400 {"error":"No collection found."}. Anything else at 400 stays an outage, not a missing list.
  if (status === 400 && expects === 'json' && !unusualFormat) return 'not_found';
  if (status === 429) return 'rate_limited';
  if (isSuccess(status)) return 'ok';
  // A redirect, which is never followed: the deck was renamed, or the site sends a private one to its sign-in page.
  if (status >= 300 && status < 400) return 'moved';
  return 'unavailable';
}

const CHARSET = /charset\s*=\s*"?([^";\s]+)/i;

/** A response's text in the encoding it names: MTGTop8 sends Latin-1, where "Lim-Dûl's Vault" isn't valid UTF-8. */
export function decodeShareBody(bytes: ArrayBuffer | Uint8Array, contentType: string | null): string {
  try {
    return new TextDecoder(CHARSET.exec(contentType ?? '')?.[1] ?? 'utf-8').decode(bytes);
  } catch {
    // A label no decoder knows.
    return new TextDecoder().decode(bytes);
  }
}
