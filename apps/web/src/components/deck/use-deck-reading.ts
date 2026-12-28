"use client";

import { useState } from "react";
import type { Result } from "@mtg/core/contract";
import {
  NO_DRAFTS,
  NOTHING_READ,
  askedFor,
  deckReadingReducer,
  draftsReducer,
  makeDeckId,
  stillFor as stillForDraft,
  type Asked,
  type DraftAction,
  type Drafts,
} from "@mtg/core/journey";
import { readDecklist, type ReadDecklist } from "@/lib/read-decklist";
import { useLiveReducer } from "@/lib/use-live-reducer";

/** The drafts a box is read for: the browser's (`DraftPage`), or some of its own (`useOwnDrafts`). */
export interface DraftsAccess {
  now(): Drafts;
  change(action: DraftAction): Drafts;
}

/** A read that landed while it was still wanted. `asked` is what it answers, for whatever follows it. */
export interface AwaitedRead {
  asked: Asked;
  result: Result<ReadDecklist>;
}

/** Drafts for a box that is no deck in progress: nothing of them is kept, or shown anywhere else. */
export function useOwnDrafts(): DraftsAccess {
  const [own] = useState(() => {
    let drafts = NO_DRAFTS;
    return { now: () => drafts, change: (action: DraftAction) => (drafts = draftsReducer(drafts, action, Date.now())) };
  });
  return own;
}

/**
 * Reading a decklist box (`DeckReading`), shared by the deck tool and My decks' import. Every list is asked for in the
 * drafts, which say whether its answer is still wanted: not after Clear, Cancel or a newer list.
 */
export function useDeckReading(drafts: DraftsAccess) {
  const { state, now, send } = useLiveReducer(deckReadingReducer, NOTHING_READ);

  /** Asks for a list, in place of the one asked for before. */
  const ask = (): Asked => askedFor(drafts.change({ type: "asked", slot: "pasted", deckId: makeDeckId() }), "pasted")!;

  /** Whether an answer may land, or what waited on one go on. */
  const stillFor = (asked: Asked): boolean => stillForDraft(drafts.now(), asked);

  /** Reads a list. Null when it isn't wanted any more: the caller then changes nothing. */
  async function read(list: string): Promise<AwaitedRead | null> {
    const asked = ask();
    send({ type: "started" });
    const result = await readDecklist(list);
    return stillFor(asked) ? { asked, result } : null;
  }

  /** Back to the deck on screen: a list still being read is let go, and so is what waited on one. */
  function cancel() {
    drafts.change({ type: "givenUp", slot: "pasted" });
    send({ type: "cancelled" });
  }

  return { state, now, send, ask, read, stillFor, cancel };
}
