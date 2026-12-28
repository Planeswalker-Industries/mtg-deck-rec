"use client";

import { useRef, useState } from "react";
import type { Bracket, DeckAnalysis, ResolvedLine, Result } from "@mtg/core/contract";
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
  type DraftSlot,
  type ReadAs,
  type ReadDeck,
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

/** A decklist that was read. */
export interface SubmitRead {
  status: "read";
  /** Null until every line matched a card. */
  analysis: DeckAnalysis | null;
  lines: ResolvedLine[];
  /** The bracket the round aims for, when the player or the start form set one; null while it is estimated. */
  bracket: Bracket | null;
}

/**
 * What a submit came to. "superseded": Clear, Cancel or a newer read came before it landed, so it changed nothing and
 * nothing may follow from it.
 */
export type SubmitOutcome = SubmitRead | { status: "failed" } | { status: "superseded" };

export const FAILED: SubmitOutcome = { status: "failed" };
export const SUPERSEDED: SubmitOutcome = { status: "superseded" };

/** A list on its way into the draft, and what follows once it is read. */
export interface ListToRead {
  text: string;
  /** The draft it is to be: the pasted one, whatever the player edited it from, unless it is the build itself. */
  slot?: DraftSlot;
  /** What the list is to the draft, asked for once it is read: a setting changed meanwhile counts. */
  how: () => ReadAs;
  /** False asks for no cuts, for a list that goes on to a build rather than a round. */
  recs?: boolean;
  /** False skips writing it to the open account deck: it was just opened from there, or is written already. */
  persist?: boolean;
  /** The pasted lines skipped on the way to this text, which no longer has them; named once the deck is read. */
  skipped?: readonly string[];
  /** The site the list came from, when its text alone doesn't say. */
  importedFrom?: ReadDeck["importedFrom"];
  /** The tool wrote the list, so the box takes it even when it couldn't be read. */
  written?: boolean;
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

  /** Whether an answer may land, or what waited on one go on. */
  const stillFor = (asked: Asked): boolean => stillForDraft(drafts.now(), asked);

  const newest = useRef<Asked | null>(null);
  /** The list last asked for; null once it was given up, or a build took its place. */
  const asked = (): Asked | null => (newest.current && stillFor(newest.current) ? newest.current : null);

  function giveUp() {
    const waited = asked();
    if (waited) drafts.change({ type: "givenUp", slot: waited.slot });
  }

  /** Asks for a list that is to be the draft in `slot`, in place of the one asked for before. */
  function ask(slot: DraftSlot = "pasted"): Asked {
    giveUp();
    return (newest.current = askedFor(drafts.change({ type: "asked", slot, deckId: makeDeckId() }), slot)!);
  }

  /** Reads a list. Null when it isn't wanted any more: the caller then changes nothing. */
  async function read(list: string, slot?: DraftSlot): Promise<AwaitedRead | null> {
    const asked = ask(slot);
    send({ type: "started" });
    const result = await readDecklist(list);
    return stillFor(asked) ? { asked, result } : null;
  }

  /** Back to the deck on screen: a list still being read is let go, and so is what waited on one. */
  function cancel() {
    giveUp();
    send({ type: "cancelled" });
  }

  return { state, now, send, ask, asked, read, stillFor, cancel };
}
