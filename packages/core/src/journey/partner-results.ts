import type { CardSearchSort, CardSummary, CardTypeFilter } from '../contract';
import { matchesManaValue } from '../collection';
import { normalizeName } from '../parse/normalize';
import { cardTypes } from '../scoring/add';
import { CURVE_TOP_MANA_VALUE } from './deck-stats';

/** What the deckbuilder's search asked for. `name` is empty when too short to search by. */
export interface BuilderSearchQuery {
  name: string;
  cardTypes: readonly CardTypeFilter[];
  manaValues: readonly number[];
  sort: CardSearchSort;
}

/** Whether every colour of the card's identity is in `identity` (a WUBRG string). */
export const withinColorIdentity = (card: Pick<CardSummary, 'colorIdentity'>, identity: string): boolean =>
  [...card.colorIdentity].every((color) => identity.includes(color));

/** Whether a card passes the search's name, type and mana value filters, as the server applies them. */
function matchesQuery(card: CardSummary, query: BuilderSearchQuery): boolean {
  const name = normalizeName(query.name);
  if (name !== '' && !normalizeName(card.name).includes(name)) return false;
  const types = cardTypes(card.typeLine);
  if (!query.cardTypes.every((t) => types.includes(t))) return false;
  return matchesManaValue(card.manaValue, new Set(query.manaValues), CURVE_TOP_MANA_VALUE);
}

/**
 * The search's results with the commander's partners that the deck's colours kept out put back in. A partner brings
 * its own colours, so the one search that must look past the commander's is the search for its partner. Each goes in
 * its place in name order, and only within the pages already read: past the last result it waits for the next page
 * (`more`), so paging doesn't show it twice or out of order.
 */
export function withOffColorPartners(
  results: readonly CardSummary[],
  partners: readonly CardSummary[],
  colorIdentity: string,
  query: BuilderSearchQuery,
  more: boolean,
): CardSummary[] {
  const direction = query.sort === 'name_desc' ? -1 : 1;
  const order = (a: CardSummary, b: CardSummary) => direction * a.name.localeCompare(b.name);
  const shown = new Set(results.map((c) => c.id));
  const last = results.at(-1);
  const extras = partners
    .filter((c) => !shown.has(c.id) && !withinColorIdentity(c, colorIdentity) && matchesQuery(c, query))
    .filter((c) => !more || last === undefined || order(c, last) <= 0)
    .sort(order);
  if (extras.length === 0) return [...results];
  const merged: CardSummary[] = [];
  const waiting = [...extras];
  for (const card of results) {
    while (waiting[0] !== undefined && order(waiting[0], card) < 0) merged.push(...waiting.splice(0, 1));
    merged.push(card);
  }
  return [...merged, ...waiting];
}
