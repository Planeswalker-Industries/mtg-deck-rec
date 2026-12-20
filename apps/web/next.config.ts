import type { NextConfig } from "next";
import { HTML_LIMITED_BOT_UA_RE } from "next/dist/shared/lib/router/utils/html-bots";
import { BUILD_DECK_HREF, DECK_TOOL_BUILD, DECK_TOOL_PARAM, DECK_TOOL_UPGRADE, UPGRADE_DECK_HREF } from "./src/lib/constants";

// 31 days: public files keep their name only while their content stays the same; a changed image gets a new name.
const IMAGE_CACHE_TTL_S = 2_678_400;

/**
 * Crawlers that get each page's metadata in <head>, before the body. Next streams generateMetadata's tags into the
 * body for everyone else, Googlebot included (it renders JavaScript), but Google ignores a canonical found in the body
 * and only reads the title and description after its delayed render. Next's own list (which already holds
 * Google-InspectionTool), plus Googlebot.
 */
const BLOCKING_METADATA_BOTS = new RegExp(`Googlebot|${HTML_LIMITED_BOT_UA_RE.source}`, "i");

const nextConfig: NextConfig = {
  // Public pages must prerender a static shell and stay indexable; uncached reads go behind <Suspense>.
  cacheComponents: true,
  typedRoutes: true,
  // `next dev` would otherwise write its own AGENTS.md and CLAUDE.md into apps/web; apps/web/CLAUDE.md is hand-written.
  agentRules: false,
  htmlLimitedBots: BLOCKING_METADATA_BOTS,
  // The admin Tickets screen reads the repo's ticket list at request time (`lib/server/tickets.ts`), from outside this
  // app's folder, so the files are named for the route's trace.
  outputFileTracingIncludes: {
    "/api/admin/tickets": ["../../docs/tasks_open.md", "../../docs/tasks_closed.md"],
  },
  // The deck tool's two addresses are one page (app/deck/page.tsx), told apart by `tool`; the visitor's own query
  // merges in. One page segment behind both keeps the tool mounted when a build moves on from /build to /upgrade. Before
  // the filesystem, and after the proxy, which sees the visitor's address (and redirects a visitor's own /deck).
  async rewrites() {
    return {
      beforeFiles: [
        { source: BUILD_DECK_HREF, destination: `/deck?${DECK_TOOL_PARAM}=${DECK_TOOL_BUILD}` },
        { source: UPGRADE_DECK_HREF, destination: `/deck?${DECK_TOOL_PARAM}=${DECK_TOOL_UPGRADE}` },
        // A section's sitemap is listed at the root (a sitemap may only list addresses under its own folder) and served
        // by app/sitemaps/[file]/route.ts (lib/server/sitemaps.ts, SITEMAP_FILE_PREFIX).
        { source: "/sitemap-:file", destination: "/sitemaps/:file" },
      ],
      afterFiles: [],
      fallback: [],
    };
  },
  images: {
    // Scryfall images are hotlinked `unoptimized` (browsers fetch them from Scryfall, so they cost no Vercel transfer).
    // The optimizer serves only the local files in `localPatterns`; a new optimized local image needs a pattern here
    // or it 400s in production.
    localPatterns: [
      { pathname: "/*_hi_res.jpg", search: "" },
      { pathname: "/*_high_res.jpg", search: "" },
      { pathname: "/card_back.webp", search: "" },
      { pathname: "/logo-stacked.png", search: "" },
      { pathname: "/home/home_png_*.png", search: "" },
    ],
    // AVIF is about 20% smaller than WebP, and the few local sources make the extra transformations negligible.
    formats: ["image/avif", "image/webp"],
    minimumCacheTTL: IMAGE_CACHE_TTL_S,
  },
};

export default nextConfig;
