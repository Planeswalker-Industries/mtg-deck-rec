import type { BuildResult, CardId, RecContext, StatTargets } from "@mtg/core/contract";
import { defaultIncludeGameChangers } from "@mtg/core/commander";
import { CURVE_LINE, cardsShort, shortOfTarget, type StatLine } from "@mtg/core/journey";
import { requestBudget } from "@mtg/core/scoring";
import { COLLECTION_DEFAULT_BUDGET } from "./budget-prefs";
import { DEFAULT_START_BRACKET } from "./constants";
import { cardCategoryLabel } from "./labels";

/*
 * The example page's fixed collection (/discover/example) and the pure parts of reading it.
 */

/**
 * The sets whose cards make up the example collection, one copy of each: the preconstructed decks of one release, about
 * what a player who bought all four would own. One set only, so the results don't flatter a well-stocked binder.
 */
export const EXAMPLE_SETS: readonly { code: string; name: string }[] = [{ code: "BLC", name: "Bloomburrow Commander" }];

/** The matches shown: enough to see that commanders differ, few enough to reach the built deck on a phone. */
export const EXAMPLE_MATCHES_SHOWN = 4;

/** The deck's cards shown before the rest are unfolded: four rows on a phone, two on a desktop. */
export const EXAMPLE_DECK_PREVIEW_CARDS = 12;

/** `count` cards taken from the groups in turn, each group's best first, so a short preview shows every kind. */
export function previewCards<T>(groups: readonly (readonly T[])[], count: number): T[] {
  const picked: T[] = [];
  const longest = Math.max(0, ...groups.map((group) => group.length));
  for (let at = 0; at < longest && picked.length < count; at++) {
    for (const group of groups) {
      const card = group[at];
      if (card !== undefined && picked.length < count) picked.push(card);
    }
  }
  return picked;
}

/** The request the Build page sends for a collection build left at its defaults, for the example's cards. */
export function exampleContext(commanders: CardId[], ownedCardIds: CardId[]): RecContext {
  const budget = requestBudget(COLLECTION_DEFAULT_BUDGET);
  return {
    deck: { commanders, cards: [] },
    bracket: DEFAULT_START_BRACKET,
    bracketSource: "user",
    includeGameChangers: defaultIncludeGameChangers(DEFAULT_START_BRACKET),
    ownership: { kind: "session", catalogEpoch: "example", ownedCardIds },
    ownershipMode: "only",
    ...(budget ? { budget } : {}),
  };
}

/** A Deck stats line the built deck is short on, and by how many cards where that is a count. */
export interface ExampleShortLine {
  label: string;
  short: number | null;
}

const COLOUR_NAMES: Readonly<Record<string, string>> = { W: "White", U: "Blue", B: "Black", R: "Red", G: "Green" };
const SOURCES_PREFIX = "sources:";

/** A line's name from its key, for a line Deck stats has no row for. */
function lineLabel(key: string, targets: StatTargets | null): string {
  if (key === CURVE_LINE) return "Mana curve";
  if (key === "basicLands") return "Nonbasic lands";
  if (key.startsWith(SOURCES_PREFIX)) {
    const colour = key.slice(SOURCES_PREFIX.length);
    return `${COLOUR_NAMES[colour] ?? colour} sources`;
  }
  const role = targets?.roles.find((r) => r.roleId === key);
  return role?.label ?? (cardCategoryLabel as Readonly<Record<string, string>>)[key] ?? "Another Deck stats line";
}

/**
 * What the build falls short on: the lines the collection had nothing more for (`collectionGaps`), and the roles and
 * lands under their targets whatever the cause.
 */
export function exampleShortLines(
  gaps: BuildResult["feasibility"]["collectionGaps"],
  stats: readonly StatLine[],
  targets: StatTargets | null,
): ExampleShortLine[] {
  const under = stats.filter((s) => (s.group === "roles" || s.key === "lands") && shortOfTarget(s)).map((s) => s.key);
  return [...new Set([...under, ...gaps])].map((key) => {
    const line = stats.find((s) => s.key === key);
    // Nonbasic lands are a gap because basics stand in for them: nothing is short.
    const short = line && key !== "basicLands" && shortOfTarget(line) ? cardsShort(line) : null;
    return { label: line?.label ?? lineLabel(key, targets), short };
  });
}
