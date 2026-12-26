"use client";

import { useEffect, useMemo, useState } from "react";
import type { BuildResult, DeckAnalysis, RecContext, StatChoices } from "@mtg/core/contract";
import { deckKey, upgradeSwaps, withUpgrades, type JourneySwap } from "@mtg/core/journey";
import { loadJourney } from "@/lib/saved-deck";
import type { UpgradeRound } from "../journey/upgrades";
import type { DeckJourney } from "../journey/use-deck-journey";
import { builtDeckOf, type BuildState } from "./use-deck-build";

const NO_PICKS: readonly JourneySwap[] = [];

/** The built deck's Upgrades, as its page reads them. */
export interface BuiltUpgrades {
  /** The build with its picks in, which the page shows, exports, buys and saves; null before there is a build. */
  result: BuildResult | null;
  picks: readonly JourneySwap[];
  /** The round the picks are made in, once it is this build's; null until it is taken. */
  round: UpgradeRound | null;
  /** The round couldn't be taken for the build on screen. */
  failed: boolean;
  /** Takes the built deck into the tool behind its page, so there is a round to pick into. */
  take: () => void;
}

/**
 * The upgrades of a built deck. A pick is a swap of the round taken from it, the same round Tune deck opens and Finish
 * shows, so there is one list of picks: this reads it back for the page. The round is taken only once it is asked for, or
 * when this browser kept picks for the deck brought back.
 */
export function useBuiltUpgrades({
  state,
  shown,
  journey,
  analysis,
  context,
  choices,
  onTake,
}: {
  state: BuildState;
  /** The built deck is what is on screen. */
  shown: boolean;
  journey: DeckJourney;
  analysis: DeckAnalysis | null;
  context: RecContext | null;
  choices: StatChoices;
  /** Reads the built deck into the tool without leaving the page; null when it couldn't. */
  onTake: () => Promise<DeckAnalysis | null>;
}): BuiltUpgrades {
  const ready = state.status === "ready" ? state : null;
  const built = ready?.result ?? null;
  const deck = useMemo(() => (built ? builtDeckOf(built) : null), [built]);
  // The tool's round is this build's when it started from these very cards, at this bracket.
  const roundState =
    ready &&
    deck &&
    analysis &&
    journey.state &&
    context?.bracket === ready.request.bracket &&
    deckKey(journey.state.base) === deckKey(deck)
      ? journey.state
      : null;
  const round = roundState && analysis && context ? { journey, state: roundState, analysis, context, choices } : null;
  // Those for a card the build holds: one picked later for a card the round brought in is the round's alone.
  const picks = useMemo(() => {
    if (!roundState || !deck) return NO_PICKS;
    const held = new Set(deck.cards.map((c) => c.cardId));
    return upgradeSwaps(roundState).filter((swap) => held.has(swap.target.id));
  }, [roundState, deck]);
  const result = useMemo(() => (built ? withUpgrades(built, picks) : null), [built, picks]);
  const [failedFor, setFailedFor] = useState<BuildResult | null>(null);
  function take() {
    if (!built) return;
    setFailedFor(null);
    void onTake().then((read) => {
      if (!read) setFailedFor(built);
    });
  }

  // A deck brought back (a reload, Home) whose round holds picks takes it up again, so they are on the page and in Save.
  const lost = shown && ready?.fromCollection === true && round === null;
  useEffect(() => {
    if (!lost || !ready || !deck) return;
    const kept = loadJourney({ base: deck, bracket: ready.request.bracket });
    // Queued rather than called here: the take sets state, which an effect body must not do synchronously.
    if (kept && upgradeSwaps(kept).length > 0) queueMicrotask(take);
    // Once for each build brought to the screen; `take` is new with every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [built, shown]);

  return { result, picks, round, failed: failedFor !== null && failedFor === built, take };
}
