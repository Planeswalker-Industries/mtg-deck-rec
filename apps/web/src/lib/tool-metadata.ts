import type { Metadata } from "next";

/**
 * Robots for a deck tool page (Build, Upgrade). The bare page is indexable; with anything in the query (a commander to
 * build, a saved deck to open, a step to resume) it is one visitor's start, so it stays out of the index while its links
 * are still followed, and its canonical (the bare path, set by the page) names the page that ranks.
 */
export function toolRobots(query: Record<string, string | string[] | undefined>): Pick<Metadata, "robots"> {
  return Object.keys(query).length > 0 ? { robots: { index: false, follow: true } } : {};
}
