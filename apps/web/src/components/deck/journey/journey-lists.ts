import type { AddSuggestion, CardId, CardSummary, ComboRef, DeckAnalysis, DeckInput, RecContext } from "@mtg/core/contract";
import {
  buildTally,
  copiesInDeck,
  countableCopies,
  deckBeforeSwaps,
  deckKey,
  toTallyCard,
  workingDeck,
  type DeckTally,
  type JourneyState,
  type SwapStepList,
} from "@mtg/core/journey";
import { byStaple, isFrontLand, type DeckEntry } from "@mtg/core/scoring";
import type { Async } from "../use-deck-tool";
import type { Candidates } from "../use-swipe-rater";

/* The round, and what its lists are made of and told apart by, for `useDeckJourney`. */

/** The round a deck is in. */
export interface Round {
  id: number;
  analysis: DeckAnalysis;
  state: JourneyState;
  /** The states before each choice this round, newest last: what Undo steps back to. */
  past: JourneyState[];
}

/** What Add's role pills narrowed it to (T045). */
export type AddFilter = { kind: "role"; roleId: string; label: string };

/** Whether a card fits the filter: one of its tracked roles. */
export const matchesAddFilter = (filter: AddFilter, card: CardSummary) => (card.roles ?? []).includes(filter.roleId);

export const sameFilter = (a: AddFilter | null, b: AddFilter | null) => a === b || (a !== null && b !== null && a.roleId === b.roleId);

/** The Add suggestions a filter leaves on show, in the order they were dealt. */
export const filtered = (suggestions: AddSuggestion[], filter: AddFilter | null) =>
  filter ? suggestions.filter((s) => matchesAddFilter(filter, s.card)) : suggestions;

/** No cards: the over-bracket adds before any add, kept as one value so their readers see a stable reference. */
export const NO_ADDS: ReadonlyMap<CardId, readonly ComboRef[]> = new Map();

export const NO_PIECES: ReadonlyMap<CardId, string> = new Map();

/** A combo the round completed: every piece, and the result it gives (what cutting a piece breaks). */
export interface CompletedCombo {
  pieces: readonly CardId[];
  result: string;
}

/**
 * Every card of every complete combo in the deck as `s` leaves it, with the result cutting it would break: the deck's
 * combos when the round started and the ones it completed since, while every piece is still there (the commander
 * counts as a piece). Cut warns on these and leaves them out of its trims; Swap never deals them.
 */
export function protectedPiecesOf(s: JourneyState, combos: readonly CompletedCombo[]): ReadonlyMap<CardId, string> {
  const commanders = new Set<CardId>(s.base.commanders);
  const held = (id: CardId) => commanders.has(id) || copiesInDeck(s, id) > 0;
  const pieces = new Map<CardId, string>();
  for (const combo of combos) {
    if (!combo.pieces.every(held)) continue;
    for (const id of combo.pieces) if (!commanders.has(id) && !pieces.has(id)) pieces.set(id, combo.result);
  }
  return pieces;
}

/**
 * A list asked for this round, with the key of the deck it was made for: shown again rather than asked for again while
 * that deck is unchanged. A null key means the settings changed since, so the list is asked for again on the way in.
 */
export interface ListFor<T> {
  round: number;
  key: string | null;
  value: Async<T>;
}

/**
 * The Swap step's pairs, one request for them all, with the replacements the sitting has read from them: kept for as long
 * as the list is, since a sitting closes when the player leaves the phase. `key` is the deck before swaps (null once the
 * settings changed): a new one starts the list over. `askKey` is the deck and money the latest request was for, so a
 * swap asks again and an answer for an older deck is thrown away.
 */
export interface ReplaceList extends ListFor<SwapStepList> {
  askKey: string | null;
  /** A request is out for a newer deck than the list shows. */
  pending: boolean;
  candidates: Map<CardId, Candidates>;
}

/** What the Swap step has to offer: its pairs still on the way, none, or some to look at. */
export type SwapOffer = "busy" | "none" | "open";

export const askKeyOf = (s: JourneyState, context: RecContext) =>
  `${deckKey(deckBeforeSwaps(s))}|${deckKey(workingDeck(s))}|${context.budget?.spendLeftUsd ?? ""}`;

/** A deck's main cards as entries, with the cards the round has seen; cards it hasn't are left out. */
export const entriesFor = (deck: DeckInput | null, cards: ReadonlyMap<CardId, CardSummary>): DeckEntry[] =>
  (deck?.cards ?? []).flatMap((c) => {
    const card = c.section === "main" ? cards.get(c.cardId) : undefined;
    return card ? [{ card, quantity: c.quantity }] : [];
  });

/** The deck's companion (T126) as an entry, one copy, when the round has seen its card; empty without one. */
export const companionFor = (deck: DeckInput | null, cards: ReadonlyMap<CardId, CardSummary>): DeckEntry[] => {
  const entry = deck?.cards.find((c) => c.section === "companion");
  const card = entry ? cards.get(entry.cardId) : undefined;
  return card ? [{ card, quantity: 1 }] : [];
};

export const toAsync = <T>(r: { ok: true; data: T } | { ok: false; error: { message: string } }): Async<T> =>
  r.ok ? { status: "ready", data: r.data } : { status: "error", message: r.error.message };

/** Every card a round's choices name, so a deck one choice ahead of the render can still be counted. */
export const choiceCards = (s: JourneyState): CardSummary[] => [
  ...s.cuts,
  ...s.adds,
  ...s.swaps.flatMap((swap) => [swap.target, swap.replacement]),
  ...s.fixes.flatMap((move) => [move.in, move.out]),
];

/** A deck's counts for Deck stats' lines: the main deck as entries, the commanders apart. */
export function tallyOf(analysis: DeckAnalysis, entries: readonly DeckEntry[]): DeckTally {
  const rolesOf = (card: CardSummary) => card.roles ?? analysis.cardRoles[card.id] ?? [];
  const commanderIds = new Set<CardId>(analysis.deck.commanders);
  return buildTally(
    entries.filter((e) => !commanderIds.has(e.card.id)).map((e) => ({ card: toTallyCard(e.card, rolesOf(e.card)), quantity: e.quantity })),
    analysis.commanderKey.commanders.map((c) => toTallyCard(c, rolesOf(c))),
    countableCopies(analysis.issues),
  );
}

/**
 * The order Add deals its cards in: best score first, the wider staple first between equal scores (T083), except that a
 * deck a cut left short of lands gets lands first, since ranking by score alone would fill the slot with spells.
 */
export function addOrder(suggestions: readonly AddSuggestion[], landsShort: boolean): AddSuggestion[] {
  return [...suggestions].sort(
    (a, b) =>
      Number(landsShort && isFrontLand(b.card.typeLine)) - Number(landsShort && isFrontLand(a.card.typeLine)) ||
      b.score.total - a.score.total ||
      byStaple(a.score, b.score),
  );
}

/** Without a collection nothing is owned. */
export const NOBODY_OWNS = () => false;
