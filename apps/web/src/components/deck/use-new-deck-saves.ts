"use client";

import { useRef, useState } from "react";
import type { Result } from "@mtg/core/contract";
import { NO_NEW_DECK, newDeckSavesReducer, newDeckTarget, type MadeDeck, type NewDeckSave, type NewDeckSaves } from "@mtg/core/journey";

/** The account deck a save wrote. */
export type WrittenDeck = Pick<MadeDeck, "deckId" | "code" | "name">;

/**
 * The deck Buy and the Save sheet make from this page (`NewDeckSaves`). Saves run one after another, so one pressed while
 * the first is on its way goes into the deck that one makes rather than making a second.
 */
export function useNewDeckSaves() {
  const [state, setState] = useState<NewDeckSaves>(NO_NEW_DECK);
  // A ref beside the state: a save that waited reads the deck made just before it.
  const latest = useRef<NewDeckSaves>(NO_NEW_DECK);
  /** The newest save asked for, which the next one waits for. */
  const newest = useRef<Promise<Result<WrittenDeck>> | null>(null);

  function track(next: NewDeckSaves) {
    latest.current = next;
    setState(next);
  }

  /**
   * Runs `write` once no other save does, with the deck to go into, or null to make one. A repeat of the newest save is
   * not written again: it gets that one's answer. `write` answers with a Result and never throws, as every action does.
   */
  function save(asked: NewDeckSave, write: (into: MadeDeck | null) => Promise<Result<WrittenDeck>>): Promise<Result<WrittenDeck>> {
    const next = newDeckSavesReducer(latest.current, { type: "asked", save: asked });
    if (next === latest.current && newest.current) return newest.current;
    track(next);
    const run = async (before: Promise<unknown> | null) => {
      await before;
      const result = await write(newDeckTarget(latest.current, asked));
      track(
        newDeckSavesReducer(
          latest.current,
          result.ok ? { type: "landed", deck: result.data } : { type: "refused", message: result.error.message },
        ),
      );
      return result;
    };
    newest.current = run(newest.current);
    return newest.current;
  }

  /** The deck already made from this page that a save of these cards goes into, or null. For handlers. */
  const made = (commanders: string, deck: string | null) => newDeckTarget(latest.current, { commanders, deck });

  return { state, save, made };
}
