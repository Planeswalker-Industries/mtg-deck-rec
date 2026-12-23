"use client";

import { createContext, useContext, useLayoutEffect, type ReactNode } from "react";
import type { CardSummary, CorpusEvidence } from "@mtg/core/contract";
import type { CorrectionProblem } from "@mtg/core/journey";
import type { StatChip } from "./stat-chips";

/** What Deck impact reads of a pair on screen (Swap, a correction) beyond the two cards. */
export interface PairOnScreen {
  /** The collection has the suggested card. */
  owned: boolean;
  /** …and a deck marked built holds the copy. */
  heldElsewhere: boolean;
  /** Each card's play data; null where the step has none (a correction). */
  popularity: { outgoing: CorpusEvidence | null; incoming: CorpusEvidence | null } | null;
  /** A correction's problem, and how many other things Review still lists; null on Swap. */
  correction: (CorrectionProblem & { otherAreas: number }) | null;
}

/** The answer on screen: the card it would put in, the card it would take out. Either may be absent. */
export interface StatPreview {
  add: CardSummary | null;
  remove: CardSummary | null;
  /** Where the step compares a pair (Swap, a correction). */
  pair?: PairOnScreen | undefined;
}

interface StatPreviewValue {
  /** Tells Deck stats which card is on screen. */
  onChange: (preview: StatPreview | null) => void;
  /** The Deck stats lines a card in and a card out would move: the chips shown by the card. */
  chipsFor: (add: CardSummary | null, remove: CardSummary | null) => StatChip[];
}

const Preview = createContext<StatPreviewValue | null>(null);

/**
 * Lets a journey step tell Deck stats which card is on screen, so its footer can show the score answering it would
 * give, and lets the step read the lines the card would move (`useStatChips`).
 */
export function StatPreviewProvider({ onChange, chipsFor, children }: StatPreviewValue & { children: ReactNode }) {
  return <Preview.Provider value={{ onChange, chipsFor }}>{children}</Preview.Provider>;
}

/**
 * Called by a step while it shows one card: Deck stats previews accepting it until the card changes or the step leaves.
 * Outside a provider (the card rater) it does nothing.
 */
export function useStatPreview(add: CardSummary | null, remove: CardSummary | null, pair?: PairOnScreen) {
  const set = useContext(Preview)?.onChange;
  const addId = add?.id ?? null;
  const removeId = remove?.id ?? null;
  // A step builds `pair` on every render: its parts are what say whether anything changed. Play data is one object for
  // as long as its list is, and a list fetched again may say something new.
  const pairKey = pair && JSON.stringify([pair.owned, pair.heldElsewhere, pair.correction]);
  const outgoing = pair?.popularity?.outgoing;
  const incoming = pair?.popularity?.incoming;
  // Before paint, so Deck impact never shows the pair before beside the cards of this one.
  useLayoutEffect(() => {
    if (!set) return;
    set(addId === null && removeId === null ? null : { add, remove, pair });
    return () => set(null);
    // The cards are read when their ids change; a new object for the same card changes nothing.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [set, addId, removeId, pairKey, outgoing, incoming]);
}

/** The chips any card would get, for choosing which card to show first; null outside a provider. */
export function useChipsFor(): StatPreviewValue["chipsFor"] | null {
  return useContext(Preview)?.chipsFor ?? null;
}

/** The lines the card on screen would move; none outside a provider (the card rater). */
export function useStatChips(add: CardSummary | null, remove: CardSummary | null): StatChip[] {
  return useContext(Preview)?.chipsFor(add, remove) ?? [];
}
