import type { Bracket, CardSummary } from "@mtg/core/contract";
import {
  BUILD_BRACKET_PARAM,
  BUILD_CEDH_ON,
  BUILD_CEDH_PARAM,
  BUILD_COLLECTION_ON,
  BUILD_COLLECTION_PARAM,
  BUILD_COMMANDER_PARAM,
  BUILD_DECK_HREF,
} from "@/lib/constants";

/*
 * The way back to the build start through the collection import: the address carries the commander, the Bracket and that
 * the build is from the player's cards, so the form comes back as they left it.
 */

/** What joins a pair's card slugs in its commander key's slug, as the worker writes it. */
const PAIR_SLUG_JOIN = "--";

/** The build start's address for a build from the collection with these settings. No commanders, no pick to carry. */
export function buildReturnHref(commanders: readonly Pick<CardSummary, "id" | "slug">[], bracket: Bracket, competitive: boolean): string {
  const query = new URLSearchParams();
  // A pair's key lists its cards in card id order.
  const slug = [...commanders]
    .sort((a, b) => a.id - b.id)
    .map((c) => c.slug)
    .join(PAIR_SLUG_JOIN);
  if (slug) query.set(BUILD_COMMANDER_PARAM, slug);
  query.set(BUILD_COLLECTION_PARAM, BUILD_COLLECTION_ON);
  query.set(BUILD_BRACKET_PARAM, String(bracket));
  if (competitive) query.set(BUILD_CEDH_PARAM, BUILD_CEDH_ON);
  return `${BUILD_DECK_HREF}?${query}`;
}

/** The commander slug a return address names: null for any other address, "" for a build start with no commander. */
export function buildReturnSlug(next: string): string | null {
  const [path, query = ""] = next.split("?", 2);
  return path === BUILD_DECK_HREF ? (new URLSearchParams(query).get(BUILD_COMMANDER_PARAM) ?? "") : null;
}

/** The Bracket an address asks the form to open at; null without a valid one. */
export function bracketOfParam(value: string | null): Bracket | null {
  const bracket = Number(value);
  return bracket === 1 || bracket === 2 || bracket === 3 || bracket === 4 || bracket === 5 ? bracket : null;
}
