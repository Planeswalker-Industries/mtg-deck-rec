import { connection } from "next/server";
import { getSitemapData } from "@/lib/server/recs-cache";
import { SITEMAP_HEADERS, sitemapFiles, urlsetXml } from "@/lib/server/sitemaps";

/** One section's sitemap file (`pages.xml`, `commanders.xml`, `cards.xml`), as /sitemap.xml lists them. */
export async function GET(_request: Request, { params }: RouteContext<"/sitemaps/[file]">) {
  // On request, never at build (see /sitemap.xml); the data stays cached for days.
  await connection();
  const { file } = await params;
  const found = sitemapFiles(await getSitemapData()).find((f) => f.name === file);
  if (!found) return new Response("Not found", { status: 404 });
  return new Response(urlsetXml(found.entries), { headers: SITEMAP_HEADERS });
}
