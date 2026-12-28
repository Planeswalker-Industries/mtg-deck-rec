"use client";

import { useEffect, useRef, useState, type RefObject } from "react";
import type { CardId, RecContext, Result, SwapPairsResult, SwapResult } from "@mtg/core/contract";
import {
  deckBeforeSwaps,
  deckKey,
  roundPhases,
  swapStepCounts,
  swapStepList,
  type JourneyState,
  type SwapStepList,
} from "@mtg/core/journey";
import { getApis } from "@/lib/api/client";
import type { Async } from "../use-deck-tool";
import { askKeyOf, type ReplaceList, type SwapOffer } from "./journey-lists";

const IDLE: Async<never> = { status: "idle" };

/** The Swap step's pairs, for `useDeckJourney`: when they are asked for, the list they make and what it offers. */
export function useSwapPairs({
  roundId,
  state,
  latest,
  context,
  workingContext,
  awaitingPrices,
  contextFor,
  protectedIn,
}: {
  roundId: number | null;
  /** The round's choices as drawn, and as of the latest render for code that resumes after a request. */
  state: JourneyState | null;
  latest: RefObject<{ state: JourneyState } | null>;
  context: RecContext | null;
  workingContext: RecContext | null;
  /** The round's money is read from prices that aren't in yet: nothing is asked for before they are. */
  awaitingPrices: boolean;
  /** The settings and deck the pairs are asked for, for the round as `next` leaves it. */
  contextFor: (next: JourneyState, ctx: RecContext) => RecContext;
  /** The cards of complete combos in the deck as `next` leaves it, which are never dealt. */
  protectedIn: (next: JourneyState) => ReadonlyMap<CardId, string>;
}) {
  const [replaceFor, setReplace] = useState<ReplaceList | null>(null);
  /** Bumped when the Replace targets are asked for again, so the swipe view starts over on the new list. */
  const [version, setReplaceVersion] = useState(0);
  /** The requests by what they asked for (`askKeyOf`); a failure isn't kept. */
  const pairsAsked = useRef(new Map<string, Promise<Result<SwapPairsResult>>>());
  /** Bumped when the settings change, so an answer asked for under the old ones is thrown away. */
  const pairsSettings = useRef(0);
  const replaceHere = roundId !== null && replaceFor?.round === roundId ? replaceFor : null;

  /**
   * Asks for the Swap step's pairs for the deck as `next` leaves it: the weaker cards of the deck before swaps, each with
   * what would replace it now. One request per deck and money left, shared by everyone who asks. Resolves to whether there
   * is nothing to look at, or null when the answer was overtaken or failed.
   */
  async function load(next: JourneyState, ctx: RecContext | null = context): Promise<boolean | null> {
    if (!ctx || roundId === null) return null;
    const round = roundId;
    const listKey = deckKey(deckBeforeSwaps(next));
    const asked = contextFor(next, ctx);
    const askKey = askKeyOf(next, asked);
    const settings = pairsSettings.current;
    let request = pairsAsked.current.get(askKey);
    if (!request) {
      request = getApis().recs.swaps({
        context: asked,
        purpose: "swap",
        swapped: next.swaps.map((s) => ({ targetId: s.target.id, replacementId: s.replacement.id })),
      });
      pairsAsked.current.set(askKey, request);
    }
    const sameList = (prev: ReplaceList | null): prev is ReplaceList => prev?.round === round && prev.key === listKey;
    if (!sameList(replaceFor)) setReplaceVersion((v) => v + 1);
    setReplace((prev) =>
      sameList(prev) && prev.value.status !== "error"
        ? { ...prev, askKey, pending: true }
        : { round, key: listKey, askKey, pending: true, candidates: new Map(), value: { status: "loading" } },
    );
    const r = await request;
    if (!r.ok && pairsAsked.current.get(askKey) === request) pairsAsked.current.delete(askKey);
    if (settings !== pairsSettings.current) return null;
    const pieces = protectedIn(next);
    // Additions and Fix's cards were chosen just now, so they aren't dealt as weaker fits; combo pieces are never dealt.
    const never = new Set<CardId>([...next.adds.map((c) => c.id), ...next.fixes.map((move) => move.in.id), ...pieces.keys()]);
    setReplace((prev) => {
      if (!sameList(prev) || prev.askKey !== askKey) return prev;
      // A newer deck's request that failed leaves the list on screen: each card's own look-up says what failed.
      const value: Async<SwapStepList> = r.ok
        ? {
            status: "ready",
            data: swapStepList(prev.value.status === "ready" ? prev.value.data : null, r.data.pairs, next, never),
          }
        : prev.value.status === "ready"
          ? prev.value
          : { status: "error", message: r.error.message };
      return { ...prev, pending: false, value };
    });
    if (!r.ok) return null;
    const { decided, open } = swapStepCounts(swapStepList(null, r.data.pairs, next, never), next);
    return decided + open === 0;
  }

  /** Whether the Swap list on hand was made for the deck as `s` leaves it before swaps (or is on its way). */
  const isFresh = (s: JourneyState) =>
    replaceHere !== null && replaceHere.key === deckKey(deckBeforeSwaps(s)) && replaceHere.value.status !== "error";

  /*
   * Review says whether there is anything to swap before the player goes there, so the pairs are asked for as soon as it
   * is up, and again when the deck or the money left changes on it or on Swap. Finish only asks when it has no answer at
   * all (a reload), for the stepper.
   */
  const pairsWanted =
    state !== null &&
    workingContext !== null &&
    !awaitingPrices &&
    roundPhases(state).includes("replace") &&
    (state.phase === "fix" || state.phase === "replace" || (state.phase === "review" && replaceHere === null))
      ? askKeyOf(state, workingContext)
      : null;
  useEffect(() => {
    if (pairsWanted === null || replaceHere?.askKey === pairsWanted) return;
    // Queued rather than called here: the request sets state, which an effect body must not do synchronously.
    queueMicrotask(() => {
      const now = latest.current?.state;
      if (now) void load(now);
    });
  });

  /*
   * What Swap has to offer. Its pairs are on the way while a request is out, or about to be on Review; a list that failed
   * can still be opened, to say so and ask again.
   */
  const list = replaceHere?.value.status === "ready" ? replaceHere.value.data : null;
  const counts = list && state ? swapStepCounts(list, state) : null;
  const pairsStale =
    pairsWanted !== null && state !== null && (state.phase === "fix" || state.phase === "replace") && replaceHere?.askKey !== pairsWanted;
  const pairsOut = pairsStale || (replaceHere?.pending ?? false);
  /** Review's way on: Explore swaps only with a card still to decide. */
  const offer: SwapOffer = pairsOut ? "busy" : counts && counts.open === 0 ? "none" : "open";
  /** Whether Swap has something on it for the round as `s` leaves it: a swap already picked keeps the step there to change it. */
  const hasSwapsFor = (s: JourneyState) => !list || swapStepCounts(list, s).open > 0 || s.swaps.some((swap) => !swap.upgrade);
  /** Its pairs are in, and there is nothing on it. */
  const isEmpty = !pairsOut && state !== null && !hasSwapsFor(state);
  /** The stepper's. */
  const canOpen = !pairsOut && !isEmpty;

  /**
   * One card's replacements from the pairs for the deck as it stands; null for a card with no pair there. The sitting reads
   * them one card at a time, so this waits for the request every card shares.
   */
  async function replacementsFor(cardId: CardId): Promise<Result<Pick<SwapResult, "suggestions">> | null> {
    const now = latest.current?.state;
    if (!now || !context) return null;
    const askKey = askKeyOf(now, contextFor(now, context));
    if (!pairsAsked.current.has(askKey)) void load(now);
    const answer = await pairsAsked.current.get(askKey);
    if (!answer) return null;
    if (!answer.ok) return answer;
    const pair = answer.data.pairs.find((p) => p.cut.card.id === cardId);
    return pair ? { ok: true, data: { suggestions: pair.replacements } } : null;
  }

  return {
    /** The list as it was last asked for. */
    state: replaceHere?.value ?? IDLE,
    load,
    isFresh,
    /** The settings changed: the list on hand was made with the old ones. */
    invalidate() {
      setReplace((prev) => prev && { ...prev, key: null, askKey: null });
      pairsAsked.current.clear();
      pairsSettings.current++;
      setReplaceVersion((v) => v + 1);
    },
    list,
    counts,
    offer,
    isEmpty,
    canOpen,
    hasSwapsFor,
    version,
    candidates: replaceHere?.candidates,
    replacementsFor,
  };
}
