"use client";

import { createContext, useContext, useLayoutEffect, type ReactNode } from "react";
import type { CardSummary, CorpusEvidence, SwapSuggestion } from "@mtg/core/contract";
import type { StatChip } from "./stat-chips";

/** What Swap's Deck impact reads of the pair on screen beyond the two cards. */
export interface SwapOnScreen {
  /** The replacement on screen, as suggested: its play data and whether the collection has it. */
  suggestion: SwapSuggestion;
  /** The deck card's play data. */
  targetCorpus: CorpusEvidence | null;
}

/** The answer on screen: the card it would put in, the card it would take out. Either may be absent. */
export interface StatPreview {
  add: CardSummary | null;
  remove: CardSummary | null;
  /** Only on Swap. */
  swap?: SwapOnScreen | undefined;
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
export function useStatPreview(add: CardSummary | null, remove: CardSummary | null, swap?: SwapOnScreen) {
  const set = useContext(Preview)?.onChange;
  const addId = add?.id ?? null;
  const removeId = remove?.id ?? null;
  // The suggestion is one object for as long as its list is, and a list fetched again may say something new about it.
  const suggestion = swap?.suggestion;
  // Before paint, so Deck impact never shows the pair before beside the cards of this one.
  useLayoutEffect(() => {
    if (!set) return;
    set(addId === null && removeId === null ? null : { add, remove, swap });
    return () => set(null);
    // The cards are read when their ids change; a new object for the same card changes nothing.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [set, addId, removeId, suggestion]);
}

/** The chips any card would get, for choosing which card to show first; null outside a provider. */
export function useChipsFor(): StatPreviewValue["chipsFor"] | null {
  return useContext(Preview)?.chipsFor ?? null;
}

/** The lines the card on screen would move; none outside a provider (the card rater). */
export function useStatChips(add: CardSummary | null, remove: CardSummary | null): StatChip[] {
  return useContext(Preview)?.chipsFor(add, remove) ?? [];
}
