"use client";

import { useMemo } from "react";
import type { BuildResult, CardId, OwnershipInput, PricedStore, RecContext, StatChoice, StatChoices } from "@mtg/core/contract";
import type { PowerOffer } from "./power-offer";
import { defaultIncludeGameChangers, isTournament } from "@mtg/core/commander";
import {
  NO_BUILT_PAGE,
  askedFor,
  builtDeckOn,
  builtPageReducer,
  isUnsaved,
  makeDeckId,
  readyBuild,
  stillFor,
  type BuildRequest,
  type BuiltDeck,
  type BuiltPage,
  type BuiltPageAction,
  type ReadyBuild,
} from "@mtg/core/journey";
import { requestBudget } from "@mtg/core/scoring";
import type { ShoppingLine } from "@mtg/core/shop";
import { getApis } from "@/lib/api/client";
import { currentDrafts, usePageDraft, type DraftPage } from "@/lib/draft-store";
import { recordShown } from "@/lib/rec-events";
import { requestStore } from "@/lib/shown-prices";
import { pickedFromDiscover } from "@/lib/discover-pick";
import { countStep } from "@/lib/steps";
import { useLiveReducer } from "@/lib/use-live-reducer";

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

export type BuildState = BuiltDeck<BuildRequest, ReadyBuild>;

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
 * Builds a deck for a commander (`RecsApi.build`): from the collection's cards when there is one, from every card
 * when there isn't. Open slots stay open (`fill: 'none'`): the buy side is shelved, apart from the lines the player
 * opened to buying on the build page (`RecContext.buyFor`). The deck is the page's built draft, which drops the answer of an
 * older build; `BuiltPage` is where its page stands. `onNewCards`: other cards are about to take the built deck's place.
 */
export function useDeckBuild(drafts: DraftPage, ownership: OwnershipInput | null, onNewCards: () => void) {
  const page = useLiveReducer<BuiltPage<BuildRequest>, BuiltPageAction<BuildRequest>>(builtPageReducer, NO_BUILT_PAGE);
  const draft = usePageDraft(drafts, "built");
  const build = draft?.build ?? null;
  const state: BuildState = useMemo(() => builtDeckOn(page.state, build), [page.state, build]);
  const now = (): BuildState => builtDeckOn(page.now(), drafts.now().built?.build ?? null);

  async function make(request: BuildRequest) {
    onNewCards();
    const asked = askedFor(drafts.change({ type: "asked", slot: "built", deckId: makeDeckId() }), "built")!;
    page.send({ type: "asked", request });
    const context = buildContextOf(request, ownership, requestStore());
    const r = await getApis().recs.build({ context, fill: "none" });
    if (!stillFor(drafts.now(), asked)) return;
    if (!r.ok) {
      page.send({ type: "failed", message: r.error.message });
      return;
    }
    countStep("build_finished", { fromDiscovery: pickedFromDiscover(context.deck.commanders) });
    recordBuild(r.data, context);
    drafts.change({ type: "built", asked, build: { request, context, result: r.data, fromCollection: context.ownership !== null } });
    page.send({ type: "built" });
  }

  // Only a list actually shown to the player counts as a recommendation. A build's cards are the app's picks, not the
  // player's choices, so taking the build on logs nothing more (T135).
  function recordBuild(result: BuildResult, context: RecContext) {
    const picked = result.groups
      .flatMap((g) => g.cards)
      .filter((c) => c.origin === "pick")
      .map((c) => c.card.id);
    recordShown("build", picked, context);
  }

  function include({ before, improved, approvedBudget }: PowerOffer) {
    const ready = readyBuild(now());
    if (!ready || ready.result !== before || ready.upgrade) return;
    onNewCards();
    recordBuild(improved, ready.context);
    drafts.change({ type: "improved", build: { ...ready, result: improved, upgrade: { budget: approvedBudget } }, deckId: makeDeckId() });
    page.send({ type: "improved" });
  }

  /**
   * The player's answer for a line the collection couldn't fill. Allowing buying for it (or taking that back) changes
   * what the build may pick, so the deck is built again; ignoring it only records the answer.
   */
  function choose(line: string, choice: StatChoice) {
    const ready = readyBuild(now());
    if (!ready) return;
    const before = ready.request.choices ?? {};
    if (before[line] === choice) return;
    if (choice === "buy" || before[line] === "buy") void make({ ...ready.request, choices: { ...before, [line]: choice } });
    else drafts.change({ type: "answered", line, choice });
  }

  /**
   * Shows the build this browser kept, which was recorded as shown when it was built. Null when there is none, or the account
   * has it: that deck waits in My decks. `collection`: the player's now, which isn't stored with a build.
   */
  function restore(collection: OwnershipInput | null): ReadyBuild | null {
    // Its round may be on this page already, after a reload there.
    const own = drafts.now().built;
    const built = own ?? currentDrafts().built;
    if (!built?.build || !isUnsaved(built)) return null;
    if (!own) drafts.take("built");
    drafts.change({ type: "owned", ownership: built.build.fromCollection ? collection : null });
    page.send({ type: "restored" });
    return readyBuild(now());
  }

  /** Back to the form. The browser keeps the deck; a build on its way is given up. */
  function leave() {
    if (page.now().status === "building") drafts.change({ type: "givenUp", slot: "built" });
    page.send({ type: "left" });
  }

  return {
    state,
    now,
    /** The round kept with the built deck, whether or not it is on screen. */
    round: draft?.round ?? null,
    build: make,
    choose,
    include,
    /** The player goes on into the built deck's round, which leaves it behind for Back. */
    park: () => page.send({ type: "parked" }),
    restore,
    leave,
    addressCleared: () => page.send({ type: "addressCleared" }),
  };
}
