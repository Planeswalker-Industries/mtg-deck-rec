import {
  BUILD_DECK_HREF,
  BUILT_DECK_HREF,
  ROUND_DECK_PARAM,
  ROUND_HREF,
  START_BUILD,
  START_PARAM,
  UPGRADE_DECK_HREF,
} from "@/lib/constants";
import { RESUME_DECK, RESUME_PARAM } from "@/lib/save-return";

/** The deck tool while it was one page: Build with `?start=build`, else Upgrade. */
const DECK_TOOL = "/deck";
/** `?resume=build`: the built deck, before it had a page of its own. */
const RESUME_BUILD = "build";

interface OldAddress {
  from: readonly string[];
  /** The parameter it was told by, and its value when only that one counts. */
  when?: { param: string; is?: string };
  to: string;
  /** The new page's address says what the parameter said. The rest of the query is kept either way. */
  drops?: boolean;
  /** For search engines, which move the old address's standing over. One that names a visitor's own deck isn't theirs. */
  permanent?: boolean;
}

/**
 * Where the deck tool's old addresses go: in bookmarks, search results, open tabs and the sign-in emails already sent. The
 * first that fits is it. The rest of what those say needs no row, as the forms still answer to it: `?resume=save`
 * finishes a save on /upgrade as on the other pages, and `?resume=round` comes back to the list from a collection import.
 */
const OLD_ADDRESSES: readonly OldAddress[] = [
  {
    from: [DECK_TOOL, BUILD_DECK_HREF, UPGRADE_DECK_HREF],
    when: { param: RESUME_PARAM, is: RESUME_BUILD },
    to: BUILT_DECK_HREF,
    drops: true,
  },
  { from: [DECK_TOOL, UPGRADE_DECK_HREF], when: { param: ROUND_DECK_PARAM }, to: ROUND_HREF },
  { from: [DECK_TOOL, UPGRADE_DECK_HREF], when: { param: RESUME_PARAM, is: RESUME_DECK }, to: ROUND_HREF },
  { from: [DECK_TOOL], when: { param: START_PARAM, is: START_BUILD }, to: BUILD_DECK_HREF, drops: true, permanent: true },
  { from: [DECK_TOOL], when: { param: RESUME_PARAM }, to: UPGRADE_DECK_HREF },
  { from: [DECK_TOOL], to: UPGRADE_DECK_HREF, permanent: true },
];

/** The address an old one moved to; null for any other. */
export function movedAddress(pathname: string, search: string): { href: string; permanent: boolean } | null {
  const params = new URLSearchParams(search);
  const old = OLD_ADDRESSES.find(
    ({ from, when }) =>
      from.includes(pathname) && (!when || (when.is === undefined ? params.has(when.param) : params.get(when.param) === when.is)),
  );
  if (!old) return null;
  if (old.when && old.drops) params.delete(old.when.param);
  const query = params.toString();
  return { href: query ? `${old.to}?${query}` : old.to, permanent: old.permanent ?? false };
}
