import type { MetadataRoute } from "next";
import { connection } from "next/server";
import { INDEX_LETTERS } from "@/lib/commander-letters";
import { letterCounts } from "@/lib/server/commander-index";
import { getSitemapSlugs } from "@/lib/server/recs-cache";
import { SITE_URL } from "@/lib/site";

/** /commanders: the hub every commander page is reached from, just under the home page. */
const COMMANDERS_HUB_PRIORITY = 0.9;
/** A /commanders/<letter> page: a list of links, below the commander pages it lists. */
const COMMANDERS_LETTER_PRIORITY = 0.7;

/**
 * Indexable pages: the home page, the commander index (/commanders and its letters), and the card and commander pages
 * with enough decks behind them (`indexedByDecks`; the rest are noindex). The deck tool is noindex, so it's left out.
 */
export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  // Built on request, not at build time: listing every card can exceed the hosted database's statement timeout, and
  // a slow sitemap query must never fail a deploy. The slugs themselves stay cached for days.
  await connection();
  const { cards, commanders, listedCommanders } = await getSitemapSlugs();
  // A letter page lists every commander, indexed or not; one with none is noindex and isn't listed here.
  const counts = letterCounts(listedCommanders);
  return [
    { url: SITE_URL, changeFrequency: "weekly", priority: 1 },
    { url: `${SITE_URL}/commanders`, changeFrequency: "daily", priority: COMMANDERS_HUB_PRIORITY },
    ...INDEX_LETTERS.filter((letter) => counts[letter] > 0).map((letter) => ({
      url: `${SITE_URL}/commanders/${letter}`,
      changeFrequency: "daily" as const,
      priority: COMMANDERS_LETTER_PRIORITY,
    })),
    ...commanders.map((slug) => ({ url: `${SITE_URL}/commander/${slug}`, changeFrequency: "daily" as const, priority: 0.8 })),
    ...cards.map((slug) => ({ url: `${SITE_URL}/card/${slug}`, changeFrequency: "weekly" as const, priority: 0.5 })),
  ];
}
