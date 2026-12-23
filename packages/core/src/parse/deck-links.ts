import type { DeckLinkSource } from '../contract';
import { aetherhubDecklist } from './aetherhub';
import { archidektDeckId, archidektDecklist } from './archidekt';
import { archidektCollectionId } from './collection-link';
import { deckboxDecklist } from './deckbox';
import { deckstatsDecklist } from './deckstats';
import { edhrecAverageDecklist } from './edhrec-average';
import { parseJson } from './linked-deck';
import { mtgtop8Decklist } from './mtgtop8';
import { scryfallDecklist } from './scryfall-deck';

/**
 * Sites whose links are never fetched: they block apps (Moxfield, MTGGoldfish, TappedOut), their robots.txt disallows
 * deck pages (TCGplayer), or they publish no link to build against (ManaBox). The player exports from them instead.
 */
export type ExportOnlySite = 'moxfield' | 'mtggoldfish' | 'tappedout' | 'manabox' | 'tcgplayer';
export type ShareSite = DeckLinkSource | ExportOnlySite;

/** The sites' own spellings. */
export const SHARE_SITE_NAMES: Readonly<Record<ShareSite, string>> = {
  archidekt: 'Archidekt',
  deckstats: 'Deckstats',
  mtgtop8: 'MTGTop8',
  deckbox: 'Deckbox',
  edhrec: 'EDHREC',
  aetherhub: 'AetherHub',
  scryfall: 'Scryfall',
  moxfield: 'Moxfield',
  mtggoldfish: 'MTGGoldfish',
  tappedout: 'TappedOut',
  manabox: 'ManaBox',
  tcgplayer: 'TCGplayer',
};

/** A pasted link, and what can be done with it. */
export type ShareLink =
  /** A deck we can fetch: `requestUrl` is built from the link's own id, never the pasted address. */
  | { kind: 'deck'; site: DeckLinkSource; requestUrl: string; sourceUrl: string }
  /** A collection we can fetch. */
  | { kind: 'collection'; site: 'archidekt'; collectionId: number }
  /** A page we can't fetch, so the player exports it. `what` when the address says what it holds. */
  | { kind: 'export'; site: ShareSite; what: 'deck' | 'collection' | null }
  /** Another page of a site whose decks we can fetch: a search, a profile, an event. */
  | { kind: 'other'; site: DeckLinkSource };

type DeckLink = { requestUrl: string; sourceUrl: string };

/** The same address asked for and shown. */
const page = (url: string): DeckLink => ({ requestUrl: url, sourceUrl: url });

/** "/decks/1634363-Some-deck", and the older "/decks/118014/1634363-some-deck/en" with the owner's id first. */
const DECKSTATS_DECK = /^\/decks\/(?:\d+\/)?(\d+)(-[a-z0-9-]+)?(?:\/[a-z]{2})?$/i;
const DECKBOX_SET = /^\/sets\/(\d+)$/i;
const MTGTOP8_PAGE = /^\/(?:event|dec)$/i;
const DIGITS = /^\d+$/;
/** MTGTop8 names the file after this; the page's own links send the deck's name. */
const MTGTOP8_FILE_NAME = 'deck';
/** "/commanders/<commander>/average-deck", with up to two filters (a theme, a bracket, a budget) before the last part. */
const EDHREC_AVERAGE = /^\/commanders\/([a-z0-9-]+(?:\/[a-z0-9-]+){0,2})\/average-deck$/i;
/** EDHREC's older address for the same page. */
const EDHREC_AVERAGE_OLD = /^\/average-decks\/([a-z0-9-]+(?:\/[a-z0-9-]+){0,2})$/i;
const EDHREC_DECK_PREVIEW = /^\/deckpreview(?:\/|$)/i;
/** "/Deck/Public/219601" */
const AETHERHUB_NUMBER = /^\/deck\/public\/(\d+)$/i;
/** "/Deck/kykar-edh-219601"; the older ones have no number, so the whole slug is the deck's id. */
const AETHERHUB_SLUG = /^\/deck\/(?!(?:public|builder)$)([\w-]+)(?:\/gallery)?$/i;
const SCRYFALL_DECK = /^\/@([\w.-]+)\/decks\/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/i;

/** One site whose decks we fetch. */
interface DeckSite {
  host: string;
  /** What the site answers the request with. */
  expects: 'json' | 'html' | 'text';
  /** The deck a page's address names, or null when it isn't a deck's page. `path` has no trailing slash. */
  link: (url: URL, path: string) => DeckLink | null;
  /** Decklist text for what the site sent, or null when it isn't a deck we can read whole. */
  read: (body: string) => string | null;
}

/** Every site whose deck links are fetched: how to ask for a deck, and how to read the answer. */
export const DECK_SITES: Readonly<Record<DeckLinkSource, DeckSite>> = {
  archidekt: {
    host: 'archidekt.com',
    expects: 'json',
    link: (url) => {
      const id = archidektDeckId(url.href);
      return id === null ? null : { requestUrl: `https://archidekt.com/api/decks/${id}/`, sourceUrl: `https://archidekt.com/decks/${id}` };
    },
    read: (body) => archidektDecklist(parseJson(body))?.text ?? null,
  },
  deckstats: {
    host: 'deckstats.net',
    expects: 'html',
    // robots.txt disallows any address with a query, its exports among them, so the page itself is read.
    link: (_, path) => {
      const [, id, slug = ''] = DECKSTATS_DECK.exec(path) ?? [];
      return id ? page(`https://deckstats.net/decks/${id}${slug}`) : null;
    },
    read: deckstatsDecklist,
  },
  mtgtop8: {
    host: 'mtgtop8.com',
    expects: 'text',
    link: ({ searchParams }, path) => {
      const deck = searchParams.get('d') ?? '';
      if (!MTGTOP8_PAGE.test(path) || !DIGITS.test(deck)) return null;
      const event = searchParams.get('e') ?? '';
      const requestUrl = `https://mtgtop8.com/dec?d=${deck}&f=${MTGTOP8_FILE_NAME}`;
      return { requestUrl, sourceUrl: DIGITS.test(event) ? `https://mtgtop8.com/event?e=${event}&d=${deck}` : requestUrl };
    },
    read: mtgtop8Decklist,
  },
  deckbox: {
    host: 'deckbox.org',
    expects: 'html',
    // robots.txt disallows a set's export, so the page itself is read.
    link: (_, path) => {
      const id = DECKBOX_SET.exec(path)?.[1];
      return id ? page(`https://deckbox.org/sets/${id}`) : null;
    },
    read: deckboxDecklist,
  },
  edhrec: {
    host: 'edhrec.com',
    expects: 'html',
    link: (_, path) => {
      const slugs = (EDHREC_AVERAGE.exec(path) ?? EDHREC_AVERAGE_OLD.exec(path))?.[1];
      return slugs ? page(`https://edhrec.com/commanders/${slugs.toLowerCase()}/average-deck`) : null;
    },
    read: edhrecAverageDecklist,
  },
  aetherhub: {
    host: 'aetherhub.com',
    expects: 'html',
    link: (_, path) => {
      const id = AETHERHUB_NUMBER.exec(path)?.[1];
      if (id) return page(`https://aetherhub.com/Deck/Public/${id}`);
      const slug = AETHERHUB_SLUG.exec(path)?.[1];
      return slug ? page(`https://aetherhub.com/Deck/${slug}`) : null;
    },
    read: aetherhubDecklist,
  },
  scryfall: {
    host: 'scryfall.com',
    expects: 'json',
    link: (_, path) => {
      const [, user, id] = SCRYFALL_DECK.exec(path) ?? [];
      if (!user || !id) return null;
      return { requestUrl: `https://api.scryfall.com/decks/${id}/export/json`, sourceUrl: `https://scryfall.com/@${user}/decks/${id}` };
    },
    read: scryfallDecklist,
  },
};

/** Whether a value names a site whose deck links are fetched. */
export const isDeckLinkSource = (site: unknown): site is DeckLinkSource => typeof site === 'string' && Object.hasOwn(DECK_SITES, site);

/** The sites we never fetch, and the addresses that say what their page holds. */
const EXPORT_ONLY: readonly { site: ExportOnlySite; host: string; deck: RegExp; collection: RegExp }[] = [
  { site: 'moxfield', host: 'moxfield.com', deck: /^\/decks\//i, collection: /^\/(?:collection|binders)\b/i },
  { site: 'mtggoldfish', host: 'mtggoldfish.com', deck: /^\/(?:deck|archetype)\b/i, collection: /^\/collection\b/i },
  {
    site: 'tappedout',
    host: 'tappedout.net',
    deck: /^\/mtg-decks\//i,
    collection: /^\/(?:inventory|mtg-binders?|users\/[^/]+\/inventory)\b/i,
  },
  { site: 'manabox', host: 'manabox.app', deck: /^\/decks?\//i, collection: /^\/(?:collections?|binders?)\//i },
  { site: 'tcgplayer', host: 'tcgplayer.com', deck: /\/decks?\//i, collection: /^\/collection\b/i },
];

function withoutTrailingSlashes(path: string): string {
  let end = path.length;
  while (path[end - 1] === '/') end--;
  return path.slice(0, end);
}

function linkUrl(text: string): URL | null {
  const trimmed = text.trim();
  if (/\s/.test(trimmed) || !URL.canParse(trimmed)) return null;
  const url = new URL(trimmed);
  const isWebPage =
    (url.protocol === 'https:' || url.protocol === 'http:') && url.port === '' && url.username === '' && url.password === '';
  return isWebPage ? url : null;
}

/**
 * Which site a pasted link is from and what it holds: a deck or a collection we can fetch, a page the player has to
 * export, or another page of a site we fetch decks from. Null for text that isn't one link, or a site we don't know.
 * With or without "www.", a slug, a trailing slash or a query.
 */
export function shareLink(text: string): ShareLink | null {
  const url = linkUrl(text);
  if (!url) return null;
  const host = url.hostname.replace(/^www\./, '');
  const path = withoutTrailingSlashes(url.pathname);

  const site = Object.keys(DECK_SITES)
    .filter(isDeckLinkSource)
    .find((name) => DECK_SITES[name].host === host);
  if (site) {
    const deck = DECK_SITES[site].link(url, path);
    if (deck) return { kind: 'deck', site, ...deck };
    const collectionId = site === 'archidekt' ? archidektCollectionId(url.href) : null;
    if (collectionId !== null) return { kind: 'collection', site: 'archidekt', collectionId };
    // One player's deck on EDHREC: robots.txt disallows those pages.
    if (site === 'edhrec' && EDHREC_DECK_PREVIEW.test(path)) return { kind: 'export', site, what: 'deck' };
    return { kind: 'other', site };
  }

  const known = EXPORT_ONLY.find((entry) => host === entry.host || host.endsWith(`.${entry.host}`));
  if (!known) return null;
  // Tested with a slash at the end, so "/decks/" matches the bare page too and "/deckbuilder" doesn't.
  const what = known.deck.test(`${path}/`) ? 'deck' : known.collection.test(`${path}/`) ? 'collection' : null;
  return { kind: 'export', site: known.site, what };
}
