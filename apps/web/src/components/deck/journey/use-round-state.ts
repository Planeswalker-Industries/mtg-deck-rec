"use client";

import { useEffect, useRef, useState } from "react";
import type { Bracket, CardSummary, DeckAnalysis } from "@mtg/core/contract";
import {
  deckKey,
  journeyReducer,
  madeAtAnotherBracket,
  pushUndo,
  resumedRound,
  startJourney,
  type JourneyAction,
  type JourneyState,
  type StoredRound,
} from "@mtg/core/journey";

/** The round a deck is in. */
export interface Round {
  id: number;
  analysis: DeckAnalysis;
  state: JourneyState;
  /** The states before each choice this round, newest last: what Undo steps back to. */
  past: JourneyState[];
  /** Counts the steps opened this round that Back returns from (`useStepAddress`); one the round moved to by itself isn't. */
  opened: number;
  /** Resumed at another bracket and not moved since: it stands where that put it, whatever step the address names. */
  leadsAddress: boolean;
}

/** The round `useDeckJourney` works on: started or resumed for each deck, and changed by the player's choices. */
export function useRoundState({
  analysis,
  roundId,
  bracket,
  resume,
  accountCode,
  built,
  onRound,
}: {
  analysis: DeckAnalysis | null;
  roundId: number | null;
  bracket: Bracket | undefined;
  resume: StoredRound | null;
  accountCode: string | undefined;
  built: { key: string; cards: readonly CardSummary[] } | null;
  onRound: (round: Pick<StoredRound, "state" | "bracket">) => void;
}) {
  const [round, setRound] = useState<Round | null>(null);
  /** Bumped by every Undo, so a swipe sitting that deals by position starts over on the restored choices. */
  const [undoCount, setUndoCount] = useState(0);

  // A new analysis starts a new round; the same deck read again keeps it, with the new reading (commander data after a
  // lookup). Adjusted during render rather than in an effect, so no frame shows the old round.
  let current = round;
  if (analysis && roundId !== null && round?.id !== roundId) {
    const stored = resume && resumedRound(resume, { base: analysis.deck, accountCode, bracket });
    const bought = built !== null && built.key === deckKey(analysis.deck) ? [...built.cards] : [];
    current = {
      id: roundId,
      analysis,
      state: stored ?? startJourney(analysis.deck, bought),
      past: [],
      opened: 0,
      leadsAddress: resume !== null && stored !== null && madeAtAnotherBracket(resume, bracket),
    };
    setRound(current);
  } else if (analysis && round && round.analysis !== analysis) {
    current = { ...round, analysis };
    setRound(current);
  } else if (!analysis && round) {
    current = null;
    setRound(null);
  }
  /** The round as of the latest render, for code that resumes after a request. */
  const latest = useRef(current);
  useEffect(() => {
    latest.current = current;
  });
  const state = current?.state ?? null;
  useEffect(() => {
    if (state) onRound({ state, bracket });
    // Once more when it becomes an account deck's: the round is kept as that deck's from then on.
  }, [state, accountCode, bracket, onRound]);

  function put(next: Round) {
    latest.current = next;
    setRound(next);
  }

  /**
   * Applies choices and returns the state they lead to, so a request can go out for it in the same handler. Builds on
   * the latest round rather than this render's: one handler can apply twice (the sitting's last swap, then going on to
   * Review), and the second must not undo the first.
   */
  function apply(...actions: JourneyAction[]): JourneyState | null {
    const from = latest.current ?? current;
    if (!from) return null;
    const next = actions.reduce(journeyReducer, from.state);
    put({ ...from, state: next, past: pushUndo(from.past, from.state, next, actions), leadsAddress: false });
    return next;
  }

  /** The step just moved to is one Back returns from. */
  function countOpened() {
    if (latest.current) put({ ...latest.current, opened: latest.current.opened + 1 });
  }

  /** Back to the state before the last choice, which it returns; null when there is none. */
  function undo(): JourneyState | null {
    const from = latest.current ?? current;
    const previous = from?.past.at(-1);
    if (!from || !previous) return null;
    put({ ...from, state: previous, past: from.past.slice(0, -1) });
    setUndoCount((n) => n + 1);
    return previous;
  }

  return { current, latest, apply, countOpened, undo, undoCount };
}
