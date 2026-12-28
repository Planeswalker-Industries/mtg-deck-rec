import type { Route } from "next";
import type { Bracket, CardSummary } from "@mtg/core/contract";
import {
  BUILD_AMOUNTS_OPEN,
  BUILD_AMOUNTS_PARAM,
  BUILD_BRACKET_PARAM,
  BUILD_CEDH_ON,
  BUILD_CEDH_PARAM,
  BUILD_COLLECTION_ON,
  BUILD_COLLECTION_PARAM,
  BUILD_COMMANDER_PARAM,
  BUILD_DECK_HREF,
} from "@/lib/constants";

/*
 * The build start's address with its settings in it: the way back through the collection import, the built page's ways back
 * to the form, and what the form leaves in its own address as it builds. The form comes back as they left it.
 */

/** What joins a pair's card slugs in its commander key's slug, as the worker writes it. */
const PAIR_SLUG_JOIN = "--";

/** Commanders as an address names them. A pair's key lists its cards in card id order. */
export const commanderSlugOf = (commanders: readonly Pick<CardSummary, "id" | "slug">[]): string =>
  [...commanders]
    .sort((a, b) => a.id - b.id)
    .map((c) => c.slug)
    .join(PAIR_SLUG_JOIN);

export interface BuildFormSettings {
  /** None, no pick to carry. */
  commanders: readonly Pick<CardSummary, "id" | "slug">[];
  bracket: Bracket;
  competitive: boolean;
  /** The build is from the player's collection, whatever "Use my collection" was left at. */
  fromCollection: boolean;
  /** The amounts are open to be changed. */
  amounts?: boolean;
}

export function buildFormHref({ commanders, bracket, competitive, fromCollection, amounts = false }: BuildFormSettings): Route {
  const query = new URLSearchParams();
  const slug = commanderSlugOf(commanders);
  if (slug) query.set(BUILD_COMMANDER_PARAM, slug);
  if (fromCollection) query.set(BUILD_COLLECTION_PARAM, BUILD_COLLECTION_ON);
  query.set(BUILD_BRACKET_PARAM, String(bracket));
  if (competitive) query.set(BUILD_CEDH_PARAM, BUILD_CEDH_ON);
  if (amounts) query.set(BUILD_AMOUNTS_PARAM, BUILD_AMOUNTS_OPEN);
  return `${BUILD_DECK_HREF}?${query}` as Route;
}

/** The collection import that comes back to the form, to build from the cards it brings in. */
export const buildImportHref = (settings: Omit<BuildFormSettings, "fromCollection" | "amounts">) =>
  `/collection/import?next=${encodeURIComponent(buildFormHref({ ...settings, fromCollection: true }))}` as Route;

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
