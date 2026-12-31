import type { NextConfig } from "next";

// 31 days: public files keep their name only while their content stays the same; a changed image gets a new name.
const IMAGE_CACHE_TTL_S = 2_678_400;

/** The longest a browser keeps a file: a year. */
const YEAR_S = 31_536_000;

const nextConfig: NextConfig = {
  // Public pages must prerender a static shell and stay indexable; uncached reads go behind <Suspense>.
  cacheComponents: true,
  typedRoutes: true,
  // `next dev` would otherwise write its own AGENTS.md and CLAUDE.md into apps/web; apps/web/CLAUDE.md is hand-written.
  agentRules: false,
  // No custom `htmlLimitedBots` (T154): adding Googlebot made Next leave its streamed metadata out, while Vercel still
  // served it the cached page shell (it bypasses the cache only for Next's own bot list), so Googlebot got no title or
  // canonical at all. Next's default streams them into the body for Googlebot, which renders the page.
  // The admin Tickets screen reads the repo's ticket list at request time (`lib/server/tickets.ts`), from outside this
  // app's folder, so the files are named for the route's trace.
  outputFileTracingIncludes: {
    "/api/admin/tickets": ["../../docs/tasks_open.md", "../../docs/tasks_closed.md"],
  },
  // Before the filesystem, and after the proxy, which sees the visitor's address.
  async rewrites() {
    return {
      beforeFiles: [
        // A section's sitemap is listed at the root (a sitemap may only list addresses under its own folder) and served
        // by app/sitemaps/[file]/route.ts (lib/server/sitemaps.ts, SITEMAP_FILE_PREFIX).
        { source: "/sitemap-:file", destination: "/sitemaps/:file" },
      ],
      afterFiles: [],
      fallback: [],
    };
  },
  // The card back (`CardBack`) is on many screens and never changes. Vercel has browsers ask about a public file at every
  // page load, and on a stalled connection the cards would wait on that answer. New art would need a new file name.
  async headers() {
    return [{ source: "/card_back.webp", headers: [{ key: "Cache-Control", value: `public, max-age=${YEAR_S}, immutable` }] }];
  },
  images: {
    // Scryfall images are hotlinked `unoptimized` (browsers fetch them from Scryfall, so they cost no Vercel transfer).
    // The optimizer serves only the local files in `localPatterns`; a new optimized local image needs a pattern here
    // or it 400s in production.
    localPatterns: [
      { pathname: "/*_hi_res.jpg", search: "" },
      { pathname: "/*_high_res.jpg", search: "" },
      { pathname: "/logo-stacked.png", search: "" },
      { pathname: "/home/home_png_*.png", search: "" },
    ],
    // AVIF is about 20% smaller than WebP, and the few local sources make the extra transformations negligible.
    formats: ["image/avif", "image/webp"],
    minimumCacheTTL: IMAGE_CACHE_TTL_S,
  },
};

export default nextConfig;
