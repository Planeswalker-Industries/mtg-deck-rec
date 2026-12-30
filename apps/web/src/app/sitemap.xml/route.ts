import { connection } from "next/server";
import { loadIndexedDecks } from "@/lib/server/indexing";
import { getSitemapData } from "@/lib/server/recs-cache";
import { deckSitemapFiles, SITEMAP_HEADERS, sitemapFiles, sitemapIndexXml } from "@/lib/server/sitemaps";
import { createPublicClient } from "@/lib/server/supabase";

/**
 * The sitemap index robots.txt names: one file per section (static pages, commanders, cards, saved decks), each at
 * /sitemap-<name>.xml, so Search Console reports indexing per section. A route rather than Next's generateSitemaps,
 * which prerenders each file at build and serves no index.
 */
export async function GET() {
  // Built on request, never at build: listing the cards takes catalog-sized reads, and a slow one must not fail a
  // deploy. The data itself stays cached for days, but for the saved decks: this file only names theirs.
  await connection();
  const [data, decks] = await Promise.all([getSitemapData(), loadIndexedDecks(createPublicClient())]);
  return new Response(sitemapIndexXml([...sitemapFiles(data), ...deckSitemapFiles(decks)]), { headers: SITEMAP_HEADERS });
}
