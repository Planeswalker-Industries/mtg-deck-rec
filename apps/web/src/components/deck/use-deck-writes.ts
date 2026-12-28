"use client";

import { useRef } from "react";
import type { DeckAnalysis, DeckBudget, DeckInput } from "@mtg/core/contract";
import {
  NOTHING_WRITTEN,
  deckKey,
  type deckPrintings,
  deckWritesReducer,
  placementIn,
  type DeckDraft,
  type DeckPlacement,
  type ReadDeck,
} from "@mtg/core/journey";
import { getApis } from "@/lib/api/client";
import { useLiveReducer } from "@/lib/use-live-reducer";
import { budgetKey, changedOriginal } from "./deck-context";

/** A round's deck, with who placed its cards. */
interface RoundDeck {
  deck: DeckInput;
  placement: DeckPlacement;
}

/** The writes to the open account deck, for the deck tool. */
export function useDeckWrites({
  openNow,
  draftNow,
  heldNow,
  printingsOf,
}: {
  /** The account deck that is open, the draft and the deck as it was read, each as of the handler that asks. */
  openNow: () => (Pick<DeckDraft, "deckId"> & { name: string }) | null;
  draftNow: () => DeckDraft | null;
  heldNow: () => ReadDeck | null;
  printingsOf: (deck: DeckInput) => ReturnType<typeof deckPrintings>;
}) {
  const status = useLiveReducer(deckWritesReducer, NOTHING_WRITTEN);
  /** Numbers them, so an older one's answer is told from the newest's. */
  const lastWrite = useRef(0);
  /** The budget and the switch the open account deck has stored: an auto-save sends one only when it changed. */
  const stored = useRef<{ budget: string; competitive: boolean }>({ budget: budgetKey(undefined), competitive: false });
  /**
   * The round's deck, once Buy, Save changes or the Save sheet stored it before the round was committed: later auto-saves
   * write it too, rather than the deck the round started from. Another deck clears it; the same one analyzed again doesn't.
   */
  const roundSaved = useRef<RoundDeck | null>(null);

  /**
   * Writes the deck back to the account deck it was opened from.
   *
   * Only the cards and the bracket go: visibility is the deck page's to set, and save_deck deliberately leaves it
   * alone, so auto-saving can never republish a deck its owner has hidden. A stale write's answer is dropped by its
   * number, so the status is the last edit's rather than whichever request happens to land last. `bought`: Buy asked for
   * it. Resolves to why the write failed, or null.
   */
  async function persist(deck: DeckAnalysis, bought = false): Promise<string | null> {
    const open = openNow();
    const now = draftNow();
    if (!open || !now) return null;
    const write = ++lastWrite.current;
    status.send({ type: "writing", write, bought });
    const cards = roundSaved.current?.deck ?? deck.deck;
    const original = changedOriginal(heldNow()?.origin ?? null, cards);
    const { bracket, statChoices, competitive } = now;
    const budget = now.budget ?? undefined;
    // The budget goes only when it changed: an empty one clears the stored one. The switch the same way, so a save to a
    // schema without it still lands. Both count as stored once sent, so a later save compares against them; a failed
    // write puts the old value back.
    const before = stored.current;
    const sent = { budget: budgetKey(budget), competitive };
    stored.current = sent;
    const r = await getApis().actions.saveDeck({
      deckId: open.deckId,
      name: open.name,
      deck: cards,
      isPublic: true,
      ...(bracket === null ? {} : { bracket }),
      ...(original ? { original } : {}),
      statChoices,
      ...(before.budget === sent.budget ? {} : { budget: budget ?? {} }),
      ...(before.competitive === competitive ? {} : { competitive }),
      printings: printingsOf(cards),
      ...placementIn(roundSaved.current?.placement ?? now.placement, cards),
    });
    if (!r.ok && openNow()?.deckId === open.deckId) {
      const { budget: budgetNow, competitive: switchNow } = stored.current;
      stored.current = {
        budget: budgetNow === sent.budget ? before.budget : budgetNow,
        competitive: switchNow === sent.competitive ? before.competitive : switchNow,
      };
    }
    status.send(r.ok ? { type: "written", write, saved: deckKey(cards) } : { type: "refused", write, message: r.error.message });
    return r.ok ? null : r.error.message;
  }

  return {
    /** How they go. */
    state: status.state,
    persist,
    /** Another account deck is open, or none. `has`: the settings stored with it; `saved`: the cards. */
    opened({ has, saved }: { has?: { budget: DeckBudget | undefined; competitive: boolean }; saved?: DeckInput } = {}) {
      if (has) stored.current = { budget: budgetKey(has.budget), competitive: has.competitive };
      status.send({ type: "opened", ...(saved ? { saved: deckKey(saved) } : {}) });
    },
    /** The open deck was read, and holds these cards. */
    matches: (deck: DeckInput) => void status.send({ type: "read", saved: deckKey(deck) }),
    /** Later writes send this deck. Returns what takes it back, unless another took its place. */
    keepRoundDeck(deck: RoundDeck): () => void {
      const before = roundSaved.current;
      roundSaved.current = deck;
      return () => {
        if (roundSaved.current === deck) roundSaved.current = before;
      };
    },
    forgetRoundDeck() {
      roundSaved.current = null;
    },
  };
}
