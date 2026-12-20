import { connection } from "next/server";
import { getSitemapData } from "@/lib/server/recs-cache";
import { SITEMAP_HEADERS, sitemapFiles, sitemapIndexXml } from "@/lib/server/sitemaps";

/**
 * The sitemap index robots.txt names: one file per section (static pages, commanders, cards), each at
 * /sitemap-<name>.xml, so Search Console reports indexing per section. A route rather than Next's generateSitemaps,
 * which prerenders each file at build and serves no index.
 */
export async function GET() {
  // Built on request, never at build: listing the cards takes catalog-sized reads, and a slow one must not fail a
  // deploy. The data itself stays cached for days.
  await connection();
  return new Response(sitemapIndexXml(sitemapFiles(await getSitemapData())), { headers: SITEMAP_HEADERS });
}
