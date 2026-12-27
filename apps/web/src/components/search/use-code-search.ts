"use client";

import { useEffect, useState } from "react";
import type { CardId } from "@mtg/core/contract";
import { parseSearch, type IgnoredTerm } from "@mtg/core/search";
import { getApis } from "@/lib/api/client";

/** Typing waits this long before a code search is sent, so a code is one request rather than one per letter. */
const CODE_DELAY_MS = 350;

export interface CodeSearch {
  /** The text holds a code, so it is matched by `ids` rather than read as words. */
  isCode: boolean;
  /** Every card the search finds; null while there is nothing to narrow by yet. */
  ids: ReadonlySet<CardId> | null;
  pending: boolean;
  ignored: readonly IgnoredTerm[];
  error: string | null;
}

const NONE: ReadonlySet<CardId> = new Set();
const NOT_A_CODE: CodeSearch = { isCode: false, ids: null, pending: false, ignored: [], error: null };

type Answer = { q: string; ids: ReadonlySet<CardId> | null; error: string | null };

/**
 * A search box over cards the page already holds (My Collection): for a text with codes, the ids of every card it
 * finds, to intersect where the cards are. Only the search is sent, never what the player owns. While a new search is
 * on its way the last one's ids stay, so the list doesn't jump.
 */
export function useCodeSearch(text: string): CodeSearch {
  const q = text.trim();
  const parsed = parseSearch(q, { typing: true, allCards: true });
  const wanted = parsed.kind === "query" && parsed.tree ? q : null;
  const [answer, setAnswer] = useState<Answer | null>(null);

  useEffect(() => {
    if (wanted === null) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      void getApis()
        .catalog.searchCardIds(wanted, { signal: controller.signal })
        .then((result) => {
          if (controller.signal.aborted) return;
          setAnswer(
            result.ok ? { q: wanted, ids: new Set(result.data), error: null } : { q: wanted, ids: null, error: result.error.message },
          );
        });
    }, CODE_DELAY_MS);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [wanted]);

  // Words or an empty box in between: the last code's ids aren't what the next one is narrowing.
  if (answer && parsed.kind === "name") setAnswer(null);
  if (parsed.kind === "name") return NOT_A_CODE;
  const { ignored } = parsed;
  // Nothing usable finds nothing, never everything; a code still being typed narrows nothing yet.
  if (wanted === null) return { isCode: true, ids: ignored.length > 0 ? NONE : null, pending: false, ignored, error: null };
  const current = answer?.q === wanted ? answer : null;
  return {
    isCode: true,
    ids: current ? current.ids : (answer?.ids ?? null),
    pending: current === null,
    ignored,
    error: current?.error ?? null,
  };
}
