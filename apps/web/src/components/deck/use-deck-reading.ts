"use client";

import { useRef, useState } from "react";
import type { Result } from "@mtg/core/contract";
import { NOTHING_READ, awaitsRead, deckReadingReducer, type DeckReading, type DeckReadingAction } from "@mtg/core/journey";
import { readDecklist, type ReadDecklist } from "@/lib/read-decklist";

/** A read that landed while it was still wanted. `request` goes back with what became of it. */
export interface AwaitedRead {
  request: number;
  result: Result<ReadDecklist>;
}

/**
 * Reading a decklist box (`DeckReading`), shared by the deck tool and My decks' import. `Remembered`: the deck from the
 * last visit, where the box offers one back.
 */
export function useDeckReading<Remembered extends { text: string } = never>() {
  const [state, setState] = useState<DeckReading<Remembered>>(NOTHING_READ);
  // A ref beside the state: a handler reads back what it, or a request it waited for, has just set.
  const latest = useRef<DeckReading<Remembered>>(NOTHING_READ);

  function send(action: DeckReadingAction<Remembered>): DeckReading<Remembered> {
    latest.current = deckReadingReducer(latest.current, action);
    setState(latest.current);
    return latest.current;
  }

  /** Reads a list. Null when Clear, Cancel or a newer read came first: the caller then changes nothing. */
  async function read(list: string): Promise<AwaitedRead | null> {
    const request = send({ type: "started" }).asked;
    const result = await readDecklist(list);
    return awaitsRead(latest.current, request) ? { request, result } : null;
  }

  /**
   * For what follows a read and has to wait as well: call it before the wait, and the check it returns after. False once
   * Clear, Cancel or another read came in between.
   */
  function stillAsked(): () => boolean {
    const { asked } = latest.current;
    return () => latest.current.asked === asked;
  }

  return { state, now: () => latest.current, send, read, stillAsked };
}
