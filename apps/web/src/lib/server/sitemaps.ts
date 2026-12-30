import { INDEX_LETTERS, indexLetterOf } from "@/lib/commander-letters";
import { BUILD_DECK_HREF, DISCOVER_EXAMPLE_HREF, DISCOVER_HREF, UPGRADE_DECK_HREF } from "@/lib/constants";
import { SITE_URL } from "@/lib/site";
import type { CommanderIndexEntry } from "./commander-index";
import type { IndexedCard, IndexedDeck } from "./indexing";

/** Google's cap on URLs in one sitemap file; a section past it splits into numbered files. */
const MAX_SITEMAP_URLS = 50_000;

/**
 * Where a section's file is listed: at the site's root ("/sitemap-cards.xml"), since a sitemap may only list addresses
 * at or under its own folder. next.config.ts rewrites it to the route that serves it (`app/sitemaps/[file]/route.ts`).
 */
export const SITEMAP_FILE_PREFIX = "/sitemap-";

export interface SitemapEntry {
  /** A path on the site, "" for the home page. */
  path: string;
  /** ISO time the page's content last changed; left out where nothing records it (the home page, /privacy). */
  lastModified?: string;
}

export interface SitemapFile {
  /** Its file name, like "cards.xml"; listed as SITEMAP_FILE_PREFIX + name. */
  name: string;
  entries: SitemapEntry[];
}

/** What the sitemaps are built from (`getSitemapData`). */
export interface SitemapData {
  cards: readonly IndexedCard[];
  /** The indexed commander pages. */
  commanders: readonly CommanderIndexEntry[];
  /** Every commander page, for the letter pages (each lists its commanders whatever their deck count). */
  index: readonly CommanderIndexEntry[];
}

/** The latest of some ISO times, or undefined when there are none. */
function latest(times: readonly (string | undefined)[]): string | undefined {
  let best: string | undefined;
  for (const time of times) if (time !== undefined && (best === undefined || Date.parse(time) > Date.parse(best))) best = time;
  return best;
}

/**
 * The indexable pages that aren't cards or commanders: the home page, the deck tool's two starts (Build, Upgrade),
 * Discover and its example, /privacy, /commanders and every letter page with commanders (a letter with none is noindex). A letter page changes
 * when one of its commanders' stats do.
 */
function pageEntries(index: readonly CommanderIndexEntry[]): SitemapEntry[] {
  const byLetter = new Map<string, string[]>();
  for (const entry of index) {
    const letter = indexLetterOf(entry.slug);
    byLetter.set(letter, [...(byLetter.get(letter) ?? []), entry.computedAt]);
  }
  const letters = INDEX_LETTERS.flatMap((letter): SitemapEntry[] => {
    const times = byLetter.get(letter);
    return times ? [{ path: `/commanders/${letter}`, lastModified: latest(times) }] : [];
  });
  return [
    { path: "" },
    { path: BUILD_DECK_HREF },
    { path: UPGRADE_DECK_HREF },
    { path: DISCOVER_HREF },
    { path: DISCOVER_EXAMPLE_HREF },
    { path: "/privacy" },
    { path: "/commanders", lastModified: latest(index.map((e) => e.computedAt)) },
    ...letters,
  ];
}

/** A section as files: "<section>.xml", or "<section>-1.xml", "<section>-2.xml"… once it passes Google's cap. */
function sectionFiles(section: string, entries: SitemapEntry[]): SitemapFile[] {
  if (entries.length <= MAX_SITEMAP_URLS) return [{ name: `${section}.xml`, entries }];
  const files: SitemapFile[] = [];
  for (let start = 0; start < entries.length; start += MAX_SITEMAP_URLS) {
    files.push({ name: `${section}-${files.length + 1}.xml`, entries: entries.slice(start, start + MAX_SITEMAP_URLS) });
  }
  return files;
}

/**
 * The sitemap files, one section each (static pages, commanders, cards), so Search Console reports how much of each
 * is indexed. Only `lastmod` is given per URL: Google ignores `changefreq` and `priority`.
 */
export function sitemapFiles({ cards, commanders, index }: SitemapData): SitemapFile[] {
  return [
    ...sectionFiles("pages", pageEntries(index)),
    ...sectionFiles(
      "commanders",
      commanders.map((entry) => ({ path: `/commander/${entry.slug}`, lastModified: entry.computedAt })),
    ),
    ...sectionFiles(
      "cards",
      cards.map((card) => ({ path: `/card/${card.slug}`, lastModified: card.lastModified })),
    ),
  ];
}

/** The saved decks' section, apart from the others because it is read fresh and stored briefly (`DECK_SITEMAP_HEADERS`). */
const DECK_SECTION = "decks";
export const isDeckSitemap = (file: string) => file.startsWith(DECK_SECTION);
/** The saved decks' files. None without a deck: Search Console counts an empty file as an error. */
export const deckSitemapFiles = (decks: readonly IndexedDeck[]): SitemapFile[] =>
  decks.length > 0 ? sectionFiles(DECK_SECTION, [...decks]) : [];

const XML_ESCAPES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" };
const escapeXml = (text: string) => text.replace(/[&<>"']/g, (c) => XML_ESCAPES[c] ?? c);

const XML_HEADER = '<?xml version="1.0" encoding="UTF-8"?>';
const SITEMAP_NS = "http://www.sitemaps.org/schemas/sitemap/0.9";

/** `<loc>` and, when known, `<lastmod>` (W3C datetime, as an ISO string in UTC). */
function locLines(url: string, lastModified: string | undefined): string {
  const lastmod = lastModified === undefined ? "" : `<lastmod>${new Date(lastModified).toISOString()}</lastmod>`;
  return `<loc>${escapeXml(url)}</loc>${lastmod}`;
}

/** One sitemap file as XML. */
export function urlsetXml(entries: readonly SitemapEntry[]): string {
  const urls = entries.map((e) => `<url>${locLines(`${SITE_URL}${e.path}`, e.lastModified)}</url>`);
  return [XML_HEADER, `<urlset xmlns="${SITEMAP_NS}">`, ...urls, "</urlset>"].join("\n");
}

/** The sitemap index: every file, each dated by its latest page. */
export function sitemapIndexXml(files: readonly SitemapFile[]): string {
  const sitemaps = files.map(
    (f) => `<sitemap>${locLines(`${SITE_URL}${SITEMAP_FILE_PREFIX}${f.name}`, latest(f.entries.map((e) => e.lastModified)))}</sitemap>`,
  );
  return [XML_HEADER, `<sitemapindex xmlns="${SITEMAP_NS}">`, ...sitemaps, "</sitemapindex>"].join("\n");
}

/**
 * How long Vercel's CDN serves a stored sitemap before rebuilding it: an hour. The server's `use cache` doesn't survive
 * between requests on Vercel, so without this every fetch re-ran the reads behind it (about 2.5 s); Google re-reads a
 * sitemap every few hours at most, so an hour behind the database changes nothing.
 */
const SITEMAP_CDN_FRESH_S = 3_600;
/** After that, a day in which the stored copy still answers at once while one request rebuilds it in the background. */
const SITEMAP_CDN_STALE_S = 86_400;

/**
 * `s-maxage` binds only shared caches (Vercel's CDN), not browsers. A new deployment starts with an empty CDN cache, and
 * an error response is never stored, so a failed rebuild keeps serving the last good copy.
 */
export const SITEMAP_HEADERS = {
  "Content-Type": "application/xml",
  "Cache-Control": `public, max-age=0, s-maxage=${SITEMAP_CDN_FRESH_S}, stale-while-revalidate=${SITEMAP_CDN_STALE_S}`,
};

/** How long the CDN keeps the saved decks' file: enough that repeated requests don't each read every deck. */
const DECK_SITEMAP_CDN_FRESH_S = 300;

/**
 * For the saved decks' file: a deck made private or deleted is off the list within `DECK_SITEMAP_CDN_FRESH_S`, with no
 * stale copy after that. Short storage rather than a purge, which every path that hides, deletes, renames or edits a deck
 * would have to remember. The deck's own page answers 404 from the first request after the change.
 */
export const DECK_SITEMAP_HEADERS = {
  ...SITEMAP_HEADERS,
  "Cache-Control": `public, max-age=0, s-maxage=${DECK_SITEMAP_CDN_FRESH_S}`,
};
