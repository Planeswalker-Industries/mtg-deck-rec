"use client";

import { useRef, useState } from "react";
import type {
  Bracket,
  BuildResult,
  CardId,
  CardSummary,
  DeckBudget,
  DeckCardEntry,
  DeckInput,
  OwnershipInput,
  PricedStore,
  RecContext,
  StatChoice,
  StatChoices,
} from "@mtg/core/contract";
import type { PowerOffer } from "./power-offer";
import { defaultIncludeGameChangers, isTournament } from "@mtg/core/commander";
import { requestBudget } from "@mtg/core/scoring";
import { decklistText, type DeckExportEntry } from "@mtg/core/parse";
import type { ShoppingLine } from "@mtg/core/shop";
import { getApis } from "@/lib/api/client";
import { recordShown } from "@/lib/rec-events";
import { requestStore } from "@/lib/shown-prices";
import { pickedFromDiscover } from "@/lib/discover-pick";
import { countStep } from "@/lib/steps";

/**
 * What to build: the commanders and the bracket, and, when fitting a pasted list to the collection, the list
 * itself (to show what changed) and the cards of it the collection holds, which the build keeps.
 */
export interface BuildRequest {
  commanders: CardSummary[];
  bracket: Bracket;
  /** Bracket 5's Tournament (cEDH) switch (v49); read only at bracket 5. */
  competitive?: boolean;
  /** Cards the build keeps: the list's owned cards and its basic lands. */
  kept?: DeckCardEntry[];
  /** The list being fitted, by card: its main cards and their copies, with the cards to name and show them. */
  list?: { entries: DeckCardEntry[]; cards: ReadonlyMap<CardId, CardSummary> };
  /**
   * The player's answers for the Deck stats lines the collection couldn't fill: ignore the line, or allow buying for
   * it (the build then fills it with cards they don't own). They go into the deck tool with the deck.
   */
  choices?: StatChoices;
  /**
   * The player's budget (T091). With one the build holds unowned cards to it and fills the collection's gaps within it,
   * so the Ignore / Allow buying answers aren't asked.
   */
  budget?: DeckBudget;
  /**
   * The name and visibility the player gave the Save sheet before being sent to sign in, kept with the build so a save
   * given up there comes back as they set it.
   */
  savedAs?: { name: string; isPublic: boolean };
}

/** The lines a request opened to buying, in a stable order. */
const buyLinesOf = (choices: StatChoices | undefined): string[] =>
  Object.entries(choices ?? {})
    .filter(([, choice]) => choice === "buy")
    .map(([line]) => line)
    .sort();

/** What a request asks Build with: the build itself, and the check of what a commander leaves of the budget. */
export function buildContextOf(request: BuildRequest, ownership: OwnershipInput | null, store: PricedStore | undefined): RecContext {
  const budget = requestBudget(request.budget);
  // A budget stands in for the lines opened to buying.
  const buyFor = budget ? [] : buyLinesOf(request.choices);
  return {
    deck: { commanders: request.commanders.map((c) => c.id), cards: request.kept ?? [] },
    bracket: request.bracket,
    bracketSource: "user",
    ...(isTournament(request.bracket, request.competitive) ? { competitive: true } : {}),
    includeGameChangers: defaultIncludeGameChangers(request.bracket),
    ownership,
    ...(ownership ? { ownershipMode: "only" as const } : {}),
    ...(ownership && buyFor.length > 0 ? { buyFor } : {}),
    ...(budget ? { budget } : {}),
    ...(store ? { store } : {}),
  };
}

export type BuildState =
  | { status: "idle" }
  | { status: "loading"; request: BuildRequest }
  | {
      status: "ready";
      request: BuildRequest;
      context: RecContext;
      upgrade?: { budget: DeckBudget | null };
      result: BuildResult;
      fromCollection: boolean;
    }
  | { status: "error"; request: BuildRequest; message: string };

/** The cards a build ends with, commanders apart: every picked card once, and the basic lands by count. */
export function buildEntries(result: BuildResult): DeckCardEntry[] {
  return [
    ...result.groups.flatMap((group) => group.cards.map((c) => ({ cardId: c.card.id, quantity: 1, section: "main" as const }))),
    ...result.basics.map((b) => ({ cardId: b.card.id, quantity: b.quantity, section: "main" as const })),
  ];
}

/** A build's cards as a deck: its commanders and the 99 (or fewer) it ends with. */
export const builtDeckOf = (result: BuildResult): DeckInput => ({
  commanders: result.commanderKey.commanders.map((c) => c.id),
  cards: buildEntries(result),
});

/** Every card a build names, commanders included, by id. */
export function buildCards(result: BuildResult): Map<CardId, CardSummary> {
  const cards = new Map<CardId, CardSummary>();
  for (const commander of result.commanderKey.commanders) cards.set(commander.id, commander);
  for (const group of result.groups) for (const c of group.cards) cards.set(c.card.id, c.card);
  for (const basic of result.basics) cards.set(basic.card.id, basic.card);
  return cards;
}

/**
 * What the built page's cart is made of (T102), for `useShoppingCart`: the whole build, commanders and basics included
 * (the shopping list leaves basics out), and, from a collection, the copies it doesn't supply. A picked card the
 * collection holds (or holds a twin of) carries `owned`; a commander is checked against the collection's `copies`,
 * undefined while they load. Without a collection (`copies` null) `missing` is null and the cart is the whole deck.
 */
export function buildCart(
  result: BuildResult,
  copies: ReadonlyMap<CardId, number> | null | undefined,
): { entries: ShoppingLine[]; missing: Map<CardId, number> | null | undefined } {
  const picks = result.groups.flatMap((group) => group.cards);
  const entries: ShoppingLine[] = [
    ...result.commanderKey.commanders.map((card) => ({ card, quantity: 1 })),
    ...picks.map((c) => ({ card: c.card, quantity: 1 })),
    ...result.basics.map((b) => ({ card: b.card, quantity: b.quantity })),
  ];
  if (copies === null || copies === undefined) return { entries, missing: copies };
  const missing = new Map<CardId, number>();
  for (const commander of result.commanderKey.commanders) if ((copies.get(commander.id) ?? 0) === 0) missing.set(commander.id, 1);
  for (const c of picks) if (c.owned === null) missing.set(c.card.id, 1);
  return { entries, missing };
}

/**
 * A build's cards by name, as the exports take them: commanders, every picked card once, basics by count. No printings: a
 * build's cards carry none.
 */
export function buildExportEntries(result: BuildResult): DeckExportEntry[] {
  const cards = buildCards(result);
  const entry = (cardId: CardId, quantity: number, commander: boolean): DeckExportEntry[] => {
    const name = cards.get(cardId)?.name;
    return name === undefined ? [] : [{ name, quantity, commander }];
  };
  return [
    ...result.commanderKey.commanders.flatMap((c) => entry(c.id, 1, true)),
    ...buildEntries(result).flatMap((c) => entry(c.cardId, c.quantity, false)),
  ];
}

/** The decklist a build makes: its commanders, every picked card once, and the basic lands by count. */
export function buildDecklist(result: BuildResult): string {
  return decklistText(buildExportEntries(result));
}

/**
 * Builds a deck for a commander (`RecsApi.build`): from the collection's cards when there is one, from every card
 * when there isn't. Open slots stay open (`fill: 'none'`): the buy side is shelved, apart from the lines the player
 * opened to buying on the build page (`RecContext.buyFor`). A newer build drops the answer of an older one.
 */
export function useDeckBuild(ownership: OwnershipInput | null) {
  const [state, setState] = useState<BuildState>({ status: "idle" });
  /** The built deck was taken into the deck tool: it is kept for Back, and shown only at its own address. */
  const [parked, setParked] = useState(false);
  /** This build has been on screen before (kept in the browser, or left for its round): its popups are done with. */
  const [seenBefore, setSeenBefore] = useState(false);
  const requestId = useRef(0);

  async function build(request: BuildRequest) {
    const id = ++requestId.current;
    setParked(false);
    setSeenBefore(false);
    setState({ status: "loading", request });
    const context = buildContextOf(request, ownership, requestStore());
    const r = await getApis().recs.build({ context, fill: "none" });
    if (id !== requestId.current) return;
    if (r.ok) {
      countStep("build_finished", { fromDiscovery: pickedFromDiscover(context.deck.commanders) });
      show(request, context, r.data);
    } else setState({ status: "error", request, message: r.error.message });
  }

  // Only a list actually shown to the player counts as a recommendation. A build's cards are the app's picks, not the
  // player's choices, so taking the build on logs nothing more (T135).
  function show(request: BuildRequest, context: RecContext, result: BuildResult, upgrade?: { budget: DeckBudget | null }) {
    const picked = result.groups
      .flatMap((g) => g.cards)
      .filter((c) => c.origin === "pick")
      .map((c) => c.card.id);
    recordShown("build", picked, context);
    setState({ status: "ready", request, context, result, fromCollection: context.ownership !== null, ...(upgrade ? { upgrade } : {}) });
  }

  function include({ before, improved, approvedBudget }: PowerOffer) {
    if (state.status !== "ready" || state.result !== before || state.upgrade) return;
    setSeenBefore(false);
    show(state.request, state.context, improved, { budget: approvedBudget });
  }

  function reset() {
    requestId.current++;
    setParked(false);
    setState({ status: "idle" });
  }

  /** A build kept in this browser, shown again. It was recorded as shown when it was built. */
  function restore(ready: Extract<BuildState, { status: "ready" }>) {
    requestId.current++;
    setParked(false);
    setSeenBefore(true);
    setState(ready);
  }

  /** Keeps what the Save sheet was told with the build; returns the state that holds it, for storing at once. */
  function keepSavedAs(savedAs: NonNullable<BuildRequest["savedAs"]>) {
    if (state.status !== "ready") return null;
    const next: typeof state = { ...state, request: { ...state.request, savedAs } };
    setState(next);
    return next;
  }

  /**
   * The player's answer for a line the collection couldn't fill. Allowing buying for it (or taking that back) changes
   * what the build may pick, so the deck is built again; ignoring it only records the answer.
   */
  function choose(line: string, choice: StatChoice) {
    if (state.status !== "ready") return;
    const before = state.request.choices ?? {};
    if (before[line] === choice) return;
    const request: BuildRequest = { ...state.request, choices: { ...before, [line]: choice } };
    if (choice === "buy" || before[line] === "buy") void build(request);
    else setState({ ...state, request });
  }

  function park() {
    setParked(true);
    setSeenBefore(true);
  }

  return { state, build, reset, choose, include, parked, park, restore, seenBefore, keepSavedAs };
}
