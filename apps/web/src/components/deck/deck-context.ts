import type {
  Bracket,
  DeckAnalysis,
  DeckBudget,
  DeckInput,
  OwnershipInput,
  OwnershipMode,
  PricedStore,
  RecContext,
  StatChoices,
} from "@mtg/core/contract";
import { defaultIncludeGameChangers, isTournament } from "@mtg/core/commander";
import { deckDiff, type DraftSettings } from "@mtg/core/journey";
import { requestBudget } from "@mtg/core/scoring";
import { DEFAULT_START_BRACKET } from "@/lib/constants";
import { ownershipKey as ownershipInputKey } from "@/lib/collection-ownership";

/* What the deck tool asks for suggestions with: the deck's settings and the collection, and how a change of either is told. */

/** A collection applied to suggestions: whose cards, and whether they are the only ones suggested or just come first. */
export interface CollectionUse {
  ownership: OwnershipInput;
  mode: OwnershipMode;
}

/** The lines the player opened to unowned cards, in a stable order. */
export const buyLinesOf = (choices: StatChoices): string[] =>
  Object.entries(choices)
    .filter(([, choice]) => choice === "buy")
    .map(([line]) => line)
    .sort();

export function buildContext(
  analysis: DeckAnalysis,
  settings: DraftSettings,
  collection: CollectionUse | null,
  store: PricedStore | undefined,
): RecContext {
  const bracket = settings.bracket ?? analysis.estimatedBracket;
  const buyFor = buyLinesOf(settings.statChoices);
  // The whole spend: the journey takes off what the round has spent when it asks (`withSpent`).
  const budget = requestBudget(settings.budget ?? undefined);
  return {
    deck: analysis.deck,
    bracket,
    bracketSource: settings.bracket === null ? "inferred" : "user",
    // Sent only where it is read: tournament play at bracket 5.
    ...(isTournament(bracket, settings.competitive) ? { competitive: true } : {}),
    includeGameChangers: defaultIncludeGameChangers(bracket),
    ownership: collection?.ownership ?? null,
    ...(collection ? { ownershipMode: collection.mode } : {}),
    // Read only where suggestions keep to the collection; sent whenever the player opened a line.
    ...(buyFor.length > 0 ? { buyFor } : {}),
    ...(budget ? { budget } : {}),
    ...(store ? { store } : {}),
  };
}

/**
 * The collection setting a context carries, as one comparable value: when it changes under suggestions already on
 * screen (a collection that finished loading after the deck was analyzed), they were made without it.
 */
export function collectionKey(collection: CollectionUse | null): string {
  if (!collection) return "off";
  return `${ownershipInputKey(collection.ownership)}:${collection.mode}`;
}

/** What a collection does to suggestions: nothing, owned cards first, or owned cards only (`CollectionSetting`). */
export type CollectionMode = "off" | OwnershipMode;

/**
 * Why the settings suggestions are made with changed. A bracket change says what the bracket was, so a journey part
 * way through can check the deck against the new one and offer to go back.
 */
export type ContextChange =
  | { kind: "bracket"; previous: Bracket | null }
  | { kind: "collection" }
  | { kind: "playRates" }
  | { kind: "budget" }
  /** The player picked another store while a budget is set: its prices decide what the budget lets in. */
  | { kind: "store" }
  | { kind: "tournament" };

/** Two budgets as one comparable value. */
export const budgetKey = (budget: DeckBudget | undefined) => `${budget?.cardCapUsd ?? ""}|${budget?.spendUsd ?? ""}`;

/**
 * The player's last choice, remembered in this browser. The key predates "owned first", when "1" meant owned-only and
 * "0" meant off, so those values still read that way. With no choice yet, a collection puts owned cards first: it
 * changes the order without hiding anything, which is what someone who just imported one expects.
 */
const COLLECTION_MODE_KEY = "mtg-deck-rec:owned-only";
const STORED_MODE: Record<string, CollectionMode> = { "1": "only", "0": "off", first: "first", only: "only", off: "off" };

export function readCollectionMode(): CollectionMode {
  try {
    const stored = typeof window === "undefined" ? null : localStorage.getItem(COLLECTION_MODE_KEY);
    return (stored !== null && STORED_MODE[stored]) || "first";
  } catch {
    return "first";
  }
}

export function writeCollectionMode(mode: CollectionMode) {
  try {
    localStorage.setItem(COLLECTION_MODE_KEY, mode);
  } catch {
    // Storage is blocked; the choice just won't be remembered.
  }
}

/** `original` when `deck` differs from it (commanders or main deck), so a save only keeps an original that means something. */
export function changedOriginal(original: DeckInput | null, deck: DeckInput): DeckInput | undefined {
  if (!original) return undefined;
  const sameCommanders = [...original.commanders].sort().join() === [...deck.commanders].sort().join();
  const diff = deckDiff(original, deck);
  return sameCommanders && diff.removed.length === 0 && diff.added.length === 0 ? undefined : original;
}

/** What a start form asks of a deck there isn't one for yet. With a deck on screen, its draft has these. */
export interface StartForm {
  bracket: Bracket;
  competitive: boolean;
  budget: DeckBudget | undefined;
}

export const FRESH_START: StartForm = { bracket: DEFAULT_START_BRACKET, competitive: false, budget: undefined };

export const changeStart = (form: StartForm, changes: Partial<StartForm>): StartForm => ({ ...form, ...changes });
