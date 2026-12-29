import { MAX_FEEDBACK_PATH_CHARS } from "@mtg/core/schemas";

/** A same-site path with no query, fragment or spaces: what a report may carry as the page it came from. */
const PAGE_PATH = /^\/[^?#\s]*$/;

/** The page a report is about, from the `from` query value; anything else becomes the home page. Safe in client code. */
export function feedbackFromPath(value: string | string[] | undefined): string {
  const path = Array.isArray(value) ? value[0] : value;
  return path && PAGE_PATH.test(path) && !path.startsWith("//") && path.length <= MAX_FEEDBACK_PATH_CHARS ? path : "/";
}

/**
 * `rel` for every link to the feedback page. The form is noindex and each page links to it with its own `from`, so
 * followed links would have search engines fetch one empty address per card and commander page. `robots.ts` keeps the
 * other bots off the form and leaves search engines this instead: they must read the noindex.
 */
export const FEEDBACK_LINK_REL = "nofollow";

/** The feedback page, told which page the report is about. */
export function feedbackHref(fromPath: string): `/feedback?from=${string}` {
  return `/feedback?from=${encodeURIComponent(feedbackFromPath(fromPath))}`;
}

/** Deck pages get a placeholder about the deck: the Report link there sends people to the same form. */
export function isDeckPagePath(path: string): boolean {
  return path.startsWith("/decks/") && path.split("/").length > 3;
}
