"use client";

import type { BuildResult, CardId, OwnershipInput, PricedStore, RecContext, StatChoice, StatChoices } from "@mtg/core/contract";
import type { PowerOffer } from "./power-offer";
import { defaultIncludeGameChangers, isTournament } from "@mtg/core/commander";
import {
  NO_BUILT_DECK,
  awaitsBuild,
  builtDeckReducer,
  readyBuild,
  type BuildRequest,
  type BuiltDeck,
  type BuiltDeckAction,
  type ReadyBuild,
} from "@mtg/core/journey";
import { requestBudget } from "@mtg/core/scoring";
import type { ShoppingLine } from "@mtg/core/shop";
import { getApis } from "@/lib/api/client";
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
 * opened to buying on the build page (`RecContext.buyFor`). Where the deck stands is `BuiltDeck`: a newer build drops the
 * answer of an older one.
 */
export function useDeckBuild(ownership: OwnershipInput | null) {
  const { state, now, send } = useLiveReducer<BuildState, BuiltDeckAction<BuildRequest, ReadyBuild>>(builtDeckReducer, NO_BUILT_DECK);

  async function build(request: BuildRequest) {
    const { asked } = send({ type: "asked", request });
    const context = buildContextOf(request, ownership, requestStore());
    const r = await getApis().recs.build({ context, fill: "none" });
    if (!awaitsBuild(now(), asked)) return;
    if (!r.ok) {
      send({ type: "failed", asked, message: r.error.message });
      return;
    }
    countStep("build_finished", { fromDiscovery: pickedFromDiscover(context.deck.commanders) });
    recordBuild(r.data, context);
    send({ type: "built", asked, build: { request, context, result: r.data, fromCollection: context.ownership !== null } });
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
    recordBuild(improved, ready.context);
    send({ type: "improved", build: { ...ready, result: improved, upgrade: { budget: approvedBudget } } });
  }

  /** Keeps what the Save sheet was told with the build; returns the build that holds it, for storing at once. */
  function keepSavedAs(savedAs: NonNullable<BuildRequest["savedAs"]>): ReadyBuild | null {
    const ready = readyBuild(now());
    if (!ready) return null;
    return readyBuild(send({ type: "answered", build: { ...ready, request: { ...ready.request, savedAs } } }));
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
    const request: BuildRequest = { ...ready.request, choices: { ...before, [line]: choice } };
    if (choice === "buy" || before[line] === "buy") void build(request);
    else send({ type: "answered", build: { ...ready, request } });
  }

  return {
    state,
    now,
    build,
    choose,
    include,
    keepSavedAs,
    /** The player goes on into the built deck's round, which leaves it behind for Back. */
    park: () => send({ type: "parked" }),
    /** A build kept in this browser, shown again. It was recorded as shown when it was built. */
    restore: (kept: ReadyBuild) => send({ type: "restored", build: kept }),
    leave: () => send({ type: "left" }),
    addressCleared: () => send({ type: "addressCleared" }),
  };
}
