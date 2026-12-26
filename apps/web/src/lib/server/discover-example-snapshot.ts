import type { DiscoverExample } from "@/lib/server/discover-example";
import snapshot from "@/lib/server/discover-example.json";

/**
 * The fixed example: the site's own ranking and build, written to the repo by `scripts/build-discover-example.ts`, so
 * the pages that show it read nothing and can't fail or be slow. Typed here because a JSON import's strings aren't
 * literals.
 */
export const EXAMPLE = snapshot as unknown as DiscoverExample;
