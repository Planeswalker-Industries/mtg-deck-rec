"use client";

import { useEffect, useRef } from "react";
import { stepName, type JourneyPhase } from "@mtg/core/journey";
import { isPageEntry } from "@/lib/close-on-back";
import { ROUND_HREF, STEP_PARAM } from "@/lib/constants";
import type { DeckJourney } from "./use-deck-journey";

/** The round's address with one of its parameters changed: a saved deck's code stays in it. */
export function roundAddressWith(change: (params: URLSearchParams) => void): string {
  const params = new URLSearchParams(window.location.search);
  change(params);
  const query = params.toString();
  return query ? `${ROUND_HREF}?${query}` : ROUND_HREF;
}

/**
 * Keeps the step in the round's address (`?step=swap`), and the round on the step that Back, Forward or a link names. A step
 * the player opens gets a history entry of its own; one the round goes to by itself (Undo, Start over, a new round) takes the
 * place of the one there. Of the two, whichever moved since they last agreed leads. For the round's page: only the page on
 * screen runs its effects.
 */
export function useStepAddress({ state, address }: Pick<DeckJourney, "state" | "address">) {
  const phase = state?.phase ?? null;
  const { round, opened } = address;
  const now = useRef({ phase, address });
  /**
   * The round as it stood when its address was last brought up to date; null before that, when the address leads (unless
   * the round `leads`).
   */
  const agreed = useRef<{ phase: JourneyPhase; round: number | null; opened: number } | null>(null);

  function agree() {
    const { phase, address } = now.current;
    // While an overlay's entry lies over the page's, nothing is written: Back has to come out at the step under it. The
    // address may also be another page's already, as this one is left.
    if (phase === null || !isPageEntry() || window.location.pathname !== ROUND_HREF) return;
    const { round, opened, leads, follow } = address;
    const before = agreed.current;
    agreed.current = { phase, round, opened };
    const named = new URLSearchParams(window.location.search).get(STEP_PARAM);
    if (named === stepName(phase)) return;
    const hasMoved = before === null ? leads : before.phase !== phase || before.round !== round;
    // The step it leads to is drawn next, and agrees with the address then.
    if (!hasMoved && follow(named)) return;
    const href = roundAddressWith((params) => params.set(STEP_PARAM, stepName(phase)));
    if (before !== null && before.round === round && opened > before.opened) window.history.pushState(null, "", href);
    else window.history.replaceState(null, "", href);
  }

  // Declared first, so the two below read this render's round.
  useEffect(() => {
    now.current = { phase, address };
  });
  useEffect(() => {
    agree();
    // As the page comes on screen, and each time the round moves.
  }, [phase, round, opened]);
  useEffect(() => {
    window.addEventListener("popstate", agree);
    return () => window.removeEventListener("popstate", agree);
    // It reads the round through its ref.
  }, []);
}
