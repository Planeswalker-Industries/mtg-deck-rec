import { connection } from "next/server";
import { loadIndexedDecks } from "@/lib/server/indexing";
import { getSitemapData } from "@/lib/server/recs-cache";
import { DECK_SITEMAP_HEADERS, deckSitemapFiles, isDeckSitemap, SITEMAP_HEADERS, sitemapFiles, urlsetXml } from "@/lib/server/sitemaps";
import { createPublicClient } from "@/lib/server/supabase";

/** One section's sitemap file (`pages.xml`, `commanders.xml`, `cards.xml`, `decks.xml`), as /sitemap.xml lists them. */
export async function GET(_request: Request, { params }: RouteContext<"/sitemaps/[file]">) {
  // On request, never at build (see /sitemap.xml); the data stays cached for days, the saved decks not at all.
  await connection();
  const { file } = await params;
  const decks = isDeckSitemap(file);
  const files = decks ? deckSitemapFiles(await loadIndexedDecks(createPublicClient())) : sitemapFiles(await getSitemapData());
  const found = files.find((f) => f.name === file);
  if (!found) return new Response("Not found", { status: 404 });
  return new Response(urlsetXml(found.entries), { headers: decks ? DECK_SITEMAP_HEADERS : SITEMAP_HEADERS });
}
